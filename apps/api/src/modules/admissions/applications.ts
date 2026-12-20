import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Db } from '../../db/pool.js'
import { withTx } from '../../db/tx.js'
import { audit } from '../../lib/audit.js'
import { ApiError, conflict, unprocessable } from '../../lib/errors.js'
import { idempotent } from '../../lib/idempotency.js'
import { publish } from '../../lib/outbox.js'
import { parseList, page } from '../../lib/pagination.js'
import { ifMatch } from '../../lib/versioning.js'
import {
  APP_COLUMNS,
  CLOSED,
  STATUSES,
  checkVersion,
  checklist,
  currentDocs,
  docView,
  loadApp,
  nextAction,
  requiredDocs,
  setStatus,
  todayIST,
  type AppRow,
} from './common.js'
import { ageOn } from './eligibility.js'

export const mobile = z
  .string()
  .transform((s) => s.replace(/[\s-]/g, ''))
  .transform((s) => (/^[6-9]\d{9}$/.test(s) ? `+91${s}` : s.replace(/^91(?=[6-9]\d{9}$)/, '+91')))
  .refine((s) => /^\+91[6-9]\d{9}$/.test(s), 'use a 10-digit Indian mobile number')
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD')

export const Address = z.object({
  line1: z.string().trim().min(3).max(200),
  city: z.string().trim().min(2).max(80),
  state: z.string().trim().min(2).max(80),
  // Six digits, first digit not 0 (§6.1 E).
  pin_code: z.string().regex(/^[1-9]\d{5}$/, 'use a 6-digit PIN code that does not start with 0'),
})
export const Guardian = z.object({
  full_name: z.string().trim().min(2).max(120),
  relation: z.enum(['father', 'mother', 'guardian', 'other']),
  mobile,
})

export const ApplicationInput = z.object({
  programme_id: z.string().uuid(),
  intake: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'use YYYY-MM, e.g. 2027-01'),
  full_name: z.string().trim().min(2).max(120),
  date_of_birth: date,
  mobile,
  address: Address,
  class_12_percent: z.number().min(0).max(100).multipleOf(0.01).optional(),
  identity_last4: z.string().regex(/^\d{4}$/, 'the last four digits only').optional(),
  guardian: Guardian.optional(),
})
export type ApplicationInput = z.infer<typeof ApplicationInput>

/**
 * Creates a draft application (PRD §12.3), for staff, the public form and a
 * converted enquiry. Checks: intake open, age, guardian under 18, and the
 * same person applying twice.
 */
export async function createApplication(db: Db, input: ApplicationInput, channel: 'staff' | 'public', enquiryId: string | null = null) {
  const today = todayIST()
  const intake = (
    await db.query(
      `SELECT id, status, to_char(applications_open_on, 'YYYY-MM-DD') AS opens, to_char(applications_close_on, 'YYYY-MM-DD') AS closes
         FROM intake WHERE programme_id = $1 AND code = $2`,
      [input.programme_id, input.intake],
    )
  ).rows[0]
  if (!intake) throw unprocessable('INVALID', 'Choose a programme and intake.', [{ name: 'intake', problem: 'no such intake for this programme' }])
  if (intake.status !== 'open' || today < intake.opens || today > intake.closes) {
    throw unprocessable('INTAKE_CLOSED', `Applications for ${input.intake} are not open (${intake.opens} to ${intake.closes}).`)
  }
  if (input.date_of_birth >= today) throw unprocessable('INVALID', 'Check the date of birth.', [{ name: 'date_of_birth', problem: 'must be in the past' }])
  const age = ageOn(input.date_of_birth, today)
  if (age < 18 && !input.guardian) {
    throw unprocessable('GUARDIAN_REQUIRED', 'Applicants under 18 need a parent or guardian.', [{ name: 'guardian', problem: 'required under 18' }])
  }

  const same = (await db.query(`SELECT application_no, status FROM application WHERE programme_id = $1 AND intake_id = $2 AND mobile = $3 AND date_of_birth = $4`, [input.programme_id, intake.id, input.mobile, input.date_of_birth])).rows[0]
  if (same) throw conflict('POSSIBLE_DUPLICATE', `This person already applied: ${same.application_no}.`, { application_no: same.application_no, status: same.status })
  // Same name and birth date with another number: a warning, never a refusal (§6.1 I).
  const similar = (await db.query(`SELECT application_no, full_name, mobile FROM application WHERE lower(full_name) = lower($1) AND date_of_birth = $2 LIMIT 5`, [input.full_name, input.date_of_birth])).rows

  const n = (await db.query(`SELECT next_number($1) AS n`, [`application:${today.slice(0, 4)}`])).rows[0].n
  const no = `APP-${today.slice(0, 4)}-${String(n).padStart(4, '0')}`
  const { rows } = await db.query(
    `INSERT INTO application (application_no, enquiry_id, programme_id, intake_id, full_name, date_of_birth, mobile, address, class_12_percent, identity_last4, guardian, channel)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
    [no, enquiryId, input.programme_id, intake.id, input.full_name, input.date_of_birth, input.mobile, JSON.stringify(input.address), input.class_12_percent ?? null, input.identity_last4 ?? null, input.guardian ? JSON.stringify(input.guardian) : null, channel],
  )
  const id = rows[0].id
  await audit(db, 'application.create', { type: 'application', id }, { after: { application_no: no, channel, programme_id: input.programme_id, intake: input.intake } })
  await publish(db, 'application_created', { type: 'application', id }, { application_no: no, channel })
  const required = await requiredDocs(db, input.programme_id)
  return { id, application_no: no, status: 'draft' as const, missing_documents: required, possible_duplicates: similar }
}

/** The full page: application, checklist, documents, offer and what to do next. */
export async function applicationView(db: Db, app: AppRow) {
  const docs = await currentDocs(db, app.id)
  const list = checklist(await requiredDocs(db, app.programme_id), docs)
  const hold = (await db.query(`SELECT h.id, h.expires_at, h.status, s.code AS section FROM seat_hold h JOIN section s ON s.id = h.section_id WHERE h.application_id = $1 ORDER BY h.created_at DESC LIMIT 1`, [app.id])).rows[0] ?? null
  const plan = (await db.query(`SELECT id, total_paise, scholarship_paise, payable_paise, refundable_paise, scholarship_code FROM fee_plan WHERE application_id = $1 AND status = 'active'`, [app.id])).rows[0] ?? null
  const instalments = plan ? (await db.query(`SELECT seq, to_char(due_on, 'YYYY-MM-DD') AS due, amount_paise, paid_paise FROM fee_plan_instalment WHERE fee_plan_id = $1 ORDER BY seq`, [plan.id])).rows : []
  const student = (await db.query(`SELECT student_no FROM student WHERE application_id = $1`, [app.id])).rows[0] ?? null
  const names = (await db.query(`SELECT p.code AS programme, i.code AS intake FROM programme p, intake i WHERE p.id = $1 AND i.id = $2`, [app.programme_id, app.intake_id])).rows[0]
  return {
    ...app,
    ...names,
    waiting_days: waitingDays(app.status_changed_at),
    checklist: list,
    documents: docs.map(docView),
    seat_hold: hold,
    fee_plan: plan ? { ...plan, instalments } : null,
    student_no: student?.student_no ?? null,
    next_action: nextAction(app, list, { reply_by: hold?.status === 'active' ? hold.expires_at : null, student_no: student?.student_no }),
  }
}

const waitingDays = (since: Date | string) => Math.floor((Date.now() - new Date(since).getTime()) / 86_400_000)

export async function applicationRoutes(app: FastifyInstance) {
  app.post('/api/v1/applications', { config: { access: 'application.write' } }, async (req, reply) => {
    const body = ApplicationInput.strict().parse(req.body)
    return idempotent(req, reply, async (db) => ({ status: 201, body: await createApplication(db, body, 'staff') }))
  })

  /** The board (PRD §12.3): ?status=in_review&owner=me&waiting_days_gt=3&q=riya */
  app.get('/api/v1/applications', { config: { access: 'application.read' } }, async (req) => {
    const { page_size, filters, after } = parseList(req.query, {
      status: z.enum(STATUSES).optional(),
      programme_id: z.string().uuid().optional(),
      intake_id: z.string().uuid().optional(),
      owner: z.union([z.literal('me'), z.literal('none'), z.string().uuid()]).optional(),
      waiting_days_gt: z.coerce.number().int().min(0).max(365).optional(),
      open: z.enum(['true', 'false']).optional(),
      q: z.string().trim().min(1).max(100).optional(),
    })
    const rows = await withTx(req.ctx(), async (db) => {
      const where = ['true']
      const args: unknown[] = []
      const f = filters
      if (f.status) where.push(`a.status = $${args.push(f.status)}`)
      if (f.programme_id) where.push(`a.programme_id = $${args.push(f.programme_id)}`)
      if (f.intake_id) where.push(`a.intake_id = $${args.push(f.intake_id)}`)
      if (f.owner === 'me') where.push(`a.owner_id = current_actor()`)
      else if (f.owner === 'none') where.push(`a.owner_id IS NULL`)
      else if (f.owner) where.push(`a.owner_id = $${args.push(f.owner)}`)
      if (f.waiting_days_gt !== undefined) where.push(`a.status_changed_at < now() - make_interval(days => $${args.push(f.waiting_days_gt)})`)
      if (f.open === 'true') where.push(`a.status <> ALL($${args.push(CLOSED)})`)
      if (f.q) where.push(`(a.full_name ILIKE $${args.push(`%${f.q}%`)} OR a.application_no ILIKE $${args.length} OR a.mobile LIKE $${args.length})`)
      if (after) where.push(`(a.status_changed_at::text, a.id) > ($${args.push(after.k)}, $${args.push(after.id)}::uuid)`)
      args.push(page_size + 1)
      return (
        await db.query(
          `SELECT ${APP_COLUMNS}, a.status_changed_at::text AS sort_key, p.code AS programme, i.code AS intake, u.full_name AS owner_name,
                  p.required_documents, coalesce(d.docs, '[]') AS docs, h.expires_at AS reply_by, st.student_no
             FROM application a
             JOIN programme p ON p.id = a.programme_id
             JOIN intake i ON i.id = a.intake_id
             LEFT JOIN app_user u ON u.id = a.owner_id
             LEFT JOIN LATERAL (SELECT json_agg(json_build_object('id', x.id, 'kind', x.kind, 'status', x.status, 'return_reason', x.return_reason)) AS docs
                                  FROM application_document x WHERE x.application_id = a.id AND x.status <> 'replaced') d ON true
             LEFT JOIN seat_hold h ON h.application_id = a.id AND h.status = 'active'
             LEFT JOIN student st ON st.application_id = a.id
            WHERE ${where.join(' AND ')}
            ORDER BY a.status_changed_at, a.id LIMIT $${args.length}`,
          args,
        )
      ).rows
    })
    const out = page(rows, page_size, (r) => ({ k: r.sort_key, id: r.id }))
    return {
      ...out,
      items: out.items.map((r) => {
        const list = checklist(r.required_documents, r.docs)
        return {
          id: r.id,
          application_no: r.application_no,
          full_name: r.full_name,
          programme: r.programme,
          intake: r.intake,
          status: r.status,
          owner_id: r.owner_id,
          owner_name: r.owner_name,
          waiting_days: waitingDays(r.status_changed_at),
          documents: { required: list.length, verified: list.filter((c) => c.status === 'verified').length, returned: list.filter((c) => c.status === 'returned').length },
          next_action: nextAction(r, list, { reply_by: r.reply_by, student_no: r.student_no }),
          version: r.version,
        }
      }),
    }
  })

  /** Status counts for the board columns and the CSV export (PRD §6.1 H). */
  app.get('/api/v1/applications/summary', { config: { access: 'application.read' } }, async (req) => {
    const q = z.object({ intake_id: z.string().uuid().optional() }).strict().parse(req.query)
    return withTx(req.ctx(), async (db) => {
      const counts = (await db.query(`SELECT status, count(*)::int AS n FROM application WHERE ($1::uuid IS NULL OR intake_id = $1) GROUP BY status`, [q.intake_id ?? null])).rows
      return { counts: Object.fromEntries(STATUSES.map((s) => [s, counts.find((c) => c.status === s)?.n ?? 0])) }
    })
  })

  app.get('/api/v1/applications/export.csv', { config: { access: 'application.read' } }, async (req, reply) => {
    const rows = await withTx(req.ctx(), async (db) =>
      (await db.query(
        `SELECT a.application_no, a.full_name, p.code AS programme, i.code AS intake, a.status, a.class_12_percent, to_char(a.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS applied_on, st.student_no
           FROM application a JOIN programme p ON p.id = a.programme_id JOIN intake i ON i.id = a.intake_id LEFT JOIN student st ON st.application_id = a.id
          ORDER BY a.application_no`,
      )).rows,
    )
    const { toCsv } = await import('../../lib/csv.js')
    const cols = ['application_no', 'full_name', 'programme', 'intake', 'status', 'class_12_percent', 'applied_on', 'student_no']
    // A leading = + - @ would run as a formula in a spreadsheet: neutralise it.
    const safe = (v: unknown) => (v === null || v === undefined ? '' : /^[=+\-@]/.test(String(v)) ? `'${v}` : String(v))
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', 'attachment; filename="admissions.csv"')
      .send(toCsv(cols, rows.map((r) => Object.fromEntries(cols.map((c) => [c, safe(r[c])])))))
  })

  app.get('/api/v1/applications/:no', { config: { access: 'application.read' } }, async (req) => {
    const { no } = z.object({ no: z.string().max(30) }).parse(req.params)
    return withTx(req.ctx(), async (db) => applicationView(db, await loadApp(db, no)))
  })

  /** Owner, next contact, corrections. Not the status: that has its own actions. */
  app.patch('/api/v1/applications/:no', { config: { access: 'application.write' } }, async (req) => {
    const { no } = z.object({ no: z.string().max(30) }).parse(req.params)
    const body = z
      .object({
        owner_id: z.string().uuid().nullable().optional(),
        next_contact_on: date.nullable().optional(),
        full_name: z.string().trim().min(2).max(120).optional(),
        address: Address.optional(),
        identity_last4: z.string().regex(/^\d{4}$/).nullable().optional(),
        guardian: Guardian.nullable().optional(),
      })
      .strict()
      .refine((b) => Object.keys(b).length > 0, 'Nothing to change')
      .parse(req.body)
    const seen = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const a = await loadApp(db, no, true)
      checkVersion(a, seen)
      if (CLOSED.includes(a.status)) throw conflict('WRONG_STATUS', `This application is ${a.status}.`)
      if (body.owner_id) {
        const ok = (await db.query(`SELECT 1 FROM app_user WHERE id = $1 AND status = 'active' AND 'admissions_officer' = ANY(roles)`, [body.owner_id])).rowCount
        if (!ok) throw unprocessable('INVALID', 'Choose an admissions officer.', [{ name: 'owner_id', problem: 'not an active admissions officer' }])
      }
      const cols = Object.keys(body)
      const json = new Set(['address', 'guardian'])
      const vals = cols.map((c) => {
        const v = (body as Record<string, unknown>)[c]
        return json.has(c) && v !== null ? JSON.stringify(v) : v
      })
      await db.query(`UPDATE application SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, version = version + 1 WHERE id = $1`, [a.id, ...vals])
      const before = Object.fromEntries(cols.map((c) => [c, a[c]]))
      await audit(db, body.owner_id !== undefined && cols.length === 1 ? 'application.assign' : 'application.update', { type: 'application', id: a.id }, { before, after: body })
      return applicationView(db, await loadApp(db, no))
    })
  })

  app.post('/api/v1/applications/:no/submit', { config: { access: 'application.write' } }, async (req) => {
    const { no } = z.object({ no: z.string().max(30) }).parse(req.params)
    const seen = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const a = await loadApp(db, no, true)
      checkVersion(a, seen)
      await submit(db, a)
      return applicationView(db, await loadApp(db, no))
    })
  })

  app.post('/api/v1/applications/:no/withdraw', { config: { access: 'application.write' } }, async (req) => {
    const { no } = z.object({ no: z.string().max(30) }).parse(req.params)
    const body = z.object({ reason: z.string().trim().min(3).max(300) }).strict().parse(req.body)
    const seen = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const a = await loadApp(db, no, true)
      checkVersion(a, seen)
      await withdraw(db, a, body.reason)
      return applicationView(db, await loadApp(db, no))
    })
  })
}

export async function submit(db: Db, a: AppRow) {
  await setStatus(db, a, 'submitted', ['draft'])
  await audit(db, 'application.submit', { type: 'application', id: a.id }, { before: { status: 'draft' }, after: { status: 'submitted' } })
  await publish(db, 'application_submitted', { type: 'application', id: a.id }, { application_no: a.application_no })
}

/** Withdrawing frees a held seat at once. */
export async function withdraw(db: Db, a: AppRow, reason: string) {
  const from = a.status
  await setStatus(db, a, 'withdrawn', ['draft', 'submitted', 'in_review', 'eligible', 'not_eligible', 'offered', 'accepted'], { decision_reason: reason })
  const released = await db.query(`UPDATE seat_hold SET status = 'released', version = version + 1 WHERE application_id = $1 AND status = 'active' RETURNING section_id`, [a.id])
  await db.query(`UPDATE fee_plan SET status = 'cancelled', version = version + 1 WHERE application_id = $1 AND status = 'active'`, [a.id])
  await audit(db, 'application.withdraw', { type: 'application', id: a.id }, { before: { status: from }, after: { status: 'withdrawn', reason } })
  if (released.rowCount) await publish(db, 'seat_released', { type: 'section', id: released.rows[0].section_id }, { application_no: a.application_no, reason: 'withdrawn' })
}

export const assertOpen = (a: AppRow) => {
  if (CLOSED.includes(a.status)) throw new ApiError(409, 'WRONG_STATUS', `This application is ${a.status}.`)
}
