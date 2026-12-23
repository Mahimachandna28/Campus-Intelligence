import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { can } from '../../auth/permissions.js'
import type { Db } from '../../db/pool.js'
import { withTx } from '../../db/tx.js'
import { audit } from '../../lib/audit.js'
import { toCsv } from '../../lib/csv.js'
import { ApiError, conflict, forbidden, notFound, unprocessable } from '../../lib/errors.js'
import { idempotent } from '../../lib/idempotency.js'
import { publish } from '../../lib/outbox.js'
import { ifMatch } from '../../lib/versioning.js'
import { todayIST } from '../admissions/common.js'
import { asOpen, assign, loadGroups, loadTeachers, loadView, myDepartment, type BoardTeacher } from './core.js'
import { propose } from './load.js'

const Id = z.object({ id: z.string().uuid() })
const Scope = z.object({ intake_id: z.string().uuid().optional(), department: z.string().trim().min(2).max(80).optional() }).strict()

/**
 * Which department and intake the request is about. A head of department
 * sees only their own department (PRD §9.5 permission restrictions); the
 * registrar and the timetable coordinator may choose.
 */
async function scope(db: Db, req: FastifyRequest, q: z.infer<typeof Scope>) {
  const isHead = req.auth!.roles.includes('head_of_department') && !req.auth!.roles.some((r) => r === 'registrar' || r === 'timetable_coordinator')
  const own = await myDepartment(db)
  const departments: string[] = (
    await db.query(`SELECT DISTINCT p.department FROM teaching_group g JOIN course c ON c.id = g.course_id JOIN programme p ON p.id = c.programme_id WHERE g.status = 'active' ORDER BY 1`)
  ).rows.map((r) => r.department)
  let department = q.department ?? (isHead ? own : departments[0]) ?? own
  if (isHead && department !== own) throw forbidden(`You allocate ${own ?? 'your department'} only.`)
  if (!department) throw notFound('No department has teaching groups yet.')
  const intakes = (
    await db.query(
      `SELECT DISTINCT i.id, i.code, i.starts_on, p.code AS programme, p.name AS programme_name
         FROM intake i JOIN programme p ON p.id = i.programme_id JOIN section s ON s.intake_id = i.id JOIN teaching_group g ON g.section_id = s.id
        WHERE p.department = $1 AND g.status = 'active' ORDER BY i.starts_on DESC, p.code`,
      [department],
    )
  ).rows
  const intake = q.intake_id ? intakes.find((i) => i.id === q.intake_id) : intakes[0]
  if (q.intake_id && !intake) throw notFound('This intake has no teaching groups in this department.')
  return { department, departments: isHead ? [department] : departments, intakes, intake: intake ?? null, isHead }
}

/** Teachers on a department's board: its own, plus anyone qualified for or teaching its courses. */
function onBoard(all: BoardTeacher[], department: string, courseIds: Set<string>, groupIds: Set<string>) {
  return all.filter((t) => t.department === department || t.qualified_course_ids.some((c) => courseIds.has(c)) || t.assignments.some((a) => groupIds.has(a.group_id)))
}

export async function workloadRoutes(app: FastifyInstance) {
  /** The workload board (CI-S5): load per teacher, and the groups of the intake. */
  app.get('/api/v1/workload', { config: { access: 'workload.read' } }, async (req) => {
    const q = Scope.parse(req.query)
    return withTx(req.ctx(), async (db) => {
      const s = await scope(db, req, q)
      const groups = s.intake ? await loadGroups(db, s.intake.id, s.department) : []
      const deptCourses = new Set<string>(
        (await db.query(`SELECT c.id FROM course c JOIN programme p ON p.id = c.programme_id WHERE p.department = $1 AND c.status = 'active'`, [s.department])).rows.map((r) => r.id),
      )
      const deptGroups = new Set<string>((await db.query(`SELECT g.id FROM teaching_group g JOIN course c ON c.id = g.course_id JOIN programme p ON p.id = c.programme_id WHERE p.department = $1`, [s.department])).rows.map((r) => r.id))
      const teachers = onBoard(await loadTeachers(db), s.department, deptCourses, deptGroups)
      const names = new Map(
        (await db.query(`SELECT g.id, g.code, s.code AS section, c.code AS course_code, c.name AS course_name FROM teaching_group g JOIN section s ON s.id = g.section_id JOIN course c ON c.id = g.course_id`)).rows.map((r) => [r.id, r]),
      )
      const ids = (await db.query(`SELECT teaching_group_id, id, version FROM teaching_assignment WHERE status = 'active'`)).rows
      const assignmentOf = new Map(ids.map((r) => [r.teaching_group_id, r]))
      const view = teachers.map((t) => {
        const shared = t.department !== s.department
        const mine = t.assignments.filter((a) => deptGroups.has(a.group_id))
        return {
          id: t.id,
          full_name: t.full_name,
          department: t.department,
          status: t.status,
          shared,
          weekly_limit_h: t.weekly_limit_h,
          // A teacher shared with another department: the total only, not the other department's details (§6.7 I).
          other_duties_h: shared ? null : t.other_duties_h,
          other_department_h: t.assignments.filter((a) => !deptGroups.has(a.group_id)).reduce((x, a) => x + a.hours, 0) + (shared ? t.other_duties_h : 0),
          ...loadView(t),
          exceptions: shared ? [] : t.exceptions,
          ended_exceptions: shared ? [] : t.ended_exceptions,
          qualified_course_ids: t.qualified_course_ids.filter((c) => deptCourses.has(c)),
          assignments: mine.map((a) => ({ ...names.get(a.group_id), group_id: a.group_id, hours: a.hours, id: assignmentOf.get(a.group_id)?.id, version: assignmentOf.get(a.group_id)?.version })),
        }
      })
      // Fairness is read within the department: shared teachers are not in highest and lowest.
      const active = view.filter((t) => t.status === 'active' && !t.shared)
      const open = groups.filter((g) => !g.assignment_id)
      return {
        department: s.department,
        departments: s.departments,
        intake: s.intake,
        intakes: s.intakes,
        can_assign: can(req.auth!.roles, 'workload.assign') && s.isHead,
        teachers: view,
        groups: groups.map((g) => ({
          id: g.id,
          code: g.code,
          students: g.students,
          section_id: g.section_id,
          section: g.section,
          course_id: g.course_id,
          course_code: g.course_code,
          course_name: g.course_name,
          hours: g.hours,
          room_type: g.room_type,
          assignment: g.assignment_id ? { id: g.assignment_id, teacher_id: g.teacher_id, teacher_name: g.teacher_name, hours: g.assigned_hours, version: g.assignment_version, with_exception: !!g.load_exception_id } : null,
          qualified: teachers.filter((t) => t.status === 'active' && t.qualified_course_ids.includes(g.course_id)).map((t) => t.id),
        })),
        stats: {
          groups: groups.length,
          open: open.length,
          open_hours: open.reduce((x, g) => x + g.hours, 0),
          highest: active.length ? Math.max(...active.map((t) => t.total_h)) : null,
          lowest: active.length ? Math.min(...active.map((t) => t.total_h)) : null,
          above_limit: active.filter((t) => t.over_limit).length,
        },
      }
    })
  })

  /** Two proposals for the open groups (§6.7 G): by the rule, and one group each. Nothing is saved. */
  app.post('/api/v1/workload/proposals', { config: { access: 'workload.read' } }, async (req) => {
    const q = Scope.parse(req.body ?? {})
    return withTx(req.ctx(), async (db) => {
      const s = await scope(db, req, q)
      if (!s.intake) throw notFound('No teaching groups to allocate.')
      const groups = await loadGroups(db, s.intake.id, s.department)
      const open = groups.filter((g) => !g.assignment_id).map(asOpen)
      if (!open.length) return { message: 'All courses have a teacher', proposals: [] }
      const courseIds = new Set(open.map((g) => g.course_id))
      const deptGroups = new Set<string>(groups.map((g) => g.id))
      const teachers = onBoard(await loadTeachers(db), s.department, courseIds, deptGroups)
      const shown = teachers.filter((t) => t.department === s.department).map((t) => t.id)
      const byId = new Map(open.map((g) => [g.id, g]))
      const label = { rule: 'By the rule: most hours left first', share: 'One group each: different teachers, so groups can run in parallel' }
      return {
        proposals: (['rule', 'share'] as const).map((mode) => {
          const p = propose(open, teachers, mode, shown)
          const fill = (id: string) => {
            const g = byId.get(id)!
            return { group_id: id, group_code: g.code, section: g.section, course_code: g.course_code, course_name: g.course_name }
          }
          return { ...p, label: label[mode], assignments: p.assignments.map((a) => ({ ...fill(a.group_id), ...a })), unassigned: p.unassigned.map((u) => ({ ...fill(u.group_id), ...u, options: ['Invite a guest teacher', 'Train a teacher and approve the qualification', 'Move the course to another term'] })) }
        }),
      }
    })
  })

  const Assignment = z.object({ group_id: z.string().uuid(), teacher_id: z.string().uuid(), note: z.string().trim().max(300).optional(), load_exception_id: z.string().uuid().optional() }).strict()

  /** Assign one main teacher (§6.7 F3). Limit and qualification are checked by the server. */
  app.post('/api/v1/teaching-assignments', { config: { access: 'workload.assign' } }, async (req, reply) => {
    const body = Assignment.parse(req.body)
    return idempotent(req, reply, async (db) => {
      const out = await assign(db, [body], await myDepartment(db))
      return { status: 201, body: { ...out.assignments[0], message: out.message } }
    })
  })

  /** Accept a proposal: several groups at once, all or nothing. */
  app.post('/api/v1/teaching-assignments/batch', { config: { access: 'workload.assign' } }, async (req, reply) => {
    const body = z.object({ assignments: z.array(Assignment).min(1).max(100) }).strict().parse(req.body)
    return idempotent(req, reply, async (db) => ({ status: 201, body: await assign(db, body.assignments, await myDepartment(db)) }))
  })

  /** Take a teacher off a group, e.g. to give it to someone else. The record stays. */
  app.post('/api/v1/teaching-assignments/:id/end', { config: { access: 'workload.assign' } }, async (req) => {
    const { id } = Id.parse(req.params)
    const { reason } = z.object({ reason: z.string().trim().min(3).max(300) }).strict().parse(req.body)
    const seen = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const x = (
        await db.query(
          `SELECT x.*, t.full_name, g.code, p.department FROM teaching_assignment x JOIN teacher t ON t.id = x.teacher_id JOIN teaching_group g ON g.id = x.teaching_group_id
             JOIN course c ON c.id = g.course_id JOIN programme p ON p.id = c.programme_id WHERE x.id = $1 FOR UPDATE OF x`,
          [id],
        )
      ).rows[0]
      if (!x) throw notFound('No such assignment.')
      const dept = await myDepartment(db)
      if (dept && x.department !== dept) throw forbidden(`This group belongs to ${x.department}.`)
      if (x.version !== seen) throw conflict('VERSION_CHANGED', 'Someone else changed this assignment. Reload it.', { current_version: x.version })
      if (x.status !== 'active') throw conflict('ALREADY_ENDED', 'This assignment has already ended.')
      await db.query(`UPDATE teaching_assignment SET status = 'ended', ended_at = now(), ended_reason = $2, version = version + 1 WHERE id = $1`, [id, reason])
      await audit(db, 'teaching.end', { type: 'teaching_assignment', id }, { before: { status: 'active', teacher: x.full_name, group: x.code }, after: { status: 'ended', reason } })
      await publish(db, 'teaching_unassigned', { type: 'teaching_group', id: x.teaching_group_id }, { teacher_id: x.teacher_id, group: x.code })
      const [t] = await loadTeachers(db, [x.teacher_id])
      return { id, status: 'ended', message: `${x.full_name} no longer teaches ${x.code}. New total ${loadView(t).total_h} hours` }
    })
  })

  /** A teaching group, e.g. a second laboratory group when the room is too small. */
  app.post('/api/v1/teaching-groups', { config: { access: 'workload.assign' } }, async (req, reply) => {
    const body = z.object({ section_id: z.string().uuid(), course_id: z.string().uuid(), code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{1,20}$/), students: z.number().int().min(1).max(500) }).strict().parse(req.body)
    const row = await withTx(req.ctx(), async (db) => {
      const c = (await db.query(`SELECT c.code, p.department FROM course c JOIN programme p ON p.id = c.programme_id WHERE c.id = $1`, [body.course_id])).rows[0]
      if (!c) throw unprocessable('INVALID', 'No such course.', [{ name: 'course_id', problem: 'unknown' }])
      const dept = await myDepartment(db)
      if (dept && c.department !== dept) throw forbidden(`${c.code} belongs to ${c.department}.`)
      const r = (await db.query(`INSERT INTO teaching_group (section_id, course_id, code, students) VALUES ($1, $2, $3, $4) RETURNING id, code, students, version`, [body.section_id, body.course_id, body.code, body.students])).rows[0]
      await audit(db, 'teaching_group.create', { type: 'teaching_group', id: r.id }, { after: { ...body } })
      return r
    })
    return reply.code(201).send(row)
  })

  // ── Exceptions: above the limit for a while, for a reason (§6.7 F4). ──

  const EXC = `e.id, e.teacher_id, t.full_name AS teacher_name, t.department, e.extra_hours, to_char(e.ends_on, 'YYYY-MM-DD') AS ends_on, e.reason, e.status,
    e.decision_note, e.decided_at, e.version, e.created_at, e.created_by AS requested_by_id, cu.full_name AS requested_by, du.full_name AS decided_by,
    t.weekly_limit_h`
  const EXC_FROM = `load_exception e JOIN teacher t ON t.id = e.teacher_id LEFT JOIN app_user cu ON cu.id = e.created_by LEFT JOIN app_user du ON du.id = e.decided_by`

  app.post('/api/v1/load-exceptions', { config: { access: 'workload.assign' } }, async (req, reply) => {
    const body = z
      .object({ teacher_id: z.string().uuid(), extra_hours: z.number().int().min(1).max(10), reason: z.string().trim().min(5).max(500), ends_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })
      .strict()
      .parse(req.body)
    if (body.ends_on <= todayIST()) throw unprocessable('INVALID', 'The end date must be after today.', [{ name: 'ends_on', problem: 'not in the future' }])
    if (body.ends_on > new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10)) throw unprocessable('INVALID', 'An exception lasts at most one term (200 days).', [{ name: 'ends_on', problem: 'too far' }])
    return idempotent(req, reply, async (db) => {
      const t = (await db.query(`SELECT id, full_name, department FROM teacher WHERE id = $1`, [body.teacher_id])).rows[0]
      if (!t) throw unprocessable('INVALID', 'No such teacher.', [{ name: 'teacher_id', problem: 'unknown' }])
      const id = (await db.query(`INSERT INTO load_exception (teacher_id, extra_hours, reason, ends_on) VALUES ($1, $2, $3, $4) RETURNING id`, [t.id, body.extra_hours, body.reason, body.ends_on])).rows[0].id
      await audit(db, 'load_exception.request', { type: 'load_exception', id }, { after: { teacher: t.full_name, extra_hours: body.extra_hours, ends_on: body.ends_on } })
      await publish(db, 'approval_requested', { type: 'load_exception', id }, { kind: 'load_exception' })
      return { status: 201, body: (await db.query(`SELECT ${EXC} FROM ${EXC_FROM} WHERE e.id = $1`, [id])).rows[0] }
    })
  })

  app.get('/api/v1/load-exceptions', { config: { access: 'workload.read' } }, async (req) => {
    const { status } = z.object({ status: z.enum(['pending', 'approved', 'rejected']).optional() }).strict().parse(req.query)
    return withTx(req.ctx(), async (db) => {
      const dept = req.auth!.roles.includes('registrar') ? null : await myDepartment(db)
      return { items: (await db.query(`SELECT ${EXC} FROM ${EXC_FROM} WHERE ($1::text IS NULL OR e.status = $1) AND ($2::text IS NULL OR t.department = $2) ORDER BY e.created_at DESC LIMIT 100`, [status ?? null, dept])).rows }
    })
  })

  app.post('/api/v1/load-exceptions/:id/decision', { config: { access: 'workload.exception.approve' } }, async (req) => {
    const { id } = Id.parse(req.params)
    const body = z.object({ decision: z.enum(['approve', 'reject']), note: z.string().trim().max(500).optional() }).strict().parse(req.body)
    const seen = ifMatch(req)
    const self = await withTx(req.ctx(), async (db) => {
      const e = (await db.query(`SELECT created_by FROM load_exception WHERE id = $1`, [id])).rows[0]
      if (!e) throw notFound('No such exception.')
      if (e.created_by !== req.auth!.userId) return false
      await audit(db, 'load_exception.self_approval_refused', { type: 'load_exception', id }, { after: { decision: body.decision } })
      return true
    })
    if (self) throw new ApiError(403, 'SAME_PERSON', 'You asked for this, so someone else must decide.')
    return withTx(req.ctx(), async (db) => {
      const e = (await db.query(`SELECT * FROM load_exception WHERE id = $1 FOR UPDATE`, [id])).rows[0]
      if (e.version !== seen) throw conflict('VERSION_CHANGED', 'Someone else changed this exception. Reload it.', { current_version: e.version })
      if (e.status !== 'pending') throw conflict('ALREADY_DECIDED', `This exception is already ${e.status}.`)
      const status = body.decision === 'approve' ? 'approved' : 'rejected'
      await db.query(`UPDATE load_exception SET status = $2, decided_by = current_actor(), decided_at = now(), decision_note = $3, version = version + 1 WHERE id = $1`, [id, status, body.note ?? null])
      await audit(db, `load_exception.${body.decision}`, { type: 'load_exception', id }, { before: { status: 'pending' }, after: { status, note: body.note ?? null } })
      if (status === 'approved') await publish(db, 'load_exception_approved', { type: 'load_exception', id }, { teacher_id: e.teacher_id, extra_hours: e.extra_hours })
      return (await db.query(`SELECT ${EXC} FROM ${EXC_FROM} WHERE e.id = $1`, [id])).rows[0]
    })
  })

  // ── Handing over and exporting (§6.7 F6, H). ──

  app.post('/api/v1/workload/allocations', { config: { access: 'workload.assign' } }, async (req, reply) => {
    const q = Scope.parse(req.body ?? {})
    const out = await withTx(req.ctx(), async (db) => {
      const s = await scope(db, req, q)
      if (!s.intake) throw notFound('No teaching groups to allocate.')
      const groups = await loadGroups(db, s.intake.id, s.department)
      const open = groups.filter((g) => !g.assignment_id)
      const teachers = await loadTeachers(db, [...new Set(groups.filter((g) => g.teacher_id).map((g) => g.teacher_id as string))])
      const above = teachers.filter((t) => loadView(t).over_limit)
      if (above.length) throw unprocessable('ABOVE_LIMIT', `${above.map((t) => t.full_name).join(', ')} ${above.length === 1 ? 'is' : 'are'} above the limit. Change the allocation or ask for an exception.`)
      await db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`allocation:${s.intake.id}:${s.department}`])
      const seq = (await db.query(`SELECT coalesce(max(seq), 0) + 1 AS n FROM workload_allocation WHERE intake_id = $1 AND department = $2`, [s.intake.id, s.department])).rows[0].n
      const assignments = groups.filter((g) => g.assignment_id).map((g) => ({ group_id: g.id, group: g.code, section: g.section, course: g.course_code, teacher_id: g.teacher_id, teacher: g.teacher_name, hours: g.assigned_hours }))
      const id = (await db.query(`INSERT INTO workload_allocation (intake_id, department, seq, assignments, open_groups) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [s.intake.id, s.department, seq, JSON.stringify(assignments), open.length])).rows[0].id
      await audit(db, 'allocation.approve', { type: 'workload_allocation', id }, { after: { intake: s.intake.code, department: s.department, seq, assignments: assignments.length, open_groups: open.length } })
      await publish(db, 'allocation_approved', { type: 'workload_allocation', id }, { intake_id: s.intake.id, department: s.department, seq, assignments: assignments.length, open_groups: open.length })
      return { id, seq, assignments: assignments.length, open_groups: open.length, message: `Allocation ${seq} sent to the timetable${open.length ? `, with ${open.length} group${open.length === 1 ? '' : 's'} still open` : ''}.` }
    })
    return reply.code(201).send(out)
  })

  app.get('/api/v1/workload/export.csv', { config: { access: 'workload.read' } }, async (req, reply) => {
    const q = Scope.parse(req.query)
    const rows = await withTx(req.ctx(), async (db) => {
      const s = await scope(db, req, q)
      return s.intake ? (await loadGroups(db, s.intake.id, s.department)).map((g) => ({ department: s.department, intake: s.intake.code, course: g.course_code, course_name: g.course_name, section: g.section, group: g.code, students: String(g.students), hours: String(g.hours), teacher: g.teacher_name ?? '' })) : []
    })
    const cols = ['department', 'intake', 'course', 'course_name', 'section', 'group', 'students', 'hours', 'teacher']
    return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="allocation.csv"').send(toCsv(cols, rows))
  })

  // ── A teacher's own page (§6.7 F5). ──

  app.get('/api/v1/me/workload', { config: { access: 'workload.self' } }, async (req) =>
    withTx(req.ctx(), async (db) => {
      const me = (await db.query(`SELECT id FROM teacher WHERE user_id = current_actor()`)).rows[0]
      if (!me) throw notFound('Your account is not linked to a teacher record. Ask the registrar.')
      const [t] = await loadTeachers(db, [me.id])
      const assignments = (
        await db.query(
          `SELECT x.id, x.hours, g.code AS group_code, g.students, s.code AS section, c.code AS course_code, c.name AS course_name, i.code AS intake
             FROM teaching_assignment x JOIN teaching_group g ON g.id = x.teaching_group_id JOIN section s ON s.id = g.section_id JOIN intake i ON i.id = s.intake_id JOIN course c ON c.id = g.course_id
            WHERE x.teacher_id = $1 AND x.status = 'active' ORDER BY c.code, s.code, g.code`,
          [me.id],
        )
      ).rows
      const reports = (await db.query(`SELECT r.id, r.message, r.status, r.answer, r.created_at, r.resolved_at, u.full_name AS resolved_by FROM workload_report r LEFT JOIN app_user u ON u.id = r.resolved_by WHERE r.teacher_id = $1 ORDER BY r.created_at DESC LIMIT 20`, [me.id])).rows
      const qualified = (await db.query(`SELECT c.code, c.name FROM teacher_qualification q JOIN course c ON c.id = q.course_id WHERE q.teacher_id = $1 AND q.status = 'approved' ORDER BY c.code`, [me.id])).rows
      return { id: t.id, full_name: t.full_name, department: t.department, weekly_limit_h: t.weekly_limit_h, other_duties_h: t.other_duties_h, ...loadView(t), exceptions: t.exceptions, assignments, qualified, reports }
    }),
  )

  app.post('/api/v1/me/workload/reports', { config: { access: 'workload.self' } }, async (req, reply) => {
    const { message } = z.object({ message: z.string().trim().min(5).max(1000) }).strict().parse(req.body)
    const r = await withTx(req.ctx(), async (db) => {
      const me = (await db.query(`SELECT id, full_name FROM teacher WHERE user_id = current_actor()`)).rows[0]
      if (!me) throw notFound('Your account is not linked to a teacher record.')
      const row = (await db.query(`INSERT INTO workload_report (teacher_id, message) VALUES ($1, $2) RETURNING id, message, status, created_at`, [me.id, message])).rows[0]
      await audit(db, 'workload.report', { type: 'workload_report', id: row.id }, { after: { teacher: me.full_name } })
      await publish(db, 'workload_error_reported', { type: 'workload_report', id: row.id }, { teacher_id: me.id })
      return row
    })
    return reply.code(201).send(r)
  })

  app.get('/api/v1/workload/reports', { config: { access: 'workload.read' } }, async (req) =>
    withTx(req.ctx(), async (db) => {
      const dept = req.auth!.roles.includes('registrar') ? null : await myDepartment(db)
      return {
        items: (
          await db.query(
            `SELECT r.id, r.message, r.status, r.answer, r.version, r.created_at, t.full_name AS teacher_name FROM workload_report r JOIN teacher t ON t.id = r.teacher_id
              WHERE ($1::text IS NULL OR t.department = $1) ORDER BY (r.status = 'open') DESC, r.created_at DESC LIMIT 50`,
            [dept],
          )
        ).rows,
      }
    }),
  )

  app.post('/api/v1/workload/reports/:id/resolve', { config: { access: 'workload.assign' } }, async (req) => {
    const { id } = Id.parse(req.params)
    const { answer } = z.object({ answer: z.string().trim().min(2).max(1000) }).strict().parse(req.body)
    const seen = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const r = (await db.query(`SELECT * FROM workload_report WHERE id = $1 FOR UPDATE`, [id])).rows[0]
      if (!r) throw notFound('No such report.')
      if (r.version !== seen) throw conflict('VERSION_CHANGED', 'Someone else changed this report. Reload it.', { current_version: r.version })
      await db.query(`UPDATE workload_report SET status = 'resolved', answer = $2, resolved_by = current_actor(), resolved_at = now(), version = version + 1 WHERE id = $1`, [id, answer])
      await audit(db, 'workload.report_resolved', { type: 'workload_report', id }, { after: { answer } })
      return { id, status: 'resolved', answer }
    })
  })
}
