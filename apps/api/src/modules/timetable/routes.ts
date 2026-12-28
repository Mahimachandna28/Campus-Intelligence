import type { FastifyInstance } from 'fastify'
import { markBookingsAtRisk } from '../campus/routes.js'
import { z } from 'zod'
import type { Db } from '../../db/pool.js'
import { withTx } from '../../db/tx.js'
import { audit } from '../../lib/audit.js'
import { ApiError, conflict, forbidden, notFound, unprocessable } from '../../lib/errors.js'
import { idempotent } from '../../lib/idempotency.js'
import { publish } from '../../lib/outbox.js'
import { samplePdf } from '../../lib/pdf.js'
import { ifMatch } from '../../lib/versioning.js'
import { affected, bump, editable, indexFor, loadVersion, meetingsOf, newDraft, newId, publishedVersion, recheck, saveMeetings, snapshot, type VersionRow } from './core.js'
import { cells, changed, check, DAY, feasibility, generate, Index, needs, penalty, repair, teacherHours, unplaced, type Meeting, type Progress } from './solver.js'

const Id = z.object({ id: z.string().uuid() })

/** Generation runs beside the request: the studio polls its progress and may stop it (§9.4 loading state). */
const running = new Map<string, { progress: Progress; cancel: boolean; started: number; done?: Record<string, unknown>; error?: string }>()

/** A version as the studio shows it: meetings with names, the checker's result, and what changed since the published one. */
async function view(db: Db, v: VersionRow) {
  const ms = await meetingsOf(db, v.id)
  const ix = await indexFor(db, v.intake_id, ms)
  const pub = await publishedVersion(db, v.intake_id)
  const pubMs = pub && pub.id !== v.id ? await meetingsOf(db, pub.id) : null
  const hard = check(ix, ms)
  const changedIds = new Set(changed(ms, pubMs).map((m) => m.id))
  const intake = (await db.query(`SELECT i.id, i.code, p.code AS programme FROM intake i JOIN programme p ON p.id = i.programme_id WHERE i.id = $1`, [v.intake_id])).rows[0]
  const versions = (
    await db.query(`SELECT id, number, status, label, hard_conflicts, penalty, updated_at FROM timetable_version WHERE intake_id = $1 ORDER BY number DESC`, [v.intake_id])
  ).rows
  const hours = teacherHours(ms)
  return {
    id: v.id,
    number: v.number,
    status: v.status,
    label: v.label,
    version: v.version,
    based_on_id: v.based_on_id,
    published: pub ? { id: pub.id, number: pub.number } : null,
    intake,
    versions,
    slots: ix.s.slots,
    rooms: ix.s.rooms.map(({ id, code, name, type, capacity, active }) => ({ id, code, name, type, capacity, active })),
    teachers: ix.s.teachers.map((t) => ({ id: t.id, name: t.name, limit_h: t.limit_h, other_h: t.other_h, hours: hours.get(t.id) ?? 0 })).filter((t) => t.hours > 0 || ix.s.groups.some((g) => t.id === g.teacher_id)),
    sections: [...new Map(ix.s.groups.map((g) => [g.section_id, { id: g.section_id, code: g.section }])).values()],
    groups: ix.s.groups.map((g) => ({ id: g.id, section_id: g.section_id, section: g.section, course: g.course, course_name: g.course_name, code: g.code, students: g.students, whole: g.whole, active: g.active, hours: g.hours, room_type: g.room_type, teacher_id: g.teacher_id })),
    meetings: ms.map((m) => ({ ...m, changed: changedIds.has(m.id), conflicts: hard.filter((c) => c.meeting_ids.includes(m.id)).map((c) => c.code) })),
    conflicts: hard,
    unplaced: unplaced(ix, ms),
    penalty: penalty(ix, ms, pubMs),
    changed_meetings: changedIds.size,
    removed_since_published: pubMs ? changed(pubMs, ms).length : 0,
    submitted_by: v.submitted_by,
  }
}

async function intakeFor(db: Db, intakeId?: string) {
  const r = intakeId
    ? (await db.query(`SELECT id FROM intake WHERE id = $1`, [intakeId])).rows[0]
    : (await db.query(`SELECT i.id FROM intake i JOIN section s ON s.intake_id = i.id JOIN teaching_group g ON g.section_id = s.id ORDER BY i.starts_on DESC LIMIT 1`)).rows[0]
  if (!r) throw notFound('No intake has sections and courses yet. Add sections and courses, then generate.')
  return r.id as string
}

export async function timetableRoutes(app: FastifyInstance) {
  /** The intake's versions and the one to open: the draft if there is one, else the published one. */
  app.get('/api/v1/timetables', { config: { access: 'timetable.draft' } }, async (req) => {
    const q = z.object({ intake_id: z.string().uuid().optional() }).parse(req.query)
    return withTx(req.ctx(), async (db) => {
      const intake = await intakeFor(db, q.intake_id).catch(() => null)
      if (!intake) return { intake: null, versions: [], open_id: null }
      const versions = (await db.query(`SELECT id, number, status, label, hard_conflicts, unplaced_h, penalty FROM timetable_version WHERE intake_id = $1 ORDER BY number DESC`, [intake])).rows
      const intakes = (
        await db.query(`SELECT DISTINCT i.id, i.code, p.code AS programme, i.starts_on FROM intake i JOIN programme p ON p.id = i.programme_id JOIN section s ON s.intake_id = i.id JOIN teaching_group g ON g.section_id = s.id ORDER BY i.starts_on DESC`)
      ).rows
      const open = versions.find((v) => v.status === 'draft') ?? versions.find((v) => v.status === 'submitted') ?? versions.find((v) => v.status === 'published') ?? versions[0]
      return { intake, intakes, versions, open_id: open?.id ?? null }
    })
  })

  app.get('/api/v1/timetables/:id', { config: { access: 'timetable.draft' } }, async (req) => {
    const { id } = Id.parse(req.params)
    return withTx(req.ctx(), async (db) => view(db, await loadVersion(db, id)))
  })

  /** The registrar sees the version waiting for approval and what changed since the published one (§6.2 F8). */
  app.get('/api/v1/timetables/:id/review', { config: { access: 'timetable.approve' } }, async (req) => {
    const { id } = Id.parse(req.params)
    return withTx(req.ctx(), async (db) => view(db, await loadVersion(db, id)))
  })

  app.get('/api/v1/timetable-approvals', { config: { access: 'timetable.approve' } }, async (req) =>
    withTx(req.ctx(), async (db) => ({
      items: (
        await db.query(
          `SELECT v.id, v.number, v.label, v.hard_conflicts, v.penalty, v.submitted_at, u.full_name AS submitted_by, i.code AS intake, p.code AS programme,
                  (v.checked->>'meetings')::int AS meetings, jsonb_array_length(coalesce(v.checked->'changed_ids', '[]')) AS changed
             FROM timetable_version v JOIN intake i ON i.id = v.intake_id JOIN programme p ON p.id = i.programme_id LEFT JOIN app_user u ON u.id = v.submitted_by
            WHERE v.status = 'submitted' ORDER BY v.submitted_at`,
        )
      ).rows,
    })),
  )

  /** Compare two versions: meetings added, removed and moved (§9.4 Compare versions). */
  app.get('/api/v1/timetables/:id/compare', { config: { access: 'timetable.draft' } }, async (req) => {
    const { id } = Id.parse(req.params)
    const q = z.object({ with: z.string().uuid() }).parse(req.query)
    return withTx(req.ctx(), async (db) => {
      const a = await loadVersion(db, id)
      const b = await loadVersion(db, q.with)
      if (a.intake_id !== b.intake_id) throw unprocessable('INVALID', 'Both versions must belong to the same intake.', [{ name: 'with', problem: 'other intake' }])
      const am = await meetingsOf(db, a.id)
      const bm = await meetingsOf(db, b.id)
      const ix = await indexFor(db, a.intake_id, [...am, ...bm])
      const only = (x: Meeting[], y: Meeting[]) => changed(x, y)
      const describe = (m: Meeting) => ({ ...m, label: ix.label(ix.groups.get(m.group_id)!), section: ix.groups.get(m.group_id)!.section, when: ix.time(m.day, m.first), room: m.room_id ? ix.rooms.get(m.room_id)?.name : null, teacher: m.teacher_id ? ix.teachers.get(m.teacher_id)?.name : null })
      const added = only(am, bm).map(describe)
      const removed = only(bm, am).map(describe)
      // A meeting of the same group that only moved shows once, as a move.
      const moved: { from: ReturnType<typeof describe>; to: ReturnType<typeof describe> }[] = []
      for (const ad of [...added]) {
        const r = removed.find((x) => x.group_id === ad.group_id && x.length === ad.length)
        if (r) {
          moved.push({ from: r, to: ad })
          added.splice(added.indexOf(ad), 1)
          removed.splice(removed.indexOf(r), 1)
        }
      }
      const teacherChanges = am.filter((m) => bm.some((x) => x.group_id === m.group_id && x.day === m.day && x.first === m.first && x.room_id === m.room_id && x.teacher_id !== m.teacher_id)).map(describe)
      return { a: { id: a.id, number: a.number, status: a.status }, b: { id: b.id, number: b.number, status: b.status }, moved, added, removed, teacher_changes: teacherChanges, unchanged: am.length - added.length - moved.length }
    })
  })

  /** A new draft from the published version, with teachers from the Faculty allocation. */
  app.post('/api/v1/timetables', { config: { access: 'timetable.draft' } }, async (req, reply) => {
    const body = z.object({ intake_id: z.string().uuid().optional(), label: z.string().trim().max(120).optional() }).strict().parse(req.body ?? {})
    return idempotent(req, reply, async (db) => {
      const intake = await intakeFor(db, body.intake_id)
      const { v, base, checked } = await newDraft(db, intake, body.label)
      return { status: 201, body: { id: v.id, number: v.number, message: `Version ${v.number} is a draft${base ? `, copied from version ${base.number}` : ''}. ${checked.hard.length} hard conflicts.` } }
    })
  })

  /** Quick check before starting (§6.2 G): numbers no algorithm can get past. */
  app.get('/api/v1/timetables/:id/feasibility', { config: { access: 'timetable.draft' } }, async (req) => {
    const { id } = Id.parse(req.params)
    return withTx(req.ctx(), async (db) => {
      const v = await loadVersion(db, id)
      const causes = feasibility(new Index(await snapshot(db, v.intake_id)))
      return { feasible: causes.length === 0, causes }
    })
  })

  /** Generate (§6.2 F3): checks the inputs first, then places meetings beside the request. */
  app.post('/api/v1/timetables/:id/generate', { config: { access: 'timetable.draft' } }, async (req, reply) => {
    const { id } = Id.parse(req.params)
    const seen = ifMatch(req)
    const body = z.object({ keep_unlocked: z.boolean().default(false), max_seconds: z.number().int().min(1).max(60).default(60) }).strict().parse(req.body ?? {})
    const ctx = req.ctx()
    const prep = await withTx(ctx, async (db) => {
      const v = await editable(db, id, seen)
      const ix = new Index(await snapshot(db, v.intake_id))
      const causes = feasibility(ix)
      if (causes.length)
        throw new ApiError(422, 'INFEASIBLE', causes[0].message, [{ name: 'inputs', problem: causes.map((c) => c.message).join('; ') }], { causes })
      const all = await meetingsOf(db, v.id)
      const pub = await publishedVersion(db, v.intake_id)
      return { v, ix, locked: all.filter((m) => m.locked && ix.groups.get(m.group_id)?.active), pubMs: pub ? await meetingsOf(db, pub.id) : null, total: needs(ix, all.filter((m) => m.locked)).length }
    })
    if (running.get(id) && !running.get(id)!.done && !running.get(id)!.error) throw conflict('GENERATING', 'This version is already being generated.')
    const job = { progress: { placed: 0, total: prep.total, steps: 0 }, cancel: false, started: Date.now() } as NonNullable<ReturnType<typeof running.get>>
    running.set(id, job)
    // On Vercel nothing runs after the response, and the next request may reach another
    // instance: generate within this request and keep the result in the database.
    const serverless = !!process.env.VERCEL
    const work = (async () => {
      try {
        const out = await generate(prep.ix, {
          locked: prep.locked,
          published: prep.pubMs,
          deadlineMs: Math.min(body.max_seconds, serverless ? 40 : 60) * 1000,
          newId,
          cancelled: () => job.cancel,
          onProgress: async (p) => {
            job.progress = p
            // Paced a little so people can follow it; a real run of hundreds of meetings needs no pacing.
            if (!serverless) await new Promise((r) => setTimeout(r, Math.max(2, Math.round(900 / Math.max(1, p.total)))))
          },
        })
        job.done = await withTx(ctx, async (db) => {
          const v = await loadVersion(db, id, true)
          if (v.status !== 'draft' || v.version !== seen) return { stopped: 'stale', message: 'The draft changed while generating; nothing was saved.' }
          const rev = await bump(db, v)
          await saveMeetings(db, v, out.meetings, rev)
          const r = await recheck(db, { ...v, version: rev })
          await audit(db, 'timetable.generate', { type: 'timetable_version', id }, { after: { placed: out.meetings.length, unplaced: out.unplaced.length, stopped: out.stopped, hard: r.hard.length } })
          const what = out.stopped === 'done' ? 'Generated' : out.stopped === 'cancelled' ? 'Stopped; the best draft so far is kept' : 'Stopped at the time limit; the best draft is kept'
          const message = `${what}. ${out.meetings.length} meetings placed, ${r.hard.length} hard conflicts${out.unplaced.length ? `, not placed: ${out.unplaced.map((u) => u.label).join(', ')}` : ''}.`
          await db.query(`UPDATE timetable_version SET generation = $2 WHERE id = $1`, [
            id,
            JSON.stringify({ steps: out.steps, stopped: out.stopped, placed: out.meetings.length, at: new Date().toISOString(), message, hard_conflicts: r.hard.length, version: rev }),
          ])
          return {
            stopped: out.stopped,
            placed: out.meetings.length,
            unplaced: out.unplaced,
            hard_conflicts: r.hard.length,
            version: rev,
            message,
          }
        })
      } catch (e) {
        job.error = (e as Error).message
      }
    })()
    if (serverless) await work
    return reply.code(202).send({ running: !serverless, total: prep.total, message: `Placing meetings: 0 of ${prep.total}` })
  })

  app.get('/api/v1/timetables/:id/generation', { config: { access: 'timetable.draft' } }, async (req) => {
    const { id } = Id.parse(req.params)
    const job = running.get(id)
    if (!job) {
      // Another instance ran it (Vercel): the last result is kept with the version for a few minutes.
      const g = await withTx(req.ctx(), async (db) => (await db.query(`SELECT generation FROM timetable_version WHERE id = $1`, [id])).rows[0]?.generation)
      if (g?.message && Date.now() - new Date(g.at).getTime() < 5 * 60_000) return { running: false, placed: g.placed, total: g.placed, message: g.message, result: g, error: null }
      return { running: false }
    }
    return {
      running: !job.done && !job.error,
      placed: job.progress.placed,
      total: job.progress.total,
      message: job.done ? (job.done.message as string) : job.error ? job.error : `Placing meetings: ${job.progress.placed} of ${job.progress.total}`,
      result: job.done ?? null,
      error: job.error ?? null,
    }
  })

  app.post('/api/v1/timetables/:id/generation/stop', { config: { access: 'timetable.draft' } }, async (req) => {
    const { id } = Id.parse(req.params)
    const job = running.get(id)
    if (job) job.cancel = true
    return { stopping: !!job }
  })

  /** Possible cells for one meeting (§6.2 J: choosing a meeting shows the reason and possible cells). */
  app.get('/api/v1/timetables/:id/meetings/:meeting/cells', { config: { access: 'timetable.draft' } }, async (req) => {
    const p = z.object({ id: z.string().uuid(), meeting: z.string().uuid() }).parse(req.params)
    return withTx(req.ctx(), async (db) => {
      const v = await loadVersion(db, p.id)
      const ms = await meetingsOf(db, v.id)
      const m = ms.find((x) => x.id === p.meeting)
      if (!m) throw notFound('No such meeting in this version.')
      const ix = await indexFor(db, v.intake_id, ms)
      const g = ix.groups.get(m.group_id)!
      const rest = ms.filter((x) => x.id !== m.id)
      const t = m.teacher_id ? ix.teachers.get(m.teacher_id) : undefined
      const list = cells(ix, { group: g, length: m.length, teachers: t ? [t] : ix.s.teachers.filter((x) => x.qualified.includes(g.course_id)), rooms: ix.s.rooms.filter((r) => ix.roomFits(g, r)) }, rest, teacherHours(rest))
      return { meeting_id: m.id, cells: list.map((c) => ({ day: c.day, first: c.first, room_id: c.room_id, teacher_id: c.teacher_id, when: ix.time(c.day, c.first) })) }
    })
  })

  /** Move a meeting by hand. A move that breaks a hard rule is refused with the reason (§9.4). */
  app.patch('/api/v1/timetables/:id/meetings/:meeting', { config: { access: 'timetable.draft' } }, async (req) => {
    const p = z.object({ id: z.string().uuid(), meeting: z.string().uuid() }).parse(req.params)
    const body = z
      .object({ day: z.number().int().min(1).max(7).optional(), first: z.number().int().min(1).max(12).optional(), room_id: z.string().uuid().optional(), teacher_id: z.string().uuid().optional(), locked: z.boolean().optional() })
      .strict()
      .parse(req.body)
    const seen = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const v = await editable(db, p.id, seen)
      const ms = await meetingsOf(db, v.id)
      const m = ms.find((x) => x.id === p.meeting)
      if (!m) throw notFound('No such meeting in this version.')
      const ix = await indexFor(db, v.intake_id, ms)
      if (m.locked && (body.day || body.first || body.room_id || body.teacher_id) && body.locked !== false) throw conflict('LOCKED', 'This meeting is locked. Unlock it to move it.')
      const next = { ...m, ...body }
      const after = ms.map((x) => (x.id === m.id ? next : x))
      const before = new Set(check(ix, ms).map((c) => c.id))
      const fresh = check(ix, after).filter((c) => !before.has(c.id) && c.meeting_ids.includes(m.id))
      if (fresh.length) throw new ApiError(422, fresh[0].code, fresh[0].message, [{ name: 'meeting', problem: fresh.map((c) => c.message).join('; ') }], { conflicts: fresh })
      const rev = await bump(db, v)
      await saveMeetings(db, v, after, rev)
      const r = await recheck(db, { ...v, version: rev }, ix)
      const g = ix.groups.get(m.group_id)!
      await audit(db, body.locked !== undefined && Object.keys(body).length === 1 ? (body.locked ? 'timetable.lock' : 'timetable.unlock') : 'timetable.move', { type: 'meeting', id: m.id }, { before: m, after: next })
      return {
        version: rev,
        hard_conflicts: r.hard.length,
        message: body.locked !== undefined && Object.keys(body).length === 1 ? `${ix.label(g)} ${body.locked ? 'locked' : 'unlocked'}` : `${ix.label(g)} moved to ${ix.time(next.day, next.first)}. ${r.hard.length} hard conflicts`,
      }
    })
  })

  /** Repair selected conflicts: shows before and after, changes nothing (§6.2 F7). */
  app.post('/api/v1/timetables/:id/repair-proposals', { config: { access: 'timetable.draft' } }, async (req) => {
    const { id } = Id.parse(req.params)
    const body = z.object({ conflict_ids: z.array(z.string().max(400)).max(200).optional() }).strict().parse(req.body ?? {})
    return withTx(req.ctx(), async (db) => {
      const v = await loadVersion(db, id)
      return { ...(await proposeRepair(db, v, body.conflict_ids)).public, version: v.version }
    })
  })

  /** Apply the repair: recomputed from the same draft, so it is the one that was shown. */
  app.post('/api/v1/timetables/:id/repairs', { config: { access: 'timetable.draft' } }, async (req) => {
    const { id } = Id.parse(req.params)
    const seen = ifMatch(req)
    const body = z.object({ conflict_ids: z.array(z.string().max(400)).max(200).optional() }).strict().parse(req.body ?? {})
    return withTx(req.ctx(), async (db) => {
      const v = await editable(db, id, seen)
      const { result, public: shown } = await proposeRepair(db, v, body.conflict_ids)
      if (!result.ok) throw unprocessable('REPAIR_FAILED', result.message, [{ name: 'conflict_ids', problem: 'no repair found' }])
      // Lab groups the repair creates, and the whole-section group they replace (§6.2: split into B1/B2).
      for (const g of result.new_groups) {
        await db.query(`INSERT INTO teaching_group (id, section_id, course_id, code, students, whole_section) VALUES ($1, $2, $3, $4, $5, false)`, [g.id, g.section_id, g.course_id, g.code, g.students])
      }
      for (const gid of result.retired_groups) await db.query(`UPDATE teaching_group SET status = 'retired', version = version + 1 WHERE id = $1 AND status = 'active'`, [gid])
      const rev = await bump(db, v)
      await saveMeetings(db, v, result.meetings, rev)
      const r = await recheck(db, { ...v, version: rev })
      await audit(db, 'timetable.repair', { type: 'timetable_version', id }, { after: { changes: shown.changes.length, hard_before: result.hard_before, hard_after: r.hard.length } })
      return { ...shown, version: rev, hard_after: r.hard.length }
    })
  })

  /** Submit (§6.2 F8): only with 0 hard conflicts and everything placed. From here the database refuses double booking. */
  app.post('/api/v1/timetables/:id/submit', { config: { access: 'timetable.draft' } }, async (req) => {
    const { id } = Id.parse(req.params)
    const seen = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const v = await editable(db, id, seen)
      const r = await recheck(db, v)
      if (r.hard.length) throw unprocessable('HARD_CONFLICTS', `${r.hard.length} hard conflicts remain. Repair them before submitting.`, [{ name: 'conflicts', problem: r.hard.map((c) => c.message).join('; ') }])
      if (r.unplaced.length) throw unprocessable('NOT_PLACED', `Not placed: ${r.unplaced.map((u) => `${u.label} (${u.missing_h} h)`).join(', ')}.`, [{ name: 'unplaced', problem: 'meetings missing' }])
      await db.query(`UPDATE meeting SET frozen = true WHERE version_id = $1`, [id])
      const row = (await db.query(`UPDATE timetable_version SET status = 'submitted', submitted_by = current_actor(), submitted_at = now(), version = version + 1 WHERE id = $1 RETURNING version`, [id])).rows[0]
      await audit(db, 'timetable.submit', { type: 'timetable_version', id }, { after: { number: v.number, changed: r.changed_ids.length } })
      await publish(db, 'timetable_submitted', { type: 'timetable_version', id }, { number: v.number, changed: r.changed_ids.length })
      return { version: row.version, message: `Version ${v.number} submitted. 0 hard conflicts, ${r.changed_ids.length} meetings changed` }
    })
  })

  /** The registrar approves and publishes, or sends it back. Never the person who submitted. */
  app.post('/api/v1/timetables/:id/decision', { config: { access: 'timetable.approve' } }, async (req) => {
    const { id } = Id.parse(req.params)
    const seen = ifMatch(req)
    const body = z.object({ decision: z.enum(['approve', 'reject']), note: z.string().trim().max(500).optional() }).strict().parse(req.body)
    return withTx(req.ctx(), async (db) => {
      const v = await loadVersion(db, id, true)
      if (v.version !== seen) throw conflict('VERSION_CONFLICT', 'This version changed. Reload it.', { current_version: v.version })
      if (v.status !== 'submitted') throw conflict('NOT_SUBMITTED', `Version ${v.number} is ${v.status}.`)
      if (v.submitted_by === req.auth!.userId) {
        await audit(db, 'timetable.self_approval_refused', { type: 'timetable_version', id })
        throw forbidden('You submitted this version. Another person must approve it.')
      }
      if (body.decision === 'reject') {
        await db.query(`UPDATE timetable_version SET status = 'rejected', decided_by = current_actor(), decided_at = now(), decision_note = $2, version = version + 1 WHERE id = $1`, [id, body.note ?? null])
        await audit(db, 'timetable.reject', { type: 'timetable_version', id }, { after: { note: body.note } })
        return { message: `Version ${v.number} sent back${body.note ? `: ${body.note}` : ''}` }
      }
      const old = await publishedVersion(db, v.intake_id)
      const ms = await meetingsOf(db, id)
      const before = old ? await meetingsOf(db, old.id) : []
      if (old) await db.query(`UPDATE timetable_version SET status = 'superseded', version = version + 1 WHERE id = $1`, [old.id])
      await db.query(`UPDATE timetable_version SET status = 'published', decided_by = current_actor(), decided_at = now(), decision_note = $2, version = version + 1 WHERE id = $1`, [id, body.note ?? null])
      const who = await affected(db, ms, before)
      const ix = await indexFor(db, v.intake_id, [...ms, ...before])
      const changes = changed(ms, before).map((m) => {
        const g = ix.groups.get(m.group_id)!
        return { section_id: g.section_id, section: g.section, group: g.code, course: g.course_name, when: ix.time(m.day, m.first), room: m.room_id ? ix.rooms.get(m.room_id)?.name : null, teacher: m.teacher_id ? ix.teachers.get(m.teacher_id)?.name : null }
      })
      await audit(db, 'timetable.publish', { type: 'timetable_version', id }, { before: { published: old?.number ?? null }, after: { published: v.number, changed: who.changed } })
      // Publishing informs affected people only (§6.2 F9): ParentConnect and the portals read this.
      await publish(db, 'timetable_published', { type: 'timetable_version', id }, { number: v.number, previous: old?.number ?? null, sections: who.sections, teacher_ids: who.teacher_ids, changes })
      // The published timetable comes first: room bookings it now runs into become at_risk (§6.5 I).
      await markBookingsAtRisk(db)
      return { message: `Version ${v.number} published. ${who.changed} meetings changed for ${who.sections.map((s) => s.code).join(', ') || 'nobody'}` }
    })
  })

  /** A teacher's or student's own week: always the published version (AC4). */
  app.get('/api/v1/me/timetable', { config: { access: 'timetable.read' } }, async (req) =>
    withTx(req.ctx(), async (db) => {
      const teacher = (await db.query(`SELECT id FROM teacher WHERE user_id = current_actor()`)).rows[0]
      const student = (await db.query(`SELECT section_id FROM student WHERE user_id = current_actor() AND status = 'active'`)).rows[0]
      const pubs = (await db.query(`SELECT v.id, v.number, v.intake_id, i.code AS intake FROM timetable_version v JOIN intake i ON i.id = v.intake_id WHERE v.status = 'published'`)).rows
      const out = []
      for (const p of pubs) {
        const ms = await meetingsOf(db, p.id)
        const ix = await indexFor(db, p.intake_id, ms)
        const mine = ms.filter((m) => (teacher && m.teacher_id === teacher.id) || (student && ix.groups.get(m.group_id)?.section_id === student.section_id))
        out.push(
          ...mine.map((m) => {
            const g = ix.groups.get(m.group_id)!
            const s = ix.slot(m.day, m.first)
            const e = ix.slot(m.day, m.first + m.length - 1)
            return { id: m.id, day: m.day, first: m.first, length: m.length, starts: s?.starts, ends: e?.ends, course: g.course_name, course_code: g.course, section: g.section, group: g.code, room: m.room_id ? ix.rooms.get(m.room_id)?.name : null, teacher: m.teacher_id ? ix.teachers.get(m.teacher_id)?.name : null, version: p.number, intake: p.intake }
          }),
        )
      }
      return { published: pubs.map((p) => ({ number: p.number, intake: p.intake })), meetings: out.sort((a, b) => a.day - b.day || a.first - b.first) }
    }),
  )

  /** Calendar file of the published week for a section or a teacher (§6.2 H). */
  app.get('/api/v1/timetables/:id/export.ics', { config: { access: 'timetable.read' } }, async (req, reply) => {
    const { id } = Id.parse(req.params)
    const q = z.object({ section_id: z.string().uuid().optional(), teacher_id: z.string().uuid().optional() }).parse(req.query)
    const body = await withTx(req.ctx(), async (db) => {
      const v = await loadVersion(db, id)
      if (v.status !== 'published' && !req.auth!.roles.some((r) => r === 'timetable_coordinator' || r === 'registrar')) throw notFound('No such timetable version.')
      const ms = await meetingsOf(db, v.id)
      const ix = await indexFor(db, v.intake_id, ms)
      const starts = (await db.query(`SELECT starts_on FROM intake WHERE id = $1`, [v.intake_id])).rows[0].starts_on as string
      const monday = new Date(`${starts}T00:00:00Z`)
      monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7))
      const pick = ms.filter((m) => (!q.section_id || ix.groups.get(m.group_id)?.section_id === q.section_id) && (!q.teacher_id || m.teacher_id === q.teacher_id))
      const stamp = (d: Date, hhmm: string) => `${d.toISOString().slice(0, 10).replace(/-/g, '')}T${hhmm.replace(':', '')}00`
      const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Campus Intelligence//Timetable//EN', 'CALSCALE:GREGORIAN']
      for (const m of pick) {
        const g = ix.groups.get(m.group_id)!
        const d = new Date(monday)
        d.setUTCDate(d.getUTCDate() + m.day - 1)
        lines.push(
          'BEGIN:VEVENT',
          `UID:${m.id}@campus-intelligence`,
          `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`,
          `DTSTART;TZID=Asia/Kolkata:${stamp(d, ix.slot(m.day, m.first)!.starts)}`,
          `DTEND;TZID=Asia/Kolkata:${stamp(d, ix.slot(m.day, m.first + m.length - 1)!.ends)}`,
          'RRULE:FREQ=WEEKLY;COUNT=16',
          `SUMMARY:${g.course_name} (${g.section} ${g.code})`,
          `LOCATION:${m.room_id ? ix.rooms.get(m.room_id)?.name : ''}`,
          `DESCRIPTION:Teacher: ${m.teacher_id ? ix.teachers.get(m.teacher_id)?.name : 'to be assigned'}. Timetable version ${v.number}.`,
          'END:VEVENT',
        )
      }
      lines.push('END:VCALENDAR')
      return lines.join('\r\n')
    })
    return reply.header('content-type', 'text/calendar; charset=utf-8').header('content-disposition', 'attachment; filename="timetable.ics"').send(body)
  })

  /** One printable page per section (§6.2 H: PDF per section). */
  app.get('/api/v1/timetables/:id/sections/:section/pdf', { config: { access: 'timetable.read' } }, async (req, reply) => {
    const p = z.object({ id: z.string().uuid(), section: z.string().uuid() }).parse(req.params)
    const pdf = await withTx(req.ctx(), async (db) => {
      const v = await loadVersion(db, p.id)
      const ms = await meetingsOf(db, v.id)
      const ix = await indexFor(db, v.intake_id, ms)
      const mine = ms.filter((m) => ix.groups.get(m.group_id)?.section_id === p.section).sort((a, b) => a.day - b.day || a.first - b.first)
      const sec = ix.s.groups.find((g) => g.section_id === p.section)?.section ?? 'Section'
      return samplePdf(`${sec} - timetable version ${v.number}`, mine.map((m) => {
        const g = ix.groups.get(m.group_id)!
        return `${DAY[m.day].slice(0, 3)} ${ix.slot(m.day, m.first)?.starts}-${ix.slot(m.day, m.first + m.length - 1)?.ends}  ${g.course_name}${g.whole ? '' : ` (${g.code})`}  ${m.room_id ? ix.rooms.get(m.room_id)?.name : ''}  ${m.teacher_id ? ix.teachers.get(m.teacher_id)?.name : ''}`
      }))
    })
    return reply.header('content-type', 'application/pdf').send(pdf)
  })
}

async function proposeRepair(db: Db, v: VersionRow, conflictIds?: string[]) {
  const ms = await meetingsOf(db, v.id)
  const ix = await indexFor(db, v.intake_id, ms)
  const all = check(ix, ms)
  const selected = conflictIds?.length ? all.filter((c) => conflictIds.includes(c.id)) : all
  if (!selected.length) throw unprocessable('NOTHING_TO_REPAIR', 'Choose at least one conflict to repair.', [{ name: 'conflict_ids', problem: 'empty' }])
  const pub = await publishedVersion(db, v.intake_id)
  const pubMs = pub && pub.id !== v.id ? await meetingsOf(db, pub.id) : null
  // Deterministic ids for new rows, so the proposal shown is the one applied.
  let n = 0
  const seed = v.id.replace(/-/g, '').slice(0, 20)
  const detId = () => `${seed.slice(0, 8)}-${seed.slice(8, 12)}-4${seed.slice(13, 16)}-8${seed.slice(17, 20)}-${String(++n).padStart(12, '0')}`
  const result = repair(ix, ms, selected, { newId: detId, published: pubMs })
  return {
    result,
    public: {
      ok: result.ok,
      message: result.message,
      selected: selected.map((c) => c.id),
      changes: result.changes,
      new_groups: result.new_groups.map((g) => ({ code: g.code, students: g.students })),
      hard_before: result.hard_before,
      hard_after: result.hard_after,
      changed_meetings: result.changed_meetings,
      total_meetings: result.total_meetings,
    },
  }
}
