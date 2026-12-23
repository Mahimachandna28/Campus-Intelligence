import type { Db } from '../../db/pool.js'
import { now } from '../../lib/clock.js'

/** Cleaning time kept after every booking (PRD §6.5 G). */
export const CLEANING_MIN = 15
const IST = 330 * 60_000
const MIN = 60_000

/**
 * The emergency contact shown at once for a critical request. It is written
 * by the institution, never generated (§6.5 G): an online form is not an
 * emergency service.
 */
export const EMERGENCY = { label: 'Campus security, 24 hours', phone: '0731-400-1100', note: 'Call now. Do not wait for a reply to this request.' }

export type Block = { kind: 'booking' | 'class'; room_id: string; starts_at: Date; ends_at: Date; blocked_until: Date; label: string; booking_id?: string; status?: string }

/** "2026-12-18" in India, for a moment. */
export const istDate = (d: Date) => new Date(d.getTime() + IST).toISOString().slice(0, 10)
/** 14:00 in India on an Indian date. */
export const istAt = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`)
export const hhmm = (d: Date) => new Date(d.getTime() + IST).toISOString().slice(11, 16)
/** Monday = 1 … Sunday = 7, in India. */
const istWeekday = (date: string) => ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1

/**
 * Everything that occupies rooms on one Indian date: bookings that still hold
 * their room, and classes of the published timetable, which come first (§6.5 G).
 */
export async function blocksOn(db: Db, date: string, roomIds?: string[]): Promise<Block[]> {
  const from = istAt(date, '00:00')
  const to = new Date(from.getTime() + 24 * 60 * MIN)
  const bookings = (
    await db.query(
      `SELECT b.id, b.room_id, b.starts_at, b.ends_at, b.blocked_until, b.purpose, b.status
         FROM room_booking b
        WHERE b.status IN ('requested', 'confirmed', 'at_risk') AND b.starts_at < $2 AND b.blocked_until > $1
          AND ($3::uuid[] IS NULL OR b.room_id = ANY($3))`,
      [from, to, roomIds ?? null],
    )
  ).rows.map(
    (r): Block => ({ kind: 'booking', room_id: r.room_id, starts_at: r.starts_at, ends_at: r.ends_at, blocked_until: r.blocked_until, label: r.purpose, booking_id: r.id, status: r.status }),
  )
  const day = istWeekday(date)
  const slots = (await db.query(`SELECT to_char(starts_at, 'HH24:MI') AS s, to_char(ends_at, 'HH24:MI') AS e FROM time_slot WHERE day = $1 ORDER BY starts_at`, [day])).rows as { s: string; e: string }[]
  const classes = slots.length
    ? (
        await db.query(
          `SELECT m.room_id, m.first_period, m.length, c.code AS course, s.code AS section
             FROM meeting m JOIN timetable_version v ON v.id = m.version_id AND v.status = 'published'
             JOIN course c ON c.id = m.course_id JOIN section s ON s.id = m.section_id
            WHERE m.day = $1 AND m.room_id IS NOT NULL AND ($2::uuid[] IS NULL OR m.room_id = ANY($2))`,
          [day, roomIds ?? null],
        )
      ).rows.flatMap((m): Block[] => {
        const first = slots[m.first_period - 1]
        const last = slots[m.first_period - 1 + m.length - 1]
        if (!first || !last) return []
        const starts = istAt(date, first.s)
        const ends = istAt(date, last.e)
        return [{ kind: 'class', room_id: m.room_id, starts_at: starts, ends_at: ends, blocked_until: ends, label: `${m.course} · ${m.section}` }]
      })
    : []
  return [...bookings, ...classes]
}

/** new.start < other.blocked_end AND new.blocked_end > other.start (§6.5 G, with this booking's own cleaning). */
export const overlaps = (start: Date, end: Date, b: Block) => start < b.blocked_until && new Date(end.getTime() + CLEANING_MIN * MIN) > b.starts_at

export function firstConflict(blocks: Block[], roomId: string, start: Date, end: Date, exceptBooking?: string) {
  return blocks
    .filter((b) => b.room_id === roomId && (!exceptBooking || b.booking_id !== exceptBooking) && overlaps(start, end, b))
    .sort((a, b) => a.starts_at.getTime() - b.starts_at.getTime())[0]
}

type Room = { id: string; code: string; name: string; type: string; capacity: number; equipment: string[] }
export type Alternative = { room_id: string; room: string; capacity: number; starts_at: string; ends_at: string; why: string }

/** Rooms people may book: halls, labs and classrooms that are in service. */
export async function bookableRooms(db: Db): Promise<Room[]> {
  return (await db.query(`SELECT id, code, name, type, capacity, equipment FROM room WHERE bookable AND status = 'active' AND type <> 'office' ORDER BY capacity, code`)).rows
}

/**
 * Two ways out of a refused booking (§6.5 D, AC1): the same room from the
 * first free moment that day, and the smallest other room that fits and is
 * free at the time asked for.
 */
export async function alternatives(db: Db, room: Room, start: Date, end: Date, attendees: number, equipment: string[] = []): Promise<Alternative[]> {
  const date = istDate(start)
  const rooms = await bookableRooms(db)
  const blocks = await blocksOn(db, date)
  const out: Alternative[] = []
  const dur = end.getTime() - start.getTime()
  const closes = istAt(date, '21:00')
  // Same room, later the same day.
  let t = start
  for (let i = 0; i < 40; i++) {
    const c = firstConflict(blocks, room.id, t, new Date(t.getTime() + dur))
    if (!c) break
    t = c.blocked_until
  }
  if (t > start && t.getTime() + dur <= closes.getTime() && !firstConflict(blocks, room.id, t, new Date(t.getTime() + dur))) {
    out.push({ room_id: room.id, room: room.name, capacity: room.capacity, starts_at: t.toISOString(), ends_at: new Date(t.getTime() + dur).toISOString(), why: `The same room from ${hhmm(t)}` })
  }
  // Another room at the same time: the smallest that fits.
  const other = rooms.find((r) => r.id !== room.id && r.capacity >= attendees && equipment.every((e) => r.equipment.includes(e)) && !firstConflict(blocks, r.id, start, end))
  if (other) out.push({ room_id: other.id, room: other.name, capacity: other.capacity, starts_at: start.toISOString(), ends_at: end.toISOString(), why: `${other.name} (${other.capacity} seats) at ${hhmm(start)}` })
  return out
}

// ---------- Service requests ----------

export const CATEGORIES = ['electrical', 'plumbing', 'it_av', 'furniture', 'cleaning', 'painting', 'other'] as const
export type Priority = 'critical' | 'high' | 'normal' | 'low'

/** Words that make a request critical at once (§6.5 G). */
const DANGER = /\b(spark(s|ing)?|smoke|smoking|gas|fire|burning|shock(ed)?)\b|water (near|on|in) (the )?(wiring|wires?|switch(es)?|sockets?|board)/i

/** Priority by rule; a person can change it afterwards (§6.5 E). */
export function priorityFor(category: string, text: string): { priority: Priority; reason: string; emergency: boolean } {
  const danger = text.match(DANGER)
  if (danger) return { priority: 'critical', reason: `Says “${danger[0].toLowerCase()}”: a danger word makes it critical`, emergency: true }
  if (/\bno (power|electricity|light)\b|power cut|power (is )?(off|gone)/i.test(text)) return { priority: 'high', reason: 'No power in a room', emergency: false }
  if (category === 'plumbing' && /\b(leak(ing)?|flood(ing|ed)?|overflow(ing)?|no water)\b/i.test(text)) return { priority: 'high', reason: 'Water leaking or no water', emergency: false }
  if (category === 'furniture' || category === 'painting' || category === 'cleaning') return { priority: 'low', reason: `${category[0].toUpperCase()}${category.slice(1)} work`, emergency: false }
  return { priority: 'normal', reason: category === 'it_av' ? 'Equipment fault' : 'A fault to repair', emergency: false }
}

/** First response and target to solve (§6.5 G), in working minutes except for critical ones. */
export const TARGETS: Record<Priority, { respond: number; resolve: number; working: boolean; label: string }> = {
  critical: { respond: 15, resolve: 4 * 60, working: false, label: '15 minutes · 4 hours' },
  high: { respond: 60, resolve: 8 * 60, working: true, label: '1 hour · 1 day' },
  normal: { respond: 4 * 60, resolve: 3 * 8 * 60, working: true, label: '4 hours · 3 days' },
  low: { respond: 8 * 60, resolve: 10 * 8 * 60, working: true, label: '1 day · 10 days' },
}
const OPEN_H = 9
const CLOSE_H = 17

/** Adds working minutes: Monday to Saturday, 09:00 to 17:00 in India. A working day is 8 hours. */
export function addWorking(from: Date, minutes: number): Date {
  let t = new Date(from.getTime() + IST) // shifted so UTC fields read as Indian time
  let left = minutes
  for (let guard = 0; guard < 400 && left > 0; guard++) {
    const dow = t.getUTCDay() // 0 = Sunday
    const h = t.getUTCHours() + t.getUTCMinutes() / 60
    if (dow === 0 || h >= CLOSE_H) {
      t = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() + 1, OPEN_H))
      continue
    }
    if (h < OPEN_H) {
      t = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate(), OPEN_H))
      continue
    }
    const close = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate(), CLOSE_H)
    const step = Math.min(left, (close - t.getTime()) / MIN)
    t = new Date(t.getTime() + step * MIN)
    left -= step
  }
  return new Date(t.getTime() - IST)
}

export function targetsFor(priority: Priority, from: Date) {
  const g = TARGETS[priority]
  const add = (m: number) => (g.working ? addWorking(from, m) : new Date(from.getTime() + m * MIN))
  return { respond_by: add(g.respond), resolve_by: add(g.resolve) }
}

/** The person who asked can reopen a solved request within 3 days (§6.5 F8). */
export const REOPEN_DAYS = 3
export const canStillReopen = (resolvedAt: Date | null) => !!resolvedAt && now().getTime() - resolvedAt.getTime() <= REOPEN_DAYS * 24 * 60 * MIN
