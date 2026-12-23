import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { config } from '../../config.js'
import type { Db } from '../../db/pool.js'
import { ownerPool } from '../../db/pool.js'
import { systemUser } from '../../db/system-user.js'
import { withTx } from '../../db/tx.js'
import { audit } from '../../lib/audit.js'
import { WEBHOOK_PATH } from '../../lib/csrf.js'
import { ApiError, conflict, notFound, unauthorized, unprocessable } from '../../lib/errors.js'
import { publish } from '../../lib/outbox.js'
import { allocate, rupees } from '../finance/core.js'
import { istDate } from '../campus/core.js'
import { child, me } from '../parents/routes.js'

/** Events older (or newer) than this are refused, so a captured message cannot be replayed later (PRD §15.1). */
export const MAX_AGE_SECONDS = 300

/** "t=1767000000,v1=<hex HMAC-SHA256 of `${t}.${body}`>" */
export function sign(body: string, t: number, secret = config.GATEWAY_WEBHOOK_SECRET) {
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`
}

/** Checks the signature and its age. Throws 401 without touching any record (T-15). */
export function verify(header: string | undefined, body: string, nowSeconds = Math.floor(Date.now() / 1000)) {
  const parts = Object.fromEntries((header ?? '').split(',').map((p) => p.trim().split('=', 2) as [string, string]))
  const t = Number(parts.t)
  if (!parts.t || !parts.v1 || !Number.isInteger(t)) throw unauthorized('BAD_SIGNATURE', 'The event is not signed.')
  const want = Buffer.from(sign(body, t).split('v1=')[1], 'hex')
  const got = Buffer.from(/^[0-9a-f]{64}$/.test(parts.v1) ? parts.v1 : '', 'hex')
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw unauthorized('BAD_SIGNATURE', 'The signature does not match.')
  if (Math.abs(nowSeconds - t) > MAX_AGE_SECONDS) throw unauthorized('STALE_EVENT', 'The event is older than 5 minutes.')
}

const Event = z.object({
  id: z.string().regex(/^evt_[A-Za-z0-9]{8,40}$/),
  type: z.enum(['payment.captured', 'payment.failed']),
  data: z.object({
    order_id: z.string().uuid(),
    amount_paise: z.number().int().positive(),
    reference: z.string().regex(/^[A-Za-z0-9_-]{4,60}$/),
    paid_at: z.string().datetime({ offset: true }),
  }),
})
type Event = z.infer<typeof Event>

async function clearingAccount(db: Db) {
  await db.query(`INSERT INTO bank_account (name, bank, account_last4) VALUES ('Online payments (gateway sandbox)', 'Gateway sandbox', '0000') ON CONFLICT (organization_id, name) DO NOTHING`)
  return (await db.query(`SELECT id FROM bank_account WHERE name = 'Online payments (gateway sandbox)'`)).rows[0].id as string
}

/** One verified event, in one transaction: the order, the payment, the receipt and the event record. */
async function handle(db: Db, e: Event) {
  if ((await db.query(`SELECT 1 FROM gateway_event WHERE event_id = $1`, [e.id])).rowCount) return { duplicate: true, outcome: 'ignored' as const, receipt: null }
  const o = (await db.query(`SELECT o.*, a.application_no FROM gateway_order o JOIN application a ON a.id = o.application_id WHERE o.id = $1 FOR UPDATE OF o`, [e.data.order_id])).rows[0]
  let outcome: 'receipted' | 'failed' | 'amount_mismatch' | 'ignored' = 'ignored'
  let receipt: string | null = null
  if (o.status === 'created' && e.type === 'payment.failed') {
    outcome = 'failed'
    await db.query(`UPDATE gateway_order SET status = 'failed', version = version + 1 WHERE id = $1`, [o.id])
  } else if (o.status === 'created') {
    const acct = await clearingAccount(db)
    const pay = (
      await db.query(
        `INSERT INTO payment (bank_account_id, bank_reference, value_date, amount_paise, narration, payer_name) VALUES ($1, $2, $3, $4, $5, 'Online payment') RETURNING id`,
        [acct, e.data.reference, istDate(new Date(e.data.paid_at)), e.data.amount_paise, `Gateway order ${o.id.slice(0, 8)} for ${o.application_no}`],
      )
    ).rows[0].id
    if (e.data.amount_paise !== Number(o.amount_paise)) {
      // A different amount is never receipted automatically: it waits in the accounts queue.
      outcome = 'amount_mismatch'
      await db.query(`UPDATE gateway_order SET status = 'amount_mismatch', gateway_reference = $2, payment_id = $3, version = version + 1 WHERE id = $1`, [o.id, e.data.reference, pay])
      await publish(db, 'gateway_amount_mismatch', { type: 'payment', id: pay }, { order_id: o.id, expected_paise: Number(o.amount_paise), reported_paise: e.data.amount_paise })
    } else {
      outcome = 'receipted'
      const r = await allocate(db, pay, [{ instalment_id: o.instalment_id, application_id: o.application_id, amount_paise: e.data.amount_paise }], { how: 'rule', note: `Online payment, gateway reference ${e.data.reference}` })
      receipt = r.receipts[0]?.receipt_no ?? null
      await db.query(`UPDATE gateway_order SET status = 'paid', gateway_reference = $2, payment_id = $3, version = version + 1 WHERE id = $1`, [o.id, e.data.reference, pay])
    }
  }
  await db.query(`INSERT INTO gateway_event (event_id, type, order_id, outcome, payload) VALUES ($1, $2, $3, $4, $5)`, [e.id, e.type, o.id, outcome, JSON.stringify(e)])
  await audit(db, `gateway.${outcome}`, { type: 'gateway_order', id: o.id }, { after: { event: e.id, amount_paise: e.data.amount_paise } })
  return { duplicate: false, outcome, receipt }
}

export async function gatewayRoutes(app: FastifyInstance) {
  /**
   * The provider's webhook. The raw body is verified before anything is read
   * from it: a wrong signature or an old timestamp is 401 and changes nothing
   * (T-15); an event ID seen before is answered and ignored.
   */
  await app.register(async (scope) => {
    scope.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => done(null, body))
    scope.post(WEBHOOK_PATH, { config: { access: 'public' } }, async (req) => {
      if (config.GATEWAY_MODE === 'off') throw notFound()
      const raw = typeof req.body === 'string' ? req.body : ''
      verify(req.headers['x-gateway-signature'] as string | undefined, raw)
      let e: Event
      try {
        e = Event.parse(JSON.parse(raw))
      } catch {
        throw unprocessable('BAD_EVENT', 'The event is signed but not in the expected form.')
      }
      const org = (await ownerPool.query(`SELECT organization_id FROM gateway_order WHERE id = $1`, [e.data.order_id])).rows[0]?.organization_id
      if (!org) throw notFound('No such order.')
      try {
        return { received: true, ...(await withTx({ organizationId: org, actorId: await systemUser(org), requestId: req.id }, (db) => handle(db, e))) }
      } catch (err) {
        // The same event delivered twice at the same moment, or a reference already recorded.
        if ((err as { code?: string }).code === '23505') return { received: true, duplicate: true, outcome: 'ignored' }
        throw err
      }
    })
  })

  /** An order for one unpaid instalment, from the guardian portal. */
  app.post('/api/v1/portal/children/:no/pay', { config: { access: 'guardian.portal' } }, async (req, reply) => {
    if (config.GATEWAY_MODE === 'off') throw notFound('Online payment is not available.')
    const { no } = z.object({ no: z.string().regex(/^APP-\d{4}-\d{4}$/) }).parse(req.params)
    const { seq } = z.object({ seq: z.number().int().min(1).max(12) }).strict().parse(req.body)
    const out = await withTx(req.ctx(), async (db) => {
      const g = await me(db)
      const c = await child(db, g.id, no)
      const ins = (
        await db.query(
          `SELECT i.id, i.amount_paise, i.paid_paise FROM fee_plan p JOIN fee_plan_instalment i ON i.fee_plan_id = p.id WHERE p.application_id = $1 AND p.status = 'active' AND i.seq = $2`,
          [c.application_id, seq],
        )
      ).rows[0]
      if (!ins) throw notFound('No such instalment.')
      const due = Number(ins.amount_paise) - Number(ins.paid_paise)
      if (due <= 0) throw conflict('ALREADY_PAID', 'This instalment is already paid.')
      const open = (await db.query(`SELECT id, amount_paise FROM gateway_order WHERE instalment_id = $1 AND status = 'created'`, [ins.id])).rows[0]
      const order = open ?? (await db.query(`INSERT INTO gateway_order (application_id, instalment_id, amount_paise) VALUES ($1, $2, $3) RETURNING id, amount_paise`, [c.application_id, ins.id, due])).rows[0]
      return { order_id: order.id, amount_paise: Number(order.amount_paise), sandbox: config.GATEWAY_MODE === 'sandbox', message: `Pay ${rupees(Number(order.amount_paise))} for instalment ${seq}.` }
    })
    return reply.code(201).send(out)
  })

  /**
   * The sandbox checkout: stands in for the provider's page. It signs an event
   * with the shared secret and delivers it to the webhook, through the same checks.
   */
  app.post('/api/v1/gateway-sandbox/orders/:id/complete', { config: { access: 'guardian.portal' } }, async (req) => {
    if (config.GATEWAY_MODE !== 'sandbox') throw notFound()
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params)
    const { outcome } = z.object({ outcome: z.enum(['success', 'failure']) }).strict().parse(req.body)
    const order = await withTx(req.ctx(), async (db) => {
      const g = await me(db)
      const o = (await db.query(`SELECT o.id, o.amount_paise, o.status, a.application_no FROM gateway_order o JOIN application a ON a.id = o.application_id WHERE o.id = $1`, [id])).rows[0]
      if (!o) throw notFound('No such order.')
      await child(db, g.id, o.application_no)
      return o
    })
    const alnum = (n: number) => randomBytes(n * 2).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, n)
    const body = JSON.stringify({
      id: `evt_${alnum(20)}`,
      type: outcome === 'success' ? 'payment.captured' : 'payment.failed',
      data: { order_id: order.id, amount_paise: Number(order.amount_paise), reference: `pay_${alnum(14)}`, paid_at: new Date().toISOString() },
    })
    const res = await app.inject({ method: 'POST', url: WEBHOOK_PATH, headers: { 'content-type': 'application/json', 'x-gateway-signature': sign(body, Math.floor(Date.now() / 1000)) }, payload: body })
    if (res.statusCode !== 200) throw new ApiError(502, 'GATEWAY_ERROR', 'The sandbox gateway could not deliver the payment event.')
    const r = res.json() as { outcome: string; receipt?: string | null }
    const said: Record<string, string> = {
      receipted: `Paid. Receipt ${r.receipt} is in the fees card.`,
      failed: 'The payment did not go through. Nothing was charged.',
      amount_mismatch: 'Received. The accounts office will check the amount.',
      ignored: 'This order was already settled.',
    }
    return { outcome: r.outcome, receipt: r.receipt ?? null, message: said[r.outcome] }
  })
}
