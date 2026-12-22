import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Db } from '../../db/pool.js'
import { withTx } from '../../db/tx.js'
import { audit } from '../../lib/audit.js'
import { ApiError, conflict, notFound, unprocessable } from '../../lib/errors.js'
import { idempotent } from '../../lib/idempotency.js'
import { publish } from '../../lib/outbox.js'
import { parseList, page } from '../../lib/pagination.js'
import { ifMatch } from '../../lib/versioning.js'
import { creditBalance, loadPayment, reversePayment, rupees, toPaise } from './core.js'

const money = z.number().positive().max(10_000_000).multipleOf(0.01)
const reason = z.string().trim().min(5).max(500)

const COLUMNS = `r.id, r.kind, r.status, r.amount_paise, r.reason, r.route, r.reversal_kind, r.decision_note, r.decided_at, r.version, r.created_at,
  r.payment_id, r.instalment_id, r.application_id, a.application_no, a.full_name, cu.full_name AS requested_by, r.created_by AS requested_by_id, du.full_name AS decided_by,
  p.amount_paise AS payment_paise, p.bank_reference, to_char(p.value_date, 'YYYY-MM-DD') AS value_date, p.narration, i.seq AS instalment_seq, i.amount_paise AS instalment_paise, i.paid_paise AS instalment_paid_paise`
const FROM = `finance_request r
  LEFT JOIN payment p ON p.id = r.payment_id
  LEFT JOIN fee_plan_instalment i ON i.id = r.instalment_id
  LEFT JOIN fee_plan f ON f.id = i.fee_plan_id
  LEFT JOIN application a ON a.id = coalesce(r.application_id, f.application_id)
  LEFT JOIN app_user cu ON cu.id = r.created_by
  LEFT JOIN app_user du ON du.id = r.decided_by`

async function loadRequest(db: Db, id: string, lock = false) {
  const r = (await db.query(`SELECT ${COLUMNS} FROM ${FROM} WHERE r.id = $1 ${lock ? 'FOR UPDATE OF r' : ''}`, [id])).rows[0]
  if (!r) throw notFound('No such request.')
  return r
}

/**
 * Refunds, waivers and reversals (PRD §6.4 C, G; CI-S13). An accounts officer
 * asks with a reason; the finance head decides. Whoever asked can never
 * approve, whatever their roles (AC5).
 */
export async function financeRequestRoutes(app: FastifyInstance) {
  /** Refund from the student's credit, by the original route where possible. */
  app.post('/api/v1/refunds', { config: { access: 'finance.propose' } }, async (req, reply) => {
    const body = z.object({ application_no: z.string().max(30), amount: money, reason, route: z.enum(['original', 'bank_transfer']).default('original') }).strict().parse(req.body)
    return idempotent(req, reply, async (db) => {
      const a = (await db.query(`SELECT id FROM application WHERE application_no = $1 FOR UPDATE`, [body.application_no])).rows[0]
      if (!a) throw unprocessable('INVALID', `No application ${body.application_no}.`, [{ name: 'application_no', problem: 'unknown' }])
      const credit = await creditBalance(db, a.id)
      const pending = Number((await db.query(`SELECT coalesce(sum(amount_paise), 0) AS s FROM finance_request WHERE application_id = $1 AND kind = 'refund' AND status = 'pending'`, [a.id])).rows[0].s)
      const amount = toPaise(body.amount)
      if (amount > credit - pending) throw unprocessable('MORE_THAN_CREDIT', `The student has ${rupees(credit - pending)} of credit to refund${pending ? ` after pending refunds` : ''}.`, [{ name: 'amount', problem: 'more than the credit' }])
      const id = (await db.query(`INSERT INTO finance_request (kind, application_id, amount_paise, reason, route) VALUES ('refund', $1, $2, $3, $4) RETURNING id`, [a.id, amount, body.reason, body.route])).rows[0].id
      await audit(db, 'refund.propose', { type: 'finance_request', id }, { after: { application_no: body.application_no, amount_paise: amount, route: body.route } })
      await publish(db, 'approval_requested', { type: 'finance_request', id }, { kind: 'refund' })
      return { status: 201, body: await loadRequest(db, id) }
    })
  })

  /** Waive part of an instalment, e.g. a hardship case. */
  app.post('/api/v1/waivers', { config: { access: 'finance.propose' } }, async (req, reply) => {
    const body = z.object({ instalment_id: z.string().uuid(), amount: money, reason }).strict().parse(req.body)
    return idempotent(req, reply, async (db) => {
      const i = (await db.query(`SELECT i.id, i.amount_paise, i.paid_paise, f.status FROM fee_plan_instalment i JOIN fee_plan f ON f.id = i.fee_plan_id WHERE i.id = $1`, [body.instalment_id])).rows[0]
      if (!i) throw unprocessable('INVALID', 'No such instalment.', [{ name: 'instalment_id', problem: 'unknown' }])
      if (i.status !== 'active') throw conflict('PLAN_CANCELLED', 'This fee plan was cancelled.')
      const amount = toPaise(body.amount)
      checkWaiver(i, amount)
      const id = (await db.query(`INSERT INTO finance_request (kind, instalment_id, amount_paise, reason) VALUES ('waiver', $1, $2, $3) RETURNING id`, [i.id, amount, body.reason])).rows[0].id
      await audit(db, 'waiver.propose', { type: 'finance_request', id }, { after: { instalment_id: i.id, amount_paise: amount } })
      await publish(db, 'approval_requested', { type: 'finance_request', id }, { kind: 'waiver' })
      return { status: 201, body: await loadRequest(db, id) }
    })
  })

  /** A wrong match, or money the bank took back (cheque returned). */
  app.post('/api/v1/payments/:id/reversal-requests', { config: { access: 'finance.propose' } }, async (req, reply) => {
    const { id: paymentId } = z.object({ id: z.string().uuid() }).parse(req.params)
    const body = z.object({ kind: z.enum(['wrong_match', 'returned']), reason }).strict().parse(req.body)
    return idempotent(req, reply, async (db) => {
      const p = await loadPayment(db, paymentId, true)
      if (p.status === 'returned') throw conflict('ALREADY_RETURNED', 'This payment is already returned.')
      if (body.kind === 'wrong_match' && p.status !== 'receipted') throw conflict('NOTHING_TO_REVERSE', 'Only a matched payment can be reversed as a wrong match.')
      const id = (await db.query(`INSERT INTO finance_request (kind, payment_id, reversal_kind, reason) VALUES ('reversal', $1, $2, $3) RETURNING id`, [p.id, body.kind, body.reason])).rows[0].id
      await audit(db, 'reversal.propose', { type: 'finance_request', id }, { after: { payment_id: p.id, kind: body.kind } })
      await publish(db, 'approval_requested', { type: 'finance_request', id }, { kind: 'reversal' })
      return { status: 201, body: await loadRequest(db, id) }
    })
  })

  /** The finance head's queue (CI-S13); accounts officers see what they asked for. */
  app.get('/api/v1/finance-requests', { config: { access: 'payment.read' } }, async (req) => {
    const { page_size, filters: f, after } = parseList(req.query, {
      status: z.enum(['pending', 'approved', 'rejected']).optional(),
      kind: z.enum(['refund', 'waiver', 'reversal']).optional(),
    })
    const rows = await withTx(req.ctx(), async (db) => {
      const where = ['true']
      const args: unknown[] = []
      if (f.status) where.push(`r.status = $${args.push(f.status)}`)
      if (f.kind) where.push(`r.kind = $${args.push(f.kind)}`)
      if (after) where.push(`(r.created_at::text, r.id) < ($${args.push(after.k)}, $${args.push(after.id)}::uuid)`)
      args.push(page_size + 1)
      return (await db.query(`SELECT ${COLUMNS}, r.created_at::text AS sort_key FROM ${FROM} WHERE ${where.join(' AND ')} ORDER BY r.created_at::text DESC, r.id DESC LIMIT $${args.length}`, args)).rows
    })
    const out = page(rows, page_size, (r) => ({ k: r.sort_key, id: r.id }))
    return { ...out, items: out.items.map(({ sort_key: _s, ...r }) => r) }
  })

  app.post('/api/v1/finance-requests/:id/decision', { config: { access: 'finance.approve' } }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params)
    const body = z.object({ decision: z.enum(['approve', 'reject']), note: z.string().trim().max(500).optional() }).strict().parse(req.body)
    const seen = ifMatch(req)
    // A refused self-approval is itself kept in the history (T-07), so it is recorded outside the decision.
    const self = await withTx(req.ctx(), async (db) => {
      const r = await loadRequest(db, id)
      if (r.requested_by_id !== req.auth!.userId) return false
      await audit(db, `${r.kind}.self_approval_refused`, { type: 'finance_request', id }, { after: { decision: body.decision } })
      return true
    })
    if (self) throw new ApiError(403, 'SAME_PERSON', 'You asked for this, so someone else must decide.')
    return withTx(req.ctx(), async (db) => {
      const r = await loadRequest(db, id, true)
      if (r.version !== seen) throw conflict('VERSION_CHANGED', 'Someone else changed this request. Reload it.', { current_version: r.version })
      if (r.status !== 'pending') throw conflict('ALREADY_DECIDED', `This request is already ${r.status}.`)
      let effect: Record<string, unknown> = {}
      if (body.decision === 'approve') {
        if (r.kind === 'refund') {
          await db.query(`SELECT id FROM application WHERE id = $1 FOR UPDATE`, [r.application_id])
          const credit = await creditBalance(db, r.application_id)
          if (r.amount_paise > credit) throw unprocessable('MORE_THAN_CREDIT', `The student now has only ${rupees(credit)} of credit.`)
          effect = { credit_after_paise: credit - r.amount_paise, route: r.route }
          await publish(db, 'refund_approved', { type: 'finance_request', id }, { application_no: r.application_no, amount_paise: r.amount_paise, route: r.route })
        } else if (r.kind === 'waiver') {
          effect = await applyWaiver(db, r.instalment_id, r.amount_paise)
        } else {
          effect = await reversePayment(db, r.payment_id, r.reversal_kind, r.reason)
        }
      }
      await db.query(`UPDATE finance_request SET status = $2, decided_by = current_actor(), decided_at = now(), decision_note = $3, version = version + 1 WHERE id = $1`, [
        id,
        body.decision === 'approve' ? 'approved' : 'rejected',
        body.note ?? null,
      ])
      await audit(db, `${r.kind}.${body.decision}`, { type: 'finance_request', id }, { before: { status: 'pending' }, after: { status: body.decision === 'approve' ? 'approved' : 'rejected', note: body.note ?? null, ...effect } })
      return { ...(await loadRequest(db, id)), effect }
    })
  })
}

function checkWaiver(i: { amount_paise: number; paid_paise: number }, amount: number) {
  const due = i.amount_paise - i.paid_paise
  if (amount > due) throw unprocessable('OVER_DUE', `Only ${rupees(due)} is due on this instalment.`, [{ name: 'amount', problem: 'more than the amount due' }])
  if (amount >= i.amount_paise) throw unprocessable('WHOLE_INSTALMENT', 'A waiver cannot remove a whole instalment. Leave at least ₹0.01.', [{ name: 'amount', problem: 'less than the instalment' }])
}

/** Lowers the instalment and the plan; a first instalment that is now settled counts as paid. */
async function applyWaiver(db: Db, instalmentId: string, amount: number) {
  const i = (await db.query(`SELECT i.id, i.seq, i.amount_paise, i.paid_paise, i.fee_plan_id, f.application_id FROM fee_plan_instalment i JOIN fee_plan f ON f.id = i.fee_plan_id WHERE i.id = $1 FOR UPDATE OF i`, [instalmentId])).rows[0]
  checkWaiver(i, amount)
  await db.query(`UPDATE fee_plan_instalment SET amount_paise = amount_paise - $2, version = version + 1 WHERE id = $1`, [i.id, amount])
  await db.query(`UPDATE fee_plan SET payable_paise = payable_paise - $2, waived_paise = waived_paise + $2, version = version + 1 WHERE id = $1`, [i.fee_plan_id, amount])
  const settled = i.paid_paise > 0 && i.paid_paise >= i.amount_paise - amount
  if (i.seq === 1 && settled) {
    const a = (await db.query(`SELECT application_no FROM application WHERE id = $1`, [i.application_id])).rows[0]
    await publish(db, 'first_instalment_paid', { type: 'application', id: i.application_id }, { application_no: a.application_no, by: 'waiver' })
  }
  return { instalment_seq: i.seq, instalment_after_paise: i.amount_paise - amount, settled }
}
