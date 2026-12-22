import { createHash } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { withTx } from '../../db/tx.js'
import { audit } from '../../lib/audit.js'
import { CsvError, parseCsv } from '../../lib/csv.js'
import { ApiError, badRequest, conflict, notFound, unprocessable } from '../../lib/errors.js'
import { idempotent } from '../../lib/idempotency.js'
import { publish } from '../../lib/outbox.js'
import { parseList, page } from '../../lib/pagination.js'
import { samplePdf } from '../../lib/pdf.js'
import { ifMatch } from '../../lib/versioning.js'
import { can } from '../../auth/permissions.js'
import { todayIST } from '../admissions/common.js'
import { AUTOMATIC_FROM, CLEAR_LEAD, FORMULA, rank } from './match.js'
import { PAYMENT_COLUMNS, allocate, importStatement, loadCandidates, loadPayment, rupees, toPaise, type Part, type StatementLine } from './core.js'

const Id = z.object({ id: z.string().uuid() })
const money = z.number().positive().max(10_000_000).multipleOf(0.01)
const AMOUNT = /^\d{1,9}(\.\d{1,2})?$/

/** "28,600.00" → 2860000 paise; empty → 0; anything else → null. */
function paiseOf(s: string | undefined) {
  const t = (s ?? '').replace(/,/g, '').trim()
  if (!t) return 0
  return AMOUNT.test(t) ? toPaise(Number(t)) : null
}

/**
 * The statement file: date, narration, reference, debit, credit (PRD §6.4 E).
 * Every problem is reported with its spreadsheet row, and nothing is imported.
 */
export function readStatement(text: string) {
  let parsed
  try {
    parsed = parseCsv(text)
  } catch (e) {
    if (e instanceof CsvError) throw new ApiError(422, 'BAD_ROW', `Row ${e.line}: ${e.message}`, [], { rows: [{ line: e.line, problem: e.message }] })
    throw e
  }
  const need = ['date', 'narration', 'reference', 'debit', 'credit']
  const header = parsed.header.map((h) => (h === 'value_date' ? 'date' : h))
  const missing = need.filter((c) => !header.includes(c))
  if (missing.length) throw new ApiError(422, 'BAD_ROW', `The file needs the columns ${need.join(', ')}. Missing: ${missing.join(', ')}.`, [], { rows: [{ line: 1, problem: `missing ${missing.join(', ')}` }] })
  const today = todayIST()
  const problems: { line: number; problem: string }[] = []
  const refs = new Map<string, number>()
  const lines: StatementLine[] = []
  for (const r of parsed.rows) {
    const v: Record<string, string> = { ...r.values, date: r.values.date ?? r.values.value_date }
    const bad = (problem: string) => problems.push({ line: r.line, problem })
    const date = /^\d{4}-\d{2}-\d{2}$/.test(v.date) && !Number.isNaN(Date.parse(v.date)) ? v.date : null
    if (!date) bad('date: use YYYY-MM-DD')
    else if (date > today) bad(`date: ${date} is in the future`)
    const debit = paiseOf(v.debit)
    const credit = paiseOf(v.credit)
    if (debit === null) bad('debit: use an amount like 28600.00')
    if (credit === null) bad('credit: use an amount like 28600.00')
    if (debit !== null && credit !== null && (debit > 0) === (credit > 0)) bad('give either a debit or a credit')
    if (!v.reference) bad('reference: required')
    else if (v.reference.length > 60) bad('reference: at most 60 characters')
    else if (refs.has(v.reference)) bad(`reference ${v.reference} is also on row ${refs.get(v.reference)}`)
    else refs.set(v.reference, r.line)
    if ((v.narration ?? '').length > 200) bad('narration: at most 200 characters')
    lines.push({ line: r.line, value_date: date ?? '', narration: v.narration ?? '', reference: v.reference, debit_paise: debit ?? 0, credit_paise: credit ?? 0 })
  }
  if (problems.length) throw new ApiError(422, 'BAD_ROW', `${problems.length} row${problems.length > 1 ? 's have' : ' has'} a problem. Nothing was imported.`, [], { rows: problems.slice(0, 50) })
  if (!lines.length) throw new ApiError(422, 'BAD_ROW', 'The file has no lines.', [], { rows: [] })
  return lines
}

/** The statement upload: the account and balances come before the file. */
async function readStatementUpload(req: FastifyRequest) {
  if (!req.isMultipart()) throw badRequest('MULTIPART_REQUIRED', 'Send the statement as multipart/form-data.')
  const part = await req.file()
  if (!part) throw badRequest('FILE_REQUIRED', 'Choose a statement file.')
  const field = (n: string) => (part.fields[n] as { value?: unknown } | undefined)?.value
  const f = z
    .object({
      bank_account_id: z.string().uuid(),
      opening_balance: z.string().regex(/^-?\d{1,11}(\.\d{1,2})?$/, 'use an amount like 125000.00'),
      closing_balance: z.string().regex(/^-?\d{1,11}(\.\d{1,2})?$/, 'use an amount like 125000.00'),
    })
    .safeParse({ bank_account_id: field('bank_account_id'), opening_balance: String(field('opening_balance') ?? '').replace(/,/g, ''), closing_balance: String(field('closing_balance') ?? '').replace(/,/g, '') })
  if (!f.success) throw badRequest('BAD_REQUEST', 'Send the account and both balances before the file.', f.error.issues.map((i) => ({ name: String(i.path[0]), problem: i.message })))
  const buf = await part.toBuffer()
  if (buf.includes(0)) throw unprocessable('NOT_CSV', 'This is not a CSV text file.')
  return {
    bank_account_id: f.data.bank_account_id,
    opening_paise: toPaise(Number(f.data.opening_balance)),
    closing_paise: toPaise(Number(f.data.closing_balance)),
    file_name: part.filename.slice(0, 200) || null,
    file_sha256: createHash('sha256').update(buf).digest('hex'),
    text: buf.toString('utf8'),
  }
}

export async function paymentRoutes(app: FastifyInstance) {
  app.get('/api/v1/bank-accounts', { config: { access: 'payment.read' } }, async (req) =>
    withTx(req.ctx(), async (db) => ({
      items: (
        await db.query(
          `SELECT b.id, b.name, b.bank, b.account_last4, b.status,
                  (SELECT max(created_at) FROM bank_statement s WHERE s.bank_account_id = b.id) AS last_import_at,
                  (SELECT closing_paise FROM bank_statement s WHERE s.bank_account_id = b.id ORDER BY created_at DESC LIMIT 1) AS last_closing_paise
             FROM bank_account b ORDER BY b.name`,
        )
      ).rows,
    })),
  )

  /** Import a statement (§12.4). The same file can be sent again: known lines are skipped. */
  app.post('/api/v1/bank-statements', { config: { access: 'payment.import' } }, async (req, reply) => {
    const up = await readStatementUpload(req)
    const lines = readStatement(up.text)
    const out = await withTx(req.ctx(), (db) => importStatement(db, { ...up, lines }))
    return reply.status(201).send(out)
  })

  app.get('/api/v1/bank-statements', { config: { access: 'payment.read' } }, async (req) => {
    const { page_size, after } = parseList(req.query, {})
    const rows = await withTx(req.ctx(), async (db) => {
      const args: unknown[] = []
      const where = after ? `WHERE (s.created_at::text, s.id) < ($${args.push(after.k)}, $${args.push(after.id)}::uuid)` : ''
      args.push(page_size + 1)
      return (
        await db.query(
          `SELECT s.id, s.file_name, s.lines, s.new_lines, s.known_lines, s.debit_lines, s.matched, s.queued, s.credits_paise, s.debits_paise, s.closing_paise,
                  s.created_at, s.created_at::text AS sort_key, u.full_name AS imported_by, b.name AS bank_account
             FROM bank_statement s JOIN bank_account b ON b.id = s.bank_account_id LEFT JOIN app_user u ON u.id = s.created_by
             ${where} ORDER BY s.created_at::text DESC, s.id DESC LIMIT $${args.length}`,
          args,
        )
      ).rows
    })
    const out = page(rows, page_size, (r) => ({ k: r.sort_key, id: r.id }))
    return { ...out, items: out.items.map(({ sort_key: _s, ...r }) => r) }
  })

  /** The queue and the history (CI-S3 filters: date, amount, age, score). */
  app.get('/api/v1/payments', { config: { access: 'payment.read' } }, async (req) => {
    const { page_size, filters: f, after } = parseList(req.query, {
      status: z.enum(['queued', 'receipted', 'not_fee', 'returned']).optional(),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      min_amount: z.coerce.number().min(0).optional(),
      max_amount: z.coerce.number().min(0).optional(),
      older_than_days: z.coerce.number().int().min(0).max(3650).optional(),
      max_score: z.coerce.number().int().min(0).max(100).optional(),
      q: z.string().trim().min(1).max(100).optional(),
    })
    const rows = await withTx(req.ctx(), async (db) => {
      const where = ['true']
      const args: unknown[] = []
      if (f.status) where.push(`p.status = $${args.push(f.status)}`)
      if (f.from) where.push(`p.value_date >= $${args.push(f.from)}`)
      if (f.to) where.push(`p.value_date <= $${args.push(f.to)}`)
      if (f.min_amount !== undefined) where.push(`p.amount_paise >= $${args.push(toPaise(f.min_amount))}`)
      if (f.max_amount !== undefined) where.push(`p.amount_paise <= $${args.push(toPaise(f.max_amount))}`)
      if (f.older_than_days !== undefined) where.push(`p.value_date < (now() AT TIME ZONE 'Asia/Kolkata')::date - $${args.push(f.older_than_days)}::int`)
      if (f.max_score !== undefined) where.push(`coalesce(p.best_score, 0) <= $${args.push(f.max_score)}`)
      if (f.q) where.push(`(p.narration ILIKE $${args.push(`%${f.q}%`)} OR p.bank_reference ILIKE $${args.length})`)
      if (after) where.push(`(p.value_date::text || p.id::text) > $${args.push(after.k + after.id)}`)
      args.push(page_size + 1)
      return (
        await db.query(
          `SELECT ${PAYMENT_COLUMNS}, p.value_date::text AS sort_key, a.full_name AS best_name, a.application_no AS best_application_no,
                  (now() AT TIME ZONE 'Asia/Kolkata')::date - p.value_date AS age_days,
                  (SELECT json_agg(r.receipt_no ORDER BY r.receipt_no) FROM receipt r WHERE r.payment_id = p.id AND r.status = 'issued') AS receipts
             FROM payment p LEFT JOIN application a ON a.id = p.best_application_id
            WHERE ${where.join(' AND ')}
            ORDER BY p.value_date, p.id LIMIT $${args.length}`,
          args,
        )
      ).rows
    })
    const out = page(rows, page_size, (r) => ({ k: r.sort_key, id: r.id }))
    return { ...out, items: out.items.map(({ sort_key: _s, ...r }) => r) }
  })

  app.get('/api/v1/payments/summary', { config: { access: 'payment.read' } }, async (req) =>
    withTx(req.ctx(), async (db) => {
      const counts = (await db.query(`SELECT status, count(*)::int AS n, coalesce(sum(amount_paise), 0)::bigint AS paise FROM payment GROUP BY status`)).rows
      const last = (await db.query(`SELECT max(created_at) AS at FROM bank_statement`)).rows[0].at
      return { by_status: Object.fromEntries(counts.map((c) => [c.status, { count: c.n, paise: c.paise }])), last_import_at: last }
    }),
  )

  app.get('/api/v1/payments/:id', { config: { access: 'payment.read' } }, async (req) => {
    const { id } = Id.parse(req.params)
    return withTx(req.ctx(), async (db) => {
      const p = await loadPayment(db, id)
      const allocations = (
        await db.query(
          `SELECT x.id, x.amount_paise, x.how, x.score, x.reasons, x.formula, x.note, x.reverses_id, x.created_at, u.full_name AS approved_by,
                  a.application_no, a.full_name, i.seq
             FROM payment_allocation x JOIN application a ON a.id = x.application_id
             LEFT JOIN fee_plan_instalment i ON i.id = x.instalment_id LEFT JOIN app_user u ON u.id = x.approved_by
            WHERE x.payment_id = $1 ORDER BY x.created_at, x.id`,
          [id],
        )
      ).rows
      const receipts = (await db.query(`SELECT r.receipt_no, r.status, r.amount_paise, r.issued_at, r.cancelled_reason, a.application_no, a.full_name FROM receipt r JOIN application a ON a.id = r.application_id WHERE r.payment_id = $1 ORDER BY r.receipt_no`, [id])).rows
      const pending = (await db.query(`SELECT id, kind, reversal_kind, reason, created_at FROM finance_request WHERE payment_id = $1 AND status = 'pending'`, [id])).rows
      return { ...p, allocations, receipts, pending_requests: pending }
    })
  })

  /** Possible students with reasons (§12.4). ?q= searches every open fee plan by name or number. */
  app.get('/api/v1/payments/:id/candidates', { config: { access: 'payment.read' } }, async (req) => {
    const { id } = Id.parse(req.params)
    const { q, limit } = z.object({ q: z.string().trim().max(100).optional(), limit: z.coerce.number().int().min(1).max(50).default(5) }).strict().parse(req.query)
    const contacts = can(req.auth!.roles, 'guardian_contact.read')
    return withTx(req.ctx(), async (db) => {
      const p = await loadPayment(db, id)
      if (p.status !== 'queued') throw conflict('ALREADY_MATCHED', `This payment is already ${p.status.replace('_', ' ')}.`, { status: p.status })
      let all = await loadCandidates(db)
      if (q) {
        const needle = q.toLowerCase()
        all = all.filter((c) => [c.name, c.guardian_name, c.application_no, c.student_no].some((v) => v?.toLowerCase().includes(needle)))
      }
      const ranked = rank({ amount_paise: p.amount_paise, value_date: p.value_date, narration: p.narration }, all).slice(0, limit)
      const extra = new Map(all.map((c) => [c.application_id, c]))
      return {
        payment: { id: p.id, amount_paise: p.amount_paise, value_date: p.value_date, narration: p.narration, payer_name: p.payer_name, bank_reference: p.bank_reference },
        formula: FORMULA,
        automatic_from: AUTOMATIC_FROM,
        clear_lead: CLEAR_LEAD,
        candidates: ranked.map((c) => {
          const x = extra.get(c.application_id)!
          return {
            application_id: c.application_id,
            application_no: c.application_no,
            student_no: c.student_no,
            name: c.name,
            guardian_name: c.guardian_name,
            status: x.status,
            section: x.section,
            score: c.score,
            reasons: c.reasons,
            explain: c.explain,
            name_similarity: c.name_similarity,
            instalment_id: c.instalment_id,
            instalments: c.instalments,
            // The registered numbers, to "ask the guardian" (§3.3); only for roles that may see them.
            contact: contacts ? { mobile: x.mobile, guardian_mobile: x.guardian_mobile } : null,
          }
        }),
      }
    })
  })

  /** Match or split (§12.4). Amounts in rupees; what is left becomes the first student's credit. */
  app.post('/api/v1/payments/:id/allocations', { config: { access: 'payment.match' } }, async (req, reply) => {
    const { id } = Id.parse(req.params)
    const body = z
      .object({
        allocations: z
          .array(
            z.union([
              z.object({ instalment_id: z.string().uuid(), amount: money }).strict(),
              z.object({ application_no: z.string().max(30), amount: money, as: z.literal('credit') }).strict(),
            ]),
          )
          .min(1)
          .max(20),
        note: z.string().trim().max(500).optional(),
      })
      .strict()
      .parse(req.body)
    return idempotent(req, reply, async (db) => {
      const parts: Part[] = []
      for (const a of body.allocations) {
        if ('instalment_id' in a) parts.push({ instalment_id: a.instalment_id, application_id: '', amount_paise: toPaise(a.amount) })
        else {
          const app = (await db.query(`SELECT id FROM application WHERE application_no = $1`, [a.application_no])).rows[0]
          if (!app) throw unprocessable('INVALID', `No application ${a.application_no}.`, [{ name: 'allocations', problem: 'unknown application' }])
          parts.push({ instalment_id: null, application_id: app.id, amount_paise: toPaise(a.amount) })
        }
      }
      const p = await loadPayment(db, id)
      const scored = rank({ amount_paise: p.amount_paise, value_date: p.value_date, narration: p.narration }, await loadCandidates(db))
      const out = await allocate(db, id, parts, { how: 'person', note: body.note ?? null, scored })
      return { status: 201, body: out }
    })
  })

  /** "Not a fee": the money is something else, e.g. a vendor refund (CI-S3). */
  app.post('/api/v1/payments/:id/not-fee', { config: { access: 'payment.match' } }, async (req) => {
    const { id } = Id.parse(req.params)
    const { reason } = z.object({ reason: z.string().trim().min(5).max(300) }).strict().parse(req.body)
    const seen = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const p = await loadPayment(db, id, true)
      if (p.version !== seen) throw conflict('VERSION_CHANGED', 'Someone else changed this payment. Reload it.', { current_version: p.version })
      if (p.status !== 'queued') throw conflict('ALREADY_MATCHED', `This payment is already ${p.status.replace('_', ' ')}.`)
      await db.query(`UPDATE payment SET status = 'not_fee', not_fee_reason = $2, status_changed_at = now(), version = version + 1 WHERE id = $1`, [id, reason])
      await audit(db, 'payment.not_fee', { type: 'payment', id }, { before: { status: 'queued' }, after: { status: 'not_fee', reason } })
      await publish(db, 'payment_not_fee', { type: 'payment', id })
      return loadPayment(db, id)
    })
  })

  /** Back to the queue, for a payment marked "not a fee" by mistake. */
  app.post('/api/v1/payments/:id/requeue', { config: { access: 'payment.match' } }, async (req) => {
    const { id } = Id.parse(req.params)
    const seen = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const p = await loadPayment(db, id, true)
      if (p.version !== seen) throw conflict('VERSION_CHANGED', 'Someone else changed this payment. Reload it.', { current_version: p.version })
      if (p.status !== 'not_fee') throw conflict('WRONG_STATUS', 'Only a payment marked "not a fee" can go back to the queue.')
      await db.query(`UPDATE payment SET status = 'queued', not_fee_reason = NULL, status_changed_at = now(), version = version + 1 WHERE id = $1`, [id])
      await audit(db, 'payment.requeue', { type: 'payment', id }, { before: { status: 'not_fee' }, after: { status: 'queued' } })
      return loadPayment(db, id)
    })
  })

  /** A note on the line, e.g. after calling the guardian on the registered number. */
  app.post('/api/v1/payments/:id/notes', { config: { access: 'payment.match' } }, async (req, reply) => {
    const { id } = Id.parse(req.params)
    const { text } = z.object({ text: z.string().trim().min(2).max(500) }).strict().parse(req.body)
    const out = await withTx(req.ctx(), async (db) => {
      await loadPayment(db, id, true)
      const who = (await db.query(`SELECT full_name FROM app_user WHERE id = current_actor()`)).rows[0].full_name
      await db.query(`UPDATE payment SET notes = notes || $2::jsonb, version = version + 1 WHERE id = $1`, [id, JSON.stringify([{ text, by: who, at: new Date().toISOString() }])])
      await audit(db, 'payment.note', { type: 'payment', id }, { after: { text } })
      return loadPayment(db, id)
    })
    return reply.status(201).send(out)
  })

  app.get('/api/v1/receipts/:no', { config: { access: 'payment.read' } }, async (req) => {
    const { no } = z.object({ no: z.string().regex(/^RCT-\d{4}-\d{4,}$/) }).parse(req.params)
    return withTx(req.ctx(), (db) => receiptView(db, no))
  })

  /** The receipt as a PDF to print or send (§6.4 H). */
  app.get('/api/v1/receipts/:no/pdf', { config: { access: 'payment.read' } }, async (req, reply) => {
    const { no } = z.object({ no: z.string().regex(/^RCT-\d{4}-\d{4,}$/) }).parse(req.params)
    const r = await withTx(req.ctx(), (db) => receiptView(db, no))
    const rs = (p: number) => `Rs. ${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`
    const pdf = samplePdf(`${r.organization} - Fee receipt`, [
      `Receipt ${r.receipt_no}${r.status === 'cancelled' ? '   CANCELLED' : ''}`,
      `Date: ${new Date(r.issued_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' })}`,
      `Received from: ${r.payer_name ?? 'the payer'} for ${r.full_name} (${r.student_no ?? r.application_no})`,
      `Amount: ${rs(r.amount_paise)}`,
      ...r.parts.map((p: { seq: number | null; amount_paise: number }) => (p.seq ? `  Instalment ${p.seq}: ${rs(p.amount_paise)}` : `  Kept as credit: ${rs(p.amount_paise)}`)),
      `Bank reference: ${r.bank_reference}, value date ${r.value_date}`,
      'This receipt is produced by Campus Intelligence. No signature is needed.',
    ])
    return reply.header('content-type', 'application/pdf').header('content-disposition', `inline; filename="${r.receipt_no}.pdf"`).send(pdf)
  })
}

async function receiptView(db: import('../../db/pool.js').Db, no: string) {
  const r = (
    await db.query(
      `SELECT r.receipt_no, r.status, r.amount_paise, r.issued_at, r.cancelled_reason, r.payment_id, a.application_no, a.full_name, st.student_no,
              p.bank_reference, to_char(p.value_date, 'YYYY-MM-DD') AS value_date, p.payer_name, o.name AS organization, r.application_id
         FROM receipt r JOIN application a ON a.id = r.application_id JOIN payment p ON p.id = r.payment_id
         JOIN organization o ON o.id = r.organization_id LEFT JOIN student st ON st.application_id = a.id
        WHERE r.receipt_no = $1`,
      [no],
    )
  ).rows[0]
  if (!r) throw notFound('No such receipt.')
  const parts = (
    await db.query(
      `SELECT i.seq, x.amount_paise FROM payment_allocation x LEFT JOIN fee_plan_instalment i ON i.id = x.instalment_id
        WHERE x.payment_id = $1 AND x.application_id = $2 AND x.reverses_id IS NULL
          AND ($3 = 'cancelled' OR NOT EXISTS (SELECT 1 FROM payment_allocation y WHERE y.reverses_id = x.id))
        ORDER BY i.seq NULLS LAST`,
      [r.payment_id, r.application_id, r.status],
    )
  ).rows
  return { ...r, parts, amount_text: rupees(r.amount_paise) }
}
