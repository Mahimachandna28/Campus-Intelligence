import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Db } from '../../db/pool.js'
import { withTx } from '../../db/tx.js'
import { audit } from '../../lib/audit.js'
import { ApiError, conflict, notFound, unprocessable } from '../../lib/errors.js'
import { idempotent } from '../../lib/idempotency.js'
import { publish } from '../../lib/outbox.js'
import { parseList, page } from '../../lib/pagination.js'
import { ifMatch, updateVersioned } from '../../lib/versioning.js'
import { FeePlanError, feePlan, type FeeHead, type InstalmentRule } from './plan.js'

const id = z.string().uuid()
const Params = z.object({ id })
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD')

const Head = z.object({
  code: z.string().trim().toLowerCase().regex(/^[a-z_]{2,30}$/, 'use 2 to 30 lower-case letters or _'),
  name: z.string().trim().min(2).max(80),
  // Rupees in the request, paise in the database: whole rupees only (PRD §6.4 G).
  amount: z.number().int().positive().max(10_000_000),
  refundable: z.boolean().default(false),
})
const Instalment = z.object({
  percent: z.number().positive().max(100).multipleOf(0.01),
  due_kind: z.enum(['at_admission', 'on_date']),
  due_on: date.nullable().default(null),
})
const Content = z.object({
  name: z.string().trim().min(3).max(120),
  source: z.string().trim().max(300).nullable().optional(),
  heads: z.array(Head).min(1).max(20),
  instalments: z.array(Instalment).min(1).max(24),
})
const Create = Content.extend({ programme_id: id, intake_id: id }).strict()

const toHeads = (heads: z.infer<typeof Head>[]): FeeHead[] => heads.map((h) => ({ code: h.code, name: h.name, amount_paise: h.amount * 100, refundable: h.refundable }))
const toRules = (rows: z.infer<typeof Instalment>[]): InstalmentRule[] => rows.map((r, i) => ({ seq: i + 1, ...r }))

/** Shape problems become field errors the form can show next to the field. */
function check(body: z.infer<typeof Content>) {
  const codes = body.heads.map((h) => h.code)
  const dup = codes.find((c, i) => codes.indexOf(c) !== i)
  if (dup) throw unprocessable('INVALID', 'Each fee head needs its own code.', [{ name: 'heads', problem: `"${dup}" appears twice` }])
  body.instalments.forEach((r, i) => {
    if ((r.due_kind === 'on_date') !== (r.due_on !== null)) {
      throw unprocessable('INVALID', 'Check the instalment dates.', [{ name: `instalments.${i}.due_on`, problem: r.due_kind === 'on_date' ? 'needs a date' : 'must be empty for "at admission"' }])
    }
  })
  try {
    // The earliest possible admission date, so only the schedule itself is checked here.
    feePlan({ heads: toHeads(body.heads), instalments: toRules(body.instalments), admissionDate: '0001-01-01' })
  } catch (e) {
    if (e instanceof FeePlanError) throw unprocessable('INVALID_FEE_PLAN', e.message, [{ name: 'instalments', problem: e.message }])
    throw e
  }
}

const FIELDS = 'id, programme_id, intake_id, name, status, source, approved_by, approved_at, version, created_by, created_at, updated_at'

/** A structure with its heads and instalments, amounts in rupees for people and paise for code. */
async function load(db: Db, structureId: string) {
  const s = (await db.query(`SELECT ${FIELDS} FROM fee_structure WHERE id = $1`, [structureId])).rows[0]
  if (!s) throw notFound()
  const heads = (await db.query('SELECT code, name, amount_paise, refundable FROM fee_head WHERE fee_structure_id = $1 ORDER BY position, code', [structureId])).rows
  const instalments = (await db.query(`SELECT seq, percent, due_kind, to_char(due_on, 'YYYY-MM-DD') AS due_on FROM instalment_rule WHERE fee_structure_id = $1 ORDER BY seq`, [structureId])).rows
  return { ...s, heads, instalments, total_paise: heads.reduce((t: number, h: { amount_paise: number }) => t + h.amount_paise, 0) }
}

async function writeContent(db: Db, structureId: string, body: z.infer<typeof Content>) {
  await db.query('DELETE FROM fee_head WHERE fee_structure_id = $1', [structureId])
  await db.query('DELETE FROM instalment_rule WHERE fee_structure_id = $1', [structureId])
  for (const [i, h] of toHeads(body.heads).entries()) {
    await db.query('INSERT INTO fee_head (fee_structure_id, code, name, amount_paise, refundable, position) VALUES ($1, $2, $3, $4, $5, $6)', [structureId, h.code, h.name, h.amount_paise, h.refundable, i])
  }
  for (const r of toRules(body.instalments)) {
    await db.query('INSERT INTO instalment_rule (fee_structure_id, seq, percent, due_kind, due_on) VALUES ($1, $2, $3, $4, $5)', [structureId, r.seq, r.percent, r.due_kind, r.due_on])
  }
}

/** Fee structures (PRD §6.4): accounts prepare, the finance head approves. */
export async function feeStructureRoutes(app: FastifyInstance) {
  app.get('/api/v1/fee-structures', { config: { access: 'fee_plan.read' } }, async (req) => {
    const { page_size, filters, after } = parseList(req.query, {
      programme_id: id.optional(),
      intake_id: id.optional(),
      status: z.enum(['draft', 'approved', 'retired']).optional(),
    })
    const rows = await withTx(req.ctx(), async (db) => {
      const where = ['true']
      const args: unknown[] = []
      for (const [k, v] of Object.entries(filters)) if (v !== undefined) where.push(`s.${k} = $${args.push(v)}`)
      if (after) where.push(`(s.created_at::text, s.id) < ($${args.push(after.k)}, $${args.push(after.id)}::uuid)`)
      args.push(page_size + 1)
      return (
        await db.query(
          `SELECT s.id, s.programme_id, s.intake_id, s.name, s.status, s.version, s.created_by, s.approved_by, s.approved_at, s.created_at::text AS created_at,
                  (SELECT coalesce(sum(amount_paise), 0) FROM fee_head h WHERE h.fee_structure_id = s.id)::bigint AS total_paise
             FROM fee_structure s WHERE ${where.join(' AND ')} ORDER BY s.created_at::text DESC, s.id DESC LIMIT $${args.length}`,
          args,
        )
      ).rows
    })
    return page(rows, page_size, (r) => ({ k: r.created_at, id: r.id }))
  })

  app.get('/api/v1/fee-structures/:id', { config: { access: 'fee_plan.read' } }, async (req) => {
    const { id: sid } = Params.parse(req.params)
    return withTx(req.ctx(), (db) => load(db, sid))
  })

  app.post('/api/v1/fee-structures', { config: { access: 'fee_structure.manage' } }, async (req, reply) => {
    const body = Create.parse(req.body)
    check(body)
    return idempotent(req, reply, async (db) => {
      const intake = (await db.query('SELECT 1 FROM intake WHERE id = $1 AND programme_id = $2', [body.intake_id, body.programme_id])).rowCount
      if (!intake) throw unprocessable('INVALID', 'Choose an intake of this programme.', [{ name: 'intake_id', problem: 'not an intake of the chosen programme' }])
      const s = (await db.query('INSERT INTO fee_structure (programme_id, intake_id, name, source) VALUES ($1, $2, $3, $4) RETURNING id', [body.programme_id, body.intake_id, body.name, body.source ?? null])).rows[0]
      await writeContent(db, s.id, body)
      const out = await load(db, s.id)
      await audit(db, 'fee_structure.create', { type: 'fee_structure', id: s.id }, { after: { name: out.name, total_paise: out.total_paise, heads: out.heads.length } })
      return { status: 201, body: out }
    })
  })

  /** Replace the heads and schedule of a draft. Approved structures are frozen. */
  app.put('/api/v1/fee-structures/:id', { config: { access: 'fee_structure.manage' } }, async (req) => {
    const { id: sid } = Params.parse(req.params)
    const body = Content.strict().parse(req.body)
    check(body)
    const seen = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const before = await load(db, sid)
      if (before.status !== 'draft') throw conflict('NOT_DRAFT', 'An approved fee structure cannot change. Create a new one instead.')
      await updateVersioned(db, 'fee_structure', sid, seen, { name: body.name, source: body.source ?? null })
      await writeContent(db, sid, body)
      const after = await load(db, sid)
      await audit(db, 'fee_structure.update', { type: 'fee_structure', id: sid }, {
        before: { name: before.name, total_paise: before.total_paise, heads: before.heads, instalments: before.instalments },
        after: { name: after.name, total_paise: after.total_paise, heads: after.heads, instalments: after.instalments },
      })
      return after
    })
  })

  /** Approve: a second person, never the one who prepared it (PRD §4, §11.1). */
  app.post('/api/v1/fee-structures/:id/approve', { config: { access: 'fee_structure.approve' } }, async (req) => {
    const { id: sid } = Params.parse(req.params)
    const seen = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const s = await load(db, sid)
      if (s.created_by === req.auth!.userId) throw new ApiError(403, 'SAME_PERSON', 'You prepared this fee structure, so someone else must approve it.')
      if (s.status !== 'draft') throw conflict('NOT_DRAFT', `This fee structure is already ${s.status}.`)
      // One approved structure per programme and intake: the older one retires.
      const old = (await db.query(`UPDATE fee_structure SET status = 'retired', version = version + 1 WHERE programme_id = $1 AND intake_id = $2 AND status = 'approved' RETURNING id`, [s.programme_id, s.intake_id])).rows
      await updateVersioned(db, 'fee_structure', sid, seen, { status: 'approved', approved_by: req.auth!.userId, approved_at: new Date() })
      for (const o of old) await audit(db, 'fee_structure.retire', { type: 'fee_structure', id: o.id }, { before: { status: 'approved' }, after: { status: 'retired', replaced_by: sid } })
      await audit(db, 'fee_structure.approve', { type: 'fee_structure', id: sid }, { before: { status: 'draft' }, after: { status: 'approved' } })
      await publish(db, 'fee_structure_approved', { type: 'fee_structure', id: sid }, { programme_id: s.programme_id, intake_id: s.intake_id })
      return load(db, sid)
    })
  })

  /**
   * GET /api/v1/fee-structures/{id}/plan?admission_date=2026-12-12&scholarship_code=MERIT-10
   * The plan a student on this structure would get. Only approved scholarship
   * rules valid on the admission date apply.
   */
  app.get('/api/v1/fee-structures/:id/plan', { config: { access: 'fee_plan.read' } }, async (req) => {
    const { id: sid } = Params.parse(req.params)
    const q = z.object({ admission_date: date, scholarship_code: z.string().max(30).optional() }).strict().parse(req.query)
    return withTx(req.ctx(), async (db) => {
      const s = await load(db, sid)
      let scholarships: { code: string; name: string; percent: number; applies_to_head: string }[] = []
      if (q.scholarship_code) {
        scholarships = (
          await db.query(
            `SELECT code, name, percent, applies_to_head FROM scholarship_rule
              WHERE code = $1 AND status = 'approved' AND (programme_id IS NULL OR programme_id = $2)
                AND valid_from <= $3::date AND (valid_to IS NULL OR valid_to >= $3::date)`,
            [q.scholarship_code.toUpperCase(), s.programme_id, q.admission_date],
          )
        ).rows
        if (!scholarships.length) throw unprocessable('NO_SUCH_SCHOLARSHIP', `No approved scholarship ${q.scholarship_code} is valid on ${q.admission_date}.`)
      }
      try {
        return { fee_structure_id: sid, ...feePlan({ heads: s.heads, instalments: s.instalments, scholarships, admissionDate: q.admission_date }) }
      } catch (e) {
        if (e instanceof FeePlanError) throw unprocessable('INVALID_FEE_PLAN', e.message)
        throw e
      }
    })
  })

  /** POST /api/v1/fee-plans/preview: the live builder's arithmetic, nothing saved. */
  app.post('/api/v1/fee-plans/preview', { config: { access: 'fee_plan.read' } }, async (req) => {
    const body = z
      .object({
        heads: z.array(Head).min(1).max(20),
        instalments: z.array(Instalment).min(1).max(24),
        scholarship_percent: z.number().min(0).max(100).default(0),
        scholarship_head: z.string().default('tuition'),
        admission_date: date,
      })
      .strict()
      .parse(req.body)
    try {
      const scholarships = body.scholarship_percent > 0 ? [{ code: 'PREVIEW', name: 'Scholarship', percent: body.scholarship_percent, applies_to_head: body.scholarship_head }] : []
      return feePlan({ heads: toHeads(body.heads), instalments: toRules(body.instalments), scholarships, admissionDate: body.admission_date })
    } catch (e) {
      if (e instanceof FeePlanError) throw unprocessable('INVALID_FEE_PLAN', e.message)
      throw e
    }
  })
}
