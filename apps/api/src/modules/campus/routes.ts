import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Db } from '../../db/pool.js'
import { withTx } from '../../db/tx.js'
import { audit } from '../../lib/audit.js'
import { now } from '../../lib/clock.js'
import { toCsv } from '../../lib/csv.js'
import { ApiError, conflict, forbidden, notFound, unprocessable } from '../../lib/errors.js'
import { publish } from '../../lib/outbox.js'
import { ifMatch } from '../../lib/versioning.js'
import { can } from '../../auth/permissions.js'
import {
  CATEGORIES,
  CLEANING_MIN,
  EMERGENCY,
  REOPEN_DAYS,
  TARGETS,
  alternatives,
  blocksOn,
  bookableRooms,
  canStillReopen,
  firstConflict,
  hhmm,
  istDate,
  priorityFor,
  targetsFor,
  type Priority,
} from './core.js'

const Id = z.object({ id: z.string().uuid() })
const Date_ = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const When = z.string().datetime({ offset: true }).transform((s) => new Date(s))
const BookingBody = z
  .object({
    room_id: z.string().uuid(),
    starts_at: When,
    ends_at: When,
    attendees: z.number().int().min(1).max(2000),
    purpose: z.string().trim().min(5).max(200),
  })
  .strict()

const BOOKING_COLS = `b.id, b.room_id, r.name AS room, r.code AS room_code, r.capacity, b.starts_at, b.ends_at, b.blocked_until, b.attendees, b.purpose, b.status,
  b.requested_by, u.full_name AS requested_by_name, b.decision_note, b.version`
const bookingSql = (where: string) => `SELECT ${BOOKING_COLS} FROM room_booking b JOIN room r ON r.id = b.room_id JOIN app_user u ON u.id = b.requested_by WHERE ${where}`

/**
 * Bookings that the published timetable now runs into become at_risk (§6.5 I).
 * Called after a timetable is published.
 */
export async function markBookingsAtRisk(db: Db) {
  const rows = (await db.query(`SELECT id, room_id, starts_at, ends_at FROM room_booking WHERE status IN ('requested', 'confirmed') AND starts_at > now()`)).rows
  const byDate = new Map<string, typeof rows>()
  for (const r of rows) byDate.set(istDate(r.starts_at), [...(byDate.get(istDate(r.starts_at)) ?? []), r])
  let n = 0
  for (const [date, list] of byDate) {
    const classes = (await blocksOn(db, date)).filter((b) => b.kind === 'class')
    for (const r of list) {
      const hit = firstConflict(classes, r.room_id, r.starts_at, r.ends_at)
      if (!hit) continue
      await db.query(`UPDATE room_booking SET status = 'at_risk', decision_note = $2, version = version + 1 WHERE id = $1`, [r.id, `The new timetable has ${hit.label} here at ${hhmm(hit.starts_at)}.`])
      await publish(db, 'booking_at_risk', { type: 'room_booking', id: r.id }, { class: hit.label })
      n++
    }
  }
  return n
}

async function requestNo(db: Db) {
  const n = (await db.query(`SELECT next_number('service_request') AS n`)).rows[0].n
  return `SR-${istDate(now()).slice(0, 4)}-${String(n).padStart(4, '0')}`
}

async function loadRequest(db: Db, id: string, lock = false) {
  const r = (await db.query(`SELECT * FROM service_request WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id])).rows[0]
  if (!r) throw notFound('No such request.')
  return r
}

async function event(db: Db, requestId: string, kind: string, note: string | null, from: string | null, to: string | null) {
  await db.query(`INSERT INTO request_event (request_id, kind, note, from_status, to_status) VALUES ($1, $2, $3, $4, $5)`, [requestId, kind, note, from, to])
}

const REQUEST_LIST = `SELECT s.id, s.request_no, s.category, s.location, s.room_id, r.name AS room, s.description, s.priority, s.priority_reason, s.emergency,
    s.respond_by, s.resolve_by, s.status, s.technician_id, t.full_name AS technician, s.first_response_at, s.resolved_at, s.created_at,
    s.requested_by, u.full_name AS requested_by_name, cardinality(s.also_reported_by) AS also_reported, s.version,
    (s.status NOT IN ('resolved', 'closed') AND now() > s.resolve_by) AS overdue,
    (s.technician_id IS NULL AND s.status IN ('received', 'reopened') AND now() > s.respond_by) AS waiting_for_staff
  FROM service_request s LEFT JOIN room r ON r.id = s.room_id LEFT JOIN technician t ON t.id = s.technician_id JOIN app_user u ON u.id = s.requested_by`

export async function campusRoutes(app: FastifyInstance) {
  // ---------- Rooms and bookings ----------
  app.get('/api/v1/campus/rooms', { config: { access: 'booking.request' } }, async (req) => withTx(req.ctx(), async (db) => ({ items: await bookableRooms(db) })))

  /** The day view (§6.5 J): rooms as rows, time across, with bookings and classes. */
  app.get('/api/v1/campus/day', { config: { access: 'booking.request' } }, async (req) => {
    const { date } = z.object({ date: Date_ }).parse(req.query)
    return withTx(req.ctx(), async (db) => {
      const rooms = await bookableRooms(db)
      const blocks = await blocksOn(db, date)
      const me = req.auth!.userId
      const mine = new Set((await db.query(`SELECT id FROM room_booking WHERE requested_by = $1`, [me])).rows.map((r) => r.id))
      const admin = can(req.auth!.roles, 'booking.approve')
      return {
        date,
        cleaning_minutes: CLEANING_MIN,
        rooms: rooms.map((r) => ({
          ...r,
          blocks: blocks
            .filter((b) => b.room_id === r.id)
            .sort((a, b) => a.starts_at.getTime() - b.starts_at.getTime())
            .map((b) => ({
              kind: b.kind,
              booking_id: b.booking_id ?? null,
              status: b.status ?? 'class',
              starts_at: b.starts_at,
              ends_at: b.ends_at,
              blocked_until: b.blocked_until,
              // Other people's booking purposes are for the administrator; others see "Booked".
              label: b.kind === 'class' || admin || (b.booking_id && mine.has(b.booking_id)) ? b.label : 'Booked',
              mine: !!(b.booking_id && mine.has(b.booking_id)),
            })),
        })),
      }
    })
  })

  /** Free rooms for a time and size (§6.5 F1–F2). */
  app.get('/api/v1/campus/rooms/free', { config: { access: 'booking.request' } }, async (req) => {
    const q = z.object({ starts_at: When, ends_at: When, attendees: z.coerce.number().int().min(1).max(2000), equipment: z.string().max(120).optional() }).parse(req.query)
    const eq = q.equipment ? q.equipment.split(',').map((s) => s.trim()).filter(Boolean) : []
    return withTx(req.ctx(), async (db) => {
      const blocks = await blocksOn(db, istDate(q.starts_at))
      const rooms = (await bookableRooms(db)).filter((r) => r.capacity >= q.attendees && eq.every((e) => r.equipment.includes(e)) && !firstConflict(blocks, r.id, q.starts_at, q.ends_at))
      return { items: rooms.map((r) => ({ ...r, needs_approval: r.type !== 'classroom' })) }
    })
  })

  app.get('/api/v1/campus/bookings', { config: { access: 'booking.request' } }, async (req) => {
    const q = z.object({ status: z.enum(['requested', 'confirmed', 'at_risk', 'rejected', 'cancelled']).optional(), mine: z.enum(['1']).optional() }).parse(req.query)
    return withTx(req.ctx(), async (db) => {
      const admin = can(req.auth!.roles, 'booking.approve')
      const rows = (
        await db.query(bookingSql(`($1::text IS NULL OR b.status = $1) AND (($2 AND NOT $4) OR b.requested_by = $3) AND b.blocked_until > now() - interval '30 days' ORDER BY b.starts_at LIMIT 200`), [
          q.status ?? null,
          admin,
          req.auth!.userId,
          q.mine === '1',
        ])
      ).rows
      return { items: rows }
    })
  })

  /**
   * A booking request (§6.5 F3). Classrooms are confirmed at once; halls and
   * laboratories wait for the campus administrator. An overlap is refused with
   * two ways out (AC1); the database refuses it too if two arrive together.
   */
  app.post('/api/v1/campus/bookings', { config: { access: 'booking.request' } }, async (req, reply) => {
    const b = BookingBody.parse(req.body)
    if (b.ends_at <= b.starts_at) throw unprocessable('INVALID', 'The end must be after the start.', [{ name: 'ends_at', problem: 'after starts_at' }])
    if (b.ends_at.getTime() - b.starts_at.getTime() > 12 * 3600_000) throw unprocessable('INVALID', 'A booking can last at most 12 hours.', [{ name: 'ends_at', problem: 'at most 12 hours' }])
    if (b.starts_at <= now()) throw unprocessable('INVALID', 'Choose a time in the future.', [{ name: 'starts_at', problem: 'in the future' }])
    const refuse = async (db: Db, room: Awaited<ReturnType<typeof bookableRooms>>[number], why: string, until: Date | null, minutes: number | null) => {
      const alts = await alternatives(db, room, b.starts_at, b.ends_at, b.attendees)
      return new ApiError(409, 'ROOM_TAKEN', why, [], { blocked_until: until, overlap_minutes: minutes, alternatives: alts })
    }
    let refused: ApiError | null = null
    const out = await withTx(req.ctx(), async (db) => {
      const room = (await bookableRooms(db)).find((r) => r.id === b.room_id)
      if (!room) throw unprocessable('INVALID', 'This room cannot be booked.', [{ name: 'room_id', problem: 'active and bookable' }])
      if (b.attendees > room.capacity) throw unprocessable('OVER_CAPACITY', `${room.name} has ${room.capacity} seats, fewer than ${b.attendees}.`, [{ name: 'attendees', problem: `at most ${room.capacity}` }])
      const hit = firstConflict(await blocksOn(db, istDate(b.starts_at), [room.id]), room.id, b.starts_at, b.ends_at)
      if (hit) {
        const minutes = Math.round((Math.min(b.ends_at.getTime(), hit.blocked_until.getTime()) - Math.max(b.starts_at.getTime(), hit.starts_at.getTime())) / 60_000)
        const what = hit.kind === 'class' ? `the class ${hit.label} (the published timetable comes first)` : `a booking, plus ${CLEANING_MIN} minutes for cleaning`
        refused = await refuse(db, room, `${room.name} is blocked until ${hhmm(hit.blocked_until)} by ${what}. That overlaps by ${Math.max(minutes, 1)} minutes.`, hit.blocked_until, Math.max(minutes, 1))
        return null
      }
      const status = room.type === 'classroom' ? 'confirmed' : 'requested'
      const row = (
        await db.query(
          `INSERT INTO room_booking (room_id, starts_at, ends_at, blocked_until, attendees, purpose, status) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [room.id, b.starts_at, b.ends_at, new Date(b.ends_at.getTime() + CLEANING_MIN * 60_000), b.attendees, b.purpose, status],
        )
      ).rows[0]
      await audit(db, 'booking.request', { type: 'room_booking', id: row.id }, { after: { room: room.code, starts_at: b.starts_at, ends_at: b.ends_at, status } })
      await publish(db, status === 'confirmed' ? 'booking_confirmed' : 'booking_requested', { type: 'room_booking', id: row.id }, { room: room.name })
      const saved = (await db.query(bookingSql('b.id = $1'), [row.id])).rows[0]
      return {
        ...saved,
        message: status === 'confirmed' ? `${room.name} is yours from ${hhmm(b.starts_at)} to ${hhmm(b.ends_at)}.` : `Requested. ${room.name} is held for you until the campus administrator decides.`,
      }
    }).catch(async (e) => {
      // Two requests in the same second: the database refused the second one.
      if ((e as { code?: string }).code === '23P01') {
        refused = await withTx(req.ctx(), async (db) => {
          const room = (await bookableRooms(db)).find((r) => r.id === b.room_id)!
          return refuse(db, room, `${room.name} was booked a moment ago by someone else.`, null, null)
        })
        return null
      }
      throw e
    })
    if (refused) throw refused
    return reply.code(201).send(out)
  })

  app.post('/api/v1/campus/bookings/:id/decision', { config: { access: 'booking.approve' } }, async (req) => {
    const { id } = Id.parse(req.params)
    const body = z.object({ decision: z.enum(['approve', 'reject']), note: z.string().trim().max(300).optional() }).strict().parse(req.body)
    const version = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const bk = (await db.query(`SELECT * FROM room_booking WHERE id = $1 FOR UPDATE`, [id])).rows[0]
      if (!bk) throw notFound('No such booking.')
      if (bk.version !== version) throw conflict('VERSION_CONFLICT', 'Someone changed this booking. Reload it.', { current_version: bk.version })
      if (!['requested', 'at_risk'].includes(bk.status)) throw conflict('NOT_PENDING', `This booking is already ${bk.status}.`)
      if (body.decision === 'reject' && !body.note) throw unprocessable('REASON_REQUIRED', 'Say why, so the person can plan.', [{ name: 'note', problem: 'required' }])
      const status = body.decision === 'approve' ? 'confirmed' : 'rejected'
      await db.query(`UPDATE room_booking SET status = $2, decided_by = current_actor(), decided_at = now(), decision_note = $3, version = version + 1 WHERE id = $1`, [id, status, body.note ?? null])
      await audit(db, `booking.${body.decision}`, { type: 'room_booking', id }, { before: { status: bk.status }, after: { status } })
      await publish(db, `booking_${status}`, { type: 'room_booking', id }, {})
      return { ...(await db.query(bookingSql('b.id = $1'), [id])).rows[0], message: status === 'confirmed' ? 'Confirmed.' : 'Rejected. The person sees your reason.' }
    })
  })

  app.post('/api/v1/campus/bookings/:id/cancel', { config: { access: 'booking.request' } }, async (req) => {
    const { id } = Id.parse(req.params)
    return withTx(req.ctx(), async (db) => {
      const bk = (await db.query(`SELECT * FROM room_booking WHERE id = $1 FOR UPDATE`, [id])).rows[0]
      if (!bk) throw notFound('No such booking.')
      if (bk.requested_by !== req.auth!.userId && !can(req.auth!.roles, 'booking.approve')) throw notFound('No such booking.')
      if (!['requested', 'confirmed', 'at_risk'].includes(bk.status)) throw conflict('NOT_ACTIVE', `This booking is already ${bk.status}.`)
      await db.query(`UPDATE room_booking SET status = 'cancelled', version = version + 1 WHERE id = $1`, [id])
      await audit(db, 'booking.cancel', { type: 'room_booking', id }, { before: { status: bk.status }, after: { status: 'cancelled' } })
      return { message: 'Cancelled. The room is free again.' }
    })
  })

  app.get('/api/v1/campus/room-use.csv', { config: { access: 'booking.approve' } }, async (req, reply) => {
    const rows = await withTx(req.ctx(), async (db) =>
      (
        await db.query(
          `SELECT r.code, r.name, r.capacity, count(b.id) FILTER (WHERE b.status = 'confirmed') AS confirmed,
                  coalesce(round(sum(extract(epoch FROM b.ends_at - b.starts_at) / 3600) FILTER (WHERE b.status = 'confirmed'), 1), 0) AS hours,
                  coalesce(round(avg(b.attendees::numeric / r.capacity * 100) FILTER (WHERE b.status = 'confirmed')), 0) AS avg_fill_percent
             FROM room r LEFT JOIN room_booking b ON b.room_id = r.id AND b.starts_at > now() - interval '90 days'
            WHERE r.type <> 'office' GROUP BY r.id ORDER BY r.code`,
        )
      ).rows,
    )
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="room-use.csv"')
    return toCsv(['code', 'name', 'capacity', 'confirmed', 'hours', 'avg_fill_percent'], rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, String(v)]))))
  })

  // ---------- Service requests ----------
  app.get('/api/v1/campus/technicians', { config: { access: 'service.manage' } }, async (req) =>
    withTx(req.ctx(), async (db) => ({
      items: (
        await db.query(
          `SELECT t.id, t.full_name, t.trade, t.available,
                  (SELECT count(*) FROM service_request s WHERE s.technician_id = t.id AND s.status IN ('assigned', 'in_progress', 'reopened'))::int AS open
             FROM technician t ORDER BY t.trade, t.full_name`,
        )
      ).rows,
    })),
  )

  app.get('/api/v1/service-requests', { config: { access: 'service.request' } }, async (req) => {
    const q = z.object({ status: z.enum(['open', 'all']).default('open') }).parse(req.query)
    return withTx(req.ctx(), async (db) => {
      const admin = can(req.auth!.roles, 'service.manage')
      const rows = (
        await db.query(
          `${REQUEST_LIST} WHERE ($1 OR s.requested_by = $2 OR $2 = ANY(s.also_reported_by)) AND ($3 = 'all' OR s.status NOT IN ('closed'))
            ORDER BY CASE s.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, s.created_at DESC LIMIT 200`,
          [admin, req.auth!.userId, q.status],
        )
      ).rows
      return { items: rows, targets: TARGETS, emergency: EMERGENCY }
    })
  })

  app.get('/api/v1/service-requests/:id', { config: { access: 'service.request' } }, async (req) => {
    const { id } = Id.parse(req.params)
    return withTx(req.ctx(), async (db) => {
      const r = (await db.query(`${REQUEST_LIST} WHERE s.id = $1`, [id])).rows[0]
      const mine = r && (r.requested_by === req.auth!.userId || can(req.auth!.roles, 'service.manage'))
      if (!mine) throw notFound('No such request.')
      const events = (
        await db.query(`SELECT e.kind, e.note, e.from_status, e.to_status, e.created_at, u.full_name AS by FROM request_event e LEFT JOIN app_user u ON u.id = e.created_by WHERE e.request_id = $1 ORDER BY e.created_at, e.id`, [id])
      ).rows
      return { ...r, events, can_reopen: r.status === 'resolved' && canStillReopen(r.resolved_at), emergency_contact: r.emergency ? EMERGENCY : null }
    })
  })

  /**
   * A request in three steps: place, problem, photo (§6.5 J). Danger words make
   * it critical and the emergency number comes back at once (AC2). The same
   * problem in the same place, still open, is offered to join instead (§6.5 I).
   */
  app.post('/api/v1/service-requests', { config: { access: 'service.request' } }, async (req, reply) => {
    const b = z
      .object({
        category: z.enum(CATEGORIES),
        room_id: z.string().uuid().optional(),
        location: z.string().trim().min(2).max(120).optional(),
        description: z.string().trim().min(5).max(1000),
        report_anyway: z.boolean().default(false),
      })
      .strict()
      .parse(req.body)
    const out = await withTx(req.ctx(), async (db) => {
      const room = b.room_id ? (await db.query(`SELECT id, name FROM room WHERE id = $1`, [b.room_id])).rows[0] : null
      if (b.room_id && !room) throw unprocessable('INVALID', 'Choose a room from the list.', [{ name: 'room_id', problem: 'unknown room' }])
      const location = b.location ?? room?.name
      if (!location) throw unprocessable('INVALID', 'Say where the problem is.', [{ name: 'location', problem: 'required' }])
      const rule = priorityFor(b.category, b.description)
      if (!b.report_anyway && !rule.emergency) {
        const open = (
          await db.query(
            `SELECT id, request_no, description, status, created_at FROM service_request
              WHERE category = $1 AND status NOT IN ('resolved', 'closed') AND (($2::uuid IS NOT NULL AND room_id = $2) OR ($2::uuid IS NULL AND lower(location) = lower($3)))
              ORDER BY created_at DESC LIMIT 3`,
            [b.category, room?.id ?? null, location],
          )
        ).rows
        if (open.length) throw conflict('SIMILAR_OPEN', `${open[0].request_no} already reports a ${b.category.replace('_', '/')} problem in ${location}. Join it, or report yours anyway.`, { open })
      }
      const created = now()
      const t = targetsFor(rule.priority, created)
      const no = await requestNo(db)
      const row = (
        await db.query(
          `INSERT INTO service_request (request_no, category, room_id, location, description, priority, priority_reason, emergency, respond_by, resolve_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
          [no, b.category, room?.id ?? null, location, b.description, rule.priority, rule.reason, rule.emergency, t.respond_by, t.resolve_by],
        )
      ).rows[0]
      await event(db, row.id, 'received', `${rule.priority[0].toUpperCase()}${rule.priority.slice(1)}: ${rule.reason}`, null, 'received')
      await audit(db, 'service_request.create', { type: 'service_request', id: row.id }, { after: { request_no: no, category: b.category, priority: rule.priority } })
      await publish(db, rule.emergency ? 'service_request_critical' : 'service_request_received', { type: 'service_request', id: row.id }, { request_no: no, location })
      return {
        id: row.id,
        request_no: no,
        priority: rule.priority,
        priority_reason: rule.reason,
        respond_by: t.respond_by,
        resolve_by: t.resolve_by,
        emergency_contact: rule.emergency ? EMERGENCY : null,
        message: rule.emergency ? `${no} is critical. ${EMERGENCY.note}` : `${no} received. First response by ${hhmm(t.respond_by)} on ${istDate(t.respond_by)}.`,
      }
    })
    return reply.code(201).send(out)
  })

  app.post('/api/v1/service-requests/:id/join', { config: { access: 'service.request' } }, async (req) => {
    const { id } = Id.parse(req.params)
    return withTx(req.ctx(), async (db) => {
      const r = await loadRequest(db, id, true)
      if (['resolved', 'closed'].includes(r.status)) throw conflict('NOT_OPEN', 'This request is already solved. Report a new one.')
      if (r.requested_by === req.auth!.userId || r.also_reported_by.includes(req.auth!.userId)) return { message: `You are already on ${r.request_no}.` }
      await db.query(`UPDATE service_request SET also_reported_by = array_append(also_reported_by, $2::uuid), version = version + 1 WHERE id = $1`, [id, req.auth!.userId])
      await event(db, id, 'joined', 'Reported the same problem', null, null)
      return { message: `Joined ${r.request_no}. You will see its progress.` }
    })
  })

  const transition = (path: string, kind: 'assign' | 'progress' | 'priority') =>
    app.post(`/api/v1/service-requests/:id/${path}`, { config: { access: 'service.manage' } }, async (req) => {
      const { id } = Id.parse(req.params)
      const version = ifMatch(req)
      return withTx(req.ctx(), async (db) => {
        const r = await loadRequest(db, id, true)
        if (r.version !== version) throw conflict('VERSION_CONFLICT', 'Someone changed this request. Reload it.', { current_version: r.version })
        if (r.status === 'closed') throw conflict('CLOSED', 'This request is closed.')
        if (kind === 'assign') {
          const { technician_id } = z.object({ technician_id: z.string().uuid() }).strict().parse(req.body)
          const tech = (await db.query(`SELECT id, full_name, available FROM technician WHERE id = $1`, [technician_id])).rows[0]
          if (!tech) throw unprocessable('INVALID', 'Choose a technician.', [{ name: 'technician_id', problem: 'unknown' }])
          if (!tech.available) throw conflict('NOT_AVAILABLE', `${tech.full_name} is not available today.`)
          await db.query(`UPDATE service_request SET technician_id = $2, status = 'assigned', first_response_at = coalesce(first_response_at, now()), version = version + 1 WHERE id = $1`, [id, tech.id])
          await event(db, id, 'assigned', `Assigned to ${tech.full_name}`, r.status, 'assigned')
          return { message: `${r.request_no} is with ${tech.full_name}.` }
        }
        if (kind === 'priority') {
          const b = z.object({ priority: z.enum(['critical', 'high', 'normal', 'low']), reason: z.string().trim().min(3).max(200) }).strict().parse(req.body)
          const t = targetsFor(b.priority as Priority, r.created_at)
          await db.query(`UPDATE service_request SET priority = $2, priority_reason = $3, respond_by = $4, resolve_by = $5, version = version + 1 WHERE id = $1`, [id, b.priority, b.reason, t.respond_by, t.resolve_by])
          await event(db, id, 'priority', `${r.priority} → ${b.priority}: ${b.reason}`, null, null)
          await audit(db, 'service_request.priority', { type: 'service_request', id }, { before: { priority: r.priority }, after: { priority: b.priority } })
          return { message: `Priority is now ${b.priority}. Targets moved.` }
        }
        const b = z.object({ status: z.enum(['in_progress', 'resolved']), note: z.string().trim().max(1000).optional() }).strict().parse(req.body)
        if (!r.technician_id) throw conflict('NOT_ASSIGNED', 'Assign a technician first.')
        if (b.status === 'resolved' && !b.note) throw unprocessable('NOTE_REQUIRED', 'Say what was done.', [{ name: 'note', problem: 'required' }])
        if (b.status === r.status) throw conflict('SAME_STATUS', `It is already ${b.status.replace('_', ' ')}.`)
        await db.query(`UPDATE service_request SET status = $2, resolved_at = CASE WHEN $2 = 'resolved' THEN now() ELSE resolved_at END, version = version + 1 WHERE id = $1`, [id, b.status])
        await event(db, id, b.status, b.note ?? null, r.status, b.status)
        if (b.status === 'resolved') await publish(db, 'service_request_resolved', { type: 'service_request', id }, { request_no: r.request_no })
        return { message: b.status === 'resolved' ? `Marked solved. The person who asked can confirm or reopen it within ${REOPEN_DAYS} days.` : 'Work has started.' }
      })
    })
  transition('assign', 'assign')
  transition('progress', 'progress')
  transition('priority', 'priority')

  /** The person who asked confirms, or reopens within 3 days (§6.5 F8, AC3). */
  for (const answer of ['confirm', 'reopen'] as const)
  app.post(`/api/v1/service-requests/:id/${answer}`, { config: { access: 'service.request' } }, async (req) => {
    const { id } = Id.parse(req.params)
    const body = z.object({ note: z.string().trim().max(1000).optional() }).strict().parse(req.body ?? {})
    return withTx(req.ctx(), async (db) => {
      const r = await loadRequest(db, id, true)
      if (r.requested_by !== req.auth!.userId) throw forbidden('Only the person who reported it can do this.')
      if (r.status !== 'resolved') throw conflict('NOT_RESOLVED', 'This request is not marked solved yet.')
      if (answer === 'confirm') {
        await db.query(`UPDATE service_request SET status = 'closed', version = version + 1 WHERE id = $1`, [id])
        await event(db, id, 'confirmed', body.note ?? 'Confirmed solved', 'resolved', 'closed')
        return { message: 'Thank you. The request is closed.' }
      }
      if (!canStillReopen(r.resolved_at)) throw conflict('REOPEN_WINDOW_CLOSED', `Requests can be reopened within ${REOPEN_DAYS} days. Report a new one.`)
      if (!body.note) throw unprocessable('NOTE_REQUIRED', 'Say what is still wrong.', [{ name: 'note', problem: 'required' }])
      await db.query(`UPDATE service_request SET status = 'reopened', version = version + 1 WHERE id = $1`, [id])
      await event(db, id, 'reopened', body.note, 'resolved', 'reopened')
      await publish(db, 'service_request_reopened', { type: 'service_request', id }, { request_no: r.request_no })
      return { message: `${r.request_no} is open again. Its history stays.` }
    })
  })

  app.get('/api/v1/service-requests.csv', { config: { access: 'service.manage' } }, async (req, reply) => {
    const rows = await withTx(req.ctx(), async (db) => (await db.query(`${REQUEST_LIST} WHERE s.status NOT IN ('closed') ORDER BY s.created_at`)).rows)
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="open-requests.csv"')
    const h = ['request_no', 'priority', 'status', 'category', 'location', 'technician', 'respond_by', 'resolve_by', 'overdue'] as const
    return toCsv(h, rows.map((r) => Object.fromEntries(h.map((k) => [k, r[k] instanceof Date ? r[k].toISOString() : String(r[k] ?? '')]))))
  })
}
