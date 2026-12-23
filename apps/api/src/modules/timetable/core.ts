import { randomUUID } from 'node:crypto'
import type { Db } from '../../db/pool.js'
import { audit } from '../../lib/audit.js'
import { conflict, notFound } from '../../lib/errors.js'
import { publish } from '../../lib/outbox.js'
import { loadTeachers } from '../workload/core.js'
import { changed, check, Index, penalty, unplaced, type Group, type Meeting, type Snapshot } from './solver.js'

export type VersionRow = {
  id: string
  intake_id: string
  number: number
  based_on_id: string | null
  status: 'draft' | 'submitted' | 'published' | 'superseded' | 'rejected'
  label: string | null
  hard_conflicts: number | null
  unplaced_h: number | null
  penalty: number | null
  checked: Record<string, unknown>
  version: number
  submitted_by: string | null
}

export const newId = () => randomUUID()

/** Everything the engine needs for an intake, read once (§6.2 K: the service prepares a snapshot). */
export async function snapshot(db: Db, intakeId: string, extraGroupIds: string[] = []): Promise<Snapshot> {
  const slotRows = (await db.query(`SELECT day, to_char(starts_at, 'HH24:MI') AS starts, to_char(ends_at, 'HH24:MI') AS ends FROM time_slot ORDER BY day, starts_at`)).rows
  const slots = slotRows.map((s, i, all) => ({ ...s, period: all.slice(0, i).filter((x) => x.day === s.day).length + 1 }))
  const rooms = (
    await db.query(`SELECT id, code, name, type, capacity, equipment, status = 'active' AS active FROM room WHERE type IN ('classroom', 'laboratory', 'hall', 'auditorium') ORDER BY code`)
  ).rows
  const unavailable = (await db.query(`SELECT teacher_id, day, to_char(from_time, 'HH24:MI') AS "from", to_char(to_time, 'HH24:MI') AS "to" FROM teacher_unavailability`)).rows
  const teachers = (await loadTeachers(db)).map((t) => ({
    id: t.id,
    name: t.full_name,
    active: t.status === 'active',
    limit_h: t.weekly_limit_h + t.exception_h,
    other_h: t.other_duties_h,
    qualified: t.qualified_course_ids,
    unavailable: unavailable.filter((u) => u.teacher_id === t.id).map(({ day, from, to }) => ({ day, from, to })),
  }))
  // A whole section counts everyone enrolled; a lab group keeps its own size.
  const groups: Group[] = (
    await db.query(
      `SELECT g.id, g.section_id, s.code AS section, g.course_id, c.code AS course, c.name AS course_name, g.code, g.whole_section AS whole, g.status = 'active' AS active,
              c.hours_per_week AS hours, c.block_hours AS block, c.room_type, c.equipment,
              CASE WHEN g.whole_section THEN greatest(g.students, (SELECT count(*) FROM student st WHERE st.section_id = s.id AND st.status = 'active')::int)
                   ELSE g.students END AS students,
              (SELECT x.teacher_id FROM teaching_assignment x WHERE x.teaching_group_id = g.id AND x.status = 'active') AS teacher_id
         FROM teaching_group g JOIN section s ON s.id = g.section_id JOIN course c ON c.id = g.course_id
        WHERE s.intake_id = $1 AND (g.status = 'active' OR g.id = ANY($2))
        ORDER BY s.code, c.code, g.code`,
      [intakeId, extraGroupIds],
    )
  ).rows
  return { slots, rooms, teachers, groups }
}

export async function loadVersion(db: Db, id: string, lock = false): Promise<VersionRow> {
  const v = (await db.query(`SELECT * FROM timetable_version WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id])).rows[0]
  if (!v) throw notFound('No such timetable version.')
  return v
}

export async function meetingsOf(db: Db, versionId: string): Promise<(Meeting & { rev: number; frozen: boolean })[]> {
  return (
    await db.query(
      `SELECT id, teaching_group_id AS group_id, teacher_id, room_id, day, first_period AS first, length, locked, rev, frozen FROM meeting WHERE version_id = $1 ORDER BY day, first_period`,
      [versionId],
    )
  ).rows
}

export async function publishedVersion(db: Db, intakeId: string) {
  return ((await db.query(`SELECT * FROM timetable_version WHERE intake_id = $1 AND status = 'published'`, [intakeId])).rows[0] ?? null) as VersionRow | null
}

/** The engine's index over a version: the snapshot plus retired groups its meetings still use. */
export async function indexFor(db: Db, intakeId: string, ms: Meeting[]) {
  return new Index(await snapshot(db, intakeId, [...new Set(ms.map((m) => m.group_id))]))
}

/** Runs the separate checker and stores its result on the version. */
export async function recheck(db: Db, v: VersionRow, ix?: Index) {
  const ms = await meetingsOf(db, v.id)
  ix ??= await indexFor(db, v.intake_id, ms)
  const pub = await publishedVersion(db, v.intake_id)
  const pubMs = pub && pub.id !== v.id ? await meetingsOf(db, pub.id) : null
  const hard = check(ix, ms)
  const left = unplaced(ix, ms)
  const pen = penalty(ix, ms, pubMs)
  const result = { hard, unplaced: left, penalty: pen, changed_ids: changed(ms, pubMs).map((m) => m.id), meetings: ms.length, checked_at: new Date().toISOString() }
  await db.query(`UPDATE timetable_version SET hard_conflicts = $2, unplaced_h = $3, penalty = $4, checked = $5 WHERE id = $1`, [
    v.id,
    hard.length,
    left.reduce((s, u) => s + u.missing_h, 0),
    pen.total,
    JSON.stringify(result),
  ])
  return { ...result, ix, ms }
}

/** A draft is edited only while it is a draft, and only from the version the client saw (§6.2 I). */
export async function editable(db: Db, id: string, seen: number) {
  const v = await loadVersion(db, id, true)
  if (v.status !== 'draft') throw conflict('NOT_A_DRAFT', `Version ${v.number} is ${v.status}. Make a new draft to change it.`)
  if (v.version !== seen) {
    const changedCells = (await db.query(`SELECT id, day, first_period AS first, length FROM meeting WHERE version_id = $1 AND rev > $2`, [id, seen])).rows
    throw conflict('VERSION_CONFLICT', `Someone else changed version ${v.number}. The cells they changed are marked; reload to see them.`, { current_version: v.version, changed: changedCells })
  }
  return v
}

/** Bumps the version's edit number; meetings changed in this edit carry it as their rev. */
export async function bump(db: Db, v: VersionRow) {
  return (await db.query(`UPDATE timetable_version SET version = version + 1 WHERE id = $1 RETURNING version`, [v.id])).rows[0].version as number
}

/** Saves a whole set of meetings into a draft: deletes, updates and inserts only what changed. */
export async function saveMeetings(db: Db, v: VersionRow, ms: Meeting[], rev: number) {
  const before = await meetingsOf(db, v.id)
  const keep = new Set(ms.map((m) => m.id))
  const gone = before.filter((m) => !keep.has(m.id)).map((m) => m.id)
  if (gone.length) await db.query(`DELETE FROM meeting WHERE id = ANY($1)`, [gone])
  for (const m of ms) {
    const b = before.find((x) => x.id === m.id)
    if (b && b.day === m.day && b.first === m.first && b.length === m.length && b.room_id === m.room_id && b.teacher_id === m.teacher_id && b.group_id === m.group_id && !!b.locked === !!m.locked) continue
    if (b) {
      await db.query(`UPDATE meeting SET teaching_group_id = $2, teacher_id = $3, room_id = $4, day = $5, first_period = $6, length = $7, locked = $8, rev = $9 WHERE id = $1`, [
        m.id, m.group_id, m.teacher_id, m.room_id, m.day, m.first, m.length, !!m.locked, rev,
      ])
    } else {
      await db.query(
        `INSERT INTO meeting (id, version_id, teaching_group_id, section_id, course_id, teacher_id, room_id, day, first_period, length, locked, rev)
         SELECT $1, $2, g.id, g.section_id, g.course_id, $4, $5, $6, $7, $8, $9, $10 FROM teaching_group g WHERE g.id = $3`,
        [m.id, v.id, m.group_id, m.teacher_id, m.room_id, m.day, m.first, m.length, !!m.locked, rev],
      )
    }
  }
}

/**
 * A new draft for an intake, copied from the published version (or the
 * latest one). Teachers come from the current Faculty allocation, so a
 * change there shows up as a conflict here and is never applied silently.
 */
export async function newDraft(db: Db, intakeId: string, label?: string) {
  const open = (await db.query(`SELECT id, number FROM timetable_version WHERE intake_id = $1 AND status = 'draft'`, [intakeId])).rows[0]
  if (open) throw conflict('DRAFT_EXISTS', `Version ${open.number} is already a draft for this intake.`, { id: open.id })
  const base =
    (await publishedVersion(db, intakeId)) ??
    ((await db.query(`SELECT * FROM timetable_version WHERE intake_id = $1 ORDER BY number DESC LIMIT 1`, [intakeId])).rows[0] as VersionRow | undefined) ??
    null
  const number = ((await db.query(`SELECT coalesce(max(number), 0) + 1 AS n FROM timetable_version WHERE intake_id = $1`, [intakeId])).rows[0].n as number)
  const v = (
    await db.query(`INSERT INTO timetable_version (intake_id, number, based_on_id, label) VALUES ($1, $2, $3, $4) RETURNING *`, [intakeId, number, base?.id ?? null, label ?? null])
  ).rows[0] as VersionRow
  if (base) {
    await db.query(
      `INSERT INTO meeting (version_id, teaching_group_id, section_id, course_id, teacher_id, room_id, day, first_period, length, locked)
       SELECT $1, m.teaching_group_id, m.section_id, m.course_id,
              coalesce((SELECT x.teacher_id FROM teaching_assignment x WHERE x.teaching_group_id = m.teaching_group_id AND x.status = 'active'), m.teacher_id),
              m.room_id, m.day, m.first_period, m.length, m.locked
         FROM meeting m WHERE m.version_id = $2`,
      [v.id, base.id],
    )
  }
  await audit(db, 'timetable.draft', { type: 'timetable_version', id: v.id }, { after: { number, based_on: base?.number ?? null } })
  const checked = await recheck(db, v)
  return { v, base, checked }
}

/** Who a change between two versions touches: sections and teachers, never the whole campus (§6.2 F9). */
export async function affected(db: Db, ms: Meeting[], before: Meeting[]) {
  const diff = changed(ms, before)
  const gone = changed(before, ms)
  const all = [...diff, ...gone]
  const groups = [...new Set(all.map((m) => m.group_id))]
  const sections = groups.length ? (await db.query(`SELECT DISTINCT s.id, s.code FROM teaching_group g JOIN section s ON s.id = g.section_id WHERE g.id = ANY($1)`, [groups])).rows : []
  const teachers = [...new Set(all.map((m) => m.teacher_id).filter(Boolean))]
  return { changed: diff.length, removed: gone.length, sections, teacher_ids: teachers, meeting_ids: diff.map((m) => m.id) }
}

/**
 * A section grew (§6.2 K: student_enrolled triggers a capacity check for that
 * section only). Whole-section groups take the new size; if the live
 * timetable now has a room too small, the conflict is stored on it and a new
 * draft is made. The live timetable never changes silently.
 */
export async function sectionGrew(db: Db, sectionId: string) {
  await db.query(
    `UPDATE teaching_group g SET students = greatest(g.students, (SELECT count(*) FROM student st WHERE st.section_id = g.section_id AND st.status = 'active')::int)
      WHERE g.section_id = $1 AND g.whole_section AND g.status = 'active'`,
    [sectionId],
  )
  const intake = (await db.query(`SELECT intake_id FROM section WHERE id = $1`, [sectionId])).rows[0]?.intake_id
  if (!intake) return null
  const versions = (await db.query(`SELECT * FROM timetable_version WHERE intake_id = $1 AND status IN ('published', 'draft', 'submitted') ORDER BY number`, [intake])).rows as VersionRow[]
  const found: { version: number; conflicts: number }[] = []
  for (const v of versions) {
    const ms = await meetingsOf(db, v.id)
    const ix = await indexFor(db, intake, ms)
    const mine = ms.filter((m) => ix.groups.get(m.group_id)?.section_id === sectionId)
    const cap = check(ix, mine).filter((c) => c.code === 'ROOM_CAPACITY')
    const before = ((v.checked as { hard?: { id: string }[] }).hard ?? []).map((c) => c.id)
    const fresh = cap.filter((c) => !before.includes(c.id))
    await recheck(db, v, ix)
    if (fresh.length) found.push({ version: v.number, conflicts: fresh.length })
    if (fresh.length && v.status === 'published') {
      await publish(db, 'timetable_conflict', { type: 'timetable_version', id: v.id }, { number: v.number, section_id: sectionId, conflicts: fresh.map((c) => c.message) })
      const draft = (await db.query(`SELECT 1 FROM timetable_version WHERE intake_id = $1 AND status = 'draft'`, [intake])).rowCount
      if (!draft) await newDraft(db, intake, 'Section grew after publishing')
    }
  }
  return found
}
