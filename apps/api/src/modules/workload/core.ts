import type { Db } from '../../db/pool.js'
import { audit } from '../../lib/audit.js'
import { ApiError, conflict, forbidden, notFound, unprocessable } from '../../lib/errors.js'
import { publish } from '../../lib/outbox.js'
import { todayIST } from '../admissions/common.js'
import { blocker, limit, remaining, teaching, total, type LoadTeacher, type OpenGroup } from './load.js'

export type BoardTeacher = LoadTeacher & {
  department: string
  user_id: string | null
  exceptions: { id: string; extra_hours: number; ends_on: string; reason: string }[]
  /** Exceptions that ended in the last 60 days: why someone is above the limit again (AC3). */
  ended_exceptions: { id: string; extra_hours: number; ends_on: string }[]
}

/** Every teacher with their active assignments, qualifications and live exceptions. */
export async function loadTeachers(db: Db, ids?: string[], lock = false): Promise<BoardTeacher[]> {
  const today = todayIST()
  const ts = (
    await db.query(
      `SELECT id, full_name, department, status, weekly_limit_h, other_duties_h, user_id FROM teacher
        WHERE ($1::uuid[] IS NULL OR id = ANY($1)) ORDER BY full_name ${lock ? 'FOR UPDATE' : ''}`,
      [ids ?? null],
    )
  ).rows
  if (!ts.length) return []
  const tids = ts.map((t) => t.id)
  const assignments = (
    await db.query(
      `SELECT x.teacher_id, x.teaching_group_id AS group_id, g.section_id, g.course_id, x.hours
         FROM teaching_assignment x JOIN teaching_group g ON g.id = x.teaching_group_id
        WHERE x.status = 'active' AND x.teacher_id = ANY($1)`,
      [tids],
    )
  ).rows
  const quals = (await db.query(`SELECT teacher_id, course_id FROM teacher_qualification WHERE status = 'approved' AND teacher_id = ANY($1)`, [tids])).rows
  const exc = (
    await db.query(
      `SELECT id, teacher_id, extra_hours, to_char(ends_on, 'YYYY-MM-DD') AS ends_on, reason FROM load_exception
        WHERE status = 'approved' AND teacher_id = ANY($1) AND ends_on >= $2::date - 60 ORDER BY ends_on`,
      [tids, today],
    )
  ).rows
  return ts.map((t) => {
    const live = exc.filter((e) => e.teacher_id === t.id && e.ends_on >= today)
    return {
      ...t,
      exception_h: live.reduce((s, e) => s + e.extra_hours, 0),
      exceptions: live.map(({ teacher_id: _t, ...e }) => e),
      ended_exceptions: exc.filter((e) => e.teacher_id === t.id && e.ends_on < today).map(({ id, extra_hours, ends_on }) => ({ id, extra_hours, ends_on })),
      assignments: assignments.filter((a) => a.teacher_id === t.id).map(({ teacher_id: _t, ...a }) => a),
      qualified_course_ids: quals.filter((q) => q.teacher_id === t.id).map((q) => q.course_id),
    }
  })
}

/** The department of the signed-in head (null for other roles). */
export async function myDepartment(db: Db): Promise<string | null> {
  return (await db.query(`SELECT department FROM app_user WHERE id = current_actor()`)).rows[0]?.department ?? null
}

/** Groups of an intake's sections for one department's courses, with their main teacher. */
export async function loadGroups(db: Db, intakeId: string, department: string | null) {
  return (
    await db.query(
      `SELECT g.id, g.code, g.students, g.version, g.section_id, s.code AS section, g.course_id, c.code AS course_code, c.name AS course_name,
              c.hours_per_week AS hours, c.room_type, p.department,
              x.id AS assignment_id, x.teacher_id, t.full_name AS teacher_name, x.hours AS assigned_hours, x.version AS assignment_version, x.load_exception_id
         FROM teaching_group g JOIN section s ON s.id = g.section_id JOIN course c ON c.id = g.course_id JOIN programme p ON p.id = c.programme_id
         LEFT JOIN teaching_assignment x ON x.teaching_group_id = g.id AND x.status = 'active' LEFT JOIN teacher t ON t.id = x.teacher_id
        WHERE s.intake_id = $1 AND g.status = 'active' AND ($2::text IS NULL OR p.department = $2)
        ORDER BY c.code, s.code, g.code`,
      [intakeId, department],
    )
  ).rows
}

export const asOpen = (g: { id: string; code: string; section_id: string; section: string; course_id: string; course_code: string; course_name: string; hours: number }): OpenGroup => ({
  id: g.id,
  code: g.code,
  section_id: g.section_id,
  section: g.section,
  course_id: g.course_id,
  course_code: g.course_code,
  course_name: g.course_name,
  hours: g.hours,
})

export const loadView = (t: BoardTeacher) => ({
  teaching_h: teaching(t),
  total_h: total(t),
  limit_h: limit(t),
  remaining_h: remaining(t),
  over_limit: total(t) > limit(t),
})

type Wanted = { group_id: string; teacher_id: string; note?: string; load_exception_id?: string }

/**
 * Assigns main teachers to groups in one transaction (§6.7 F3–F4, K). The
 * teachers' rows are locked, so two heads cannot both take the last hours.
 * Each assignment is checked against the load that includes the ones before
 * it in the same request: all or nothing.
 */
export async function assign(db: Db, wanted: Wanted[], department: string | null) {
  if (!wanted.length) throw unprocessable('INVALID', 'Choose at least one group.', [{ name: 'assignments', problem: 'empty' }])
  const groupIds = [...new Set(wanted.map((w) => w.group_id))]
  if (groupIds.length !== wanted.length) throw unprocessable('INVALID', 'A group appears twice.', [{ name: 'assignments', problem: 'duplicate group' }])
  const groups = (
    await db.query(
      `SELECT g.id, g.code, g.section_id, s.code AS section, g.course_id, c.code AS course_code, c.name AS course_name, c.hours_per_week AS hours, p.department, g.status
         FROM teaching_group g JOIN section s ON s.id = g.section_id JOIN course c ON c.id = g.course_id JOIN programme p ON p.id = c.programme_id
        WHERE g.id = ANY($1) FOR UPDATE OF g`,
      [groupIds],
    )
  ).rows
  const teachers = await loadTeachers(db, [...new Set(wanted.map((w) => w.teacher_id))], true)
  const out: { id: string; group_code: string; section: string; course_code: string; teacher_id: string; teacher_name: string; hours: number; total_after: number; limit: number }[] = []
  for (const w of wanted) {
    const g = groups.find((x) => x.id === w.group_id)
    if (!g || g.status !== 'active') throw notFound('No such teaching group.')
    if (department && g.department !== department) throw forbidden(`${g.course_name} belongs to ${g.department}. You allocate ${department} only.`)
    const t = teachers.find((x) => x.id === w.teacher_id)
    if (!t) throw notFound('No such teacher.')
    const taken = (await db.query(`SELECT t.full_name FROM teaching_assignment x JOIN teacher t ON t.id = x.teacher_id WHERE x.teaching_group_id = $1 AND x.status = 'active'`, [g.id])).rows[0]
    if (taken) throw conflict('GROUP_TAKEN', `${g.code} already has a teacher: ${taken.full_name}.`)
    let exceptionId: string | null = null
    if (w.load_exception_id) {
      const live = t.exceptions.find((e) => e.id === w.load_exception_id)
      if (!live) throw unprocessable('EXCEPTION_NOT_USABLE', 'That exception is not approved for this teacher, or has ended.', [{ name: 'load_exception_id', problem: 'not usable' }])
      exceptionId = live.id
    }
    const b = blocker(t, g)
    if (b?.code === 'LOAD_LIMIT') {
      throw new ApiError(422, 'LOAD_LIMIT', b.message, [{ name: 'teacher_id', problem: 'above the weekly limit' }], { teacher: t.full_name, total_after: b.total_after, limit: b.limit, group: g.code })
    }
    if (b) throw new ApiError(422, b.code, b.message, [{ name: 'teacher_id', problem: b.code === 'NOT_QUALIFIED' ? 'not qualified' : 'not active' }], { teacher: t.full_name, course: g.course_name })
    const row = (
      await db.query(`INSERT INTO teaching_assignment (teaching_group_id, teacher_id, hours, load_exception_id, note) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [g.id, t.id, g.hours, exceptionId, w.note ?? null])
    ).rows[0]
    t.assignments.push({ group_id: g.id, section_id: g.section_id, course_id: g.course_id, hours: g.hours })
    out.push({ id: row.id, group_code: g.code, section: g.section, course_code: g.course_code, teacher_id: t.id, teacher_name: t.full_name, hours: g.hours, total_after: total(t), limit: limit(t) })
    await audit(db, 'teaching.assign', { type: 'teaching_assignment', id: row.id }, { after: { group: g.code, course: g.course_code, section: g.section, teacher: t.full_name, hours: g.hours, total_after: total(t), limit: limit(t), load_exception_id: exceptionId } })
  }
  await publish(db, 'teaching_assigned', { type: 'teaching_group', id: groupIds[0] }, { assignments: out.map((o) => ({ id: o.id, group: o.group_code, teacher_id: o.teacher_id, hours: o.hours })) })
  const last = out.at(-1)!
  return {
    assignments: out,
    message: out.length === 1 ? `${last.teacher_name} assigned to ${last.group_code}. New total ${last.total_after} hours` : `${out.length} groups assigned. ${[...new Set(out.map((o) => o.teacher_name))].map((n) => `${n}: ${out.filter((o) => o.teacher_name === n).at(-1)!.total_after} hours`).join(', ')}`,
  }
}
