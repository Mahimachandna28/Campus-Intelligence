import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { ownerPool } from '../src/db/pool.js'
import { sign } from '../src/modules/gateway/routes.js'
import { signIn, testApp } from './helpers.js'

// Payment gateway sandbox (P1, PRD §15.1 webhooks, T-15).
const HOOK = '/api/v1/payments/gateway/webhook'
let app: FastifyInstance
let sanjay: string
let no: string
let link: string
beforeAll(async () => {
  app = await testApp()
  sanjay = (await signIn(app, 'sanjay@guardian.example')).cookie
  // Sanjay also looks after an applicant in DCA-A who has an offer and a fee plan.
  const a = (
    await ownerPool.query(
      `SELECT a.id, a.application_no, a.organization_id FROM application a JOIN seat_hold h ON h.application_id = a.id JOIN section s ON s.id = h.section_id
        WHERE a.status = 'offered' AND s.code = 'DCA-A' AND h.status = 'active' ORDER BY a.application_no LIMIT 1`,
    )
  ).rows[0]
  no = a.application_no
  const g = (await ownerPool.query(`SELECT id FROM guardian WHERE email = 'sanjay@guardian.example'`)).rows[0].id
  link = (await ownerPool.query(`INSERT INTO guardian_link (organization_id, application_id, guardian_id, relation, status, adult_share) VALUES ($1, $2, $3, 'guardian', 'verified', true) RETURNING id`, [a.organization_id, a.id, g])).rows[0].id
})
// Other tests expect Sanjay to see Riya only.
afterAll(async () => {
  await ownerPool.query(`UPDATE guardian_link SET status = 'revoked' WHERE id = $1`, [link])
  await app.close()
})

const pay = (seq: number, cookie = sanjay) => app.inject({ method: 'POST', url: `/api/v1/portal/children/${no}/pay`, headers: { cookie }, payload: { seq } })
const event = (order: string, amount: number, id = `evt_${Math.random().toString(36).slice(2, 14)}`, reference = `pay_${Math.random().toString(36).slice(2, 12)}`) =>
  JSON.stringify({ id, type: 'payment.captured', data: { order_id: order, amount_paise: amount, reference, paid_at: new Date().toISOString() } })
const deliver = (body: string, signature: string) => app.inject({ method: 'POST', url: HOOK, headers: { 'content-type': 'application/json', 'x-gateway-signature': signature }, payload: body })
const now = () => Math.floor(Date.now() / 1000)
const orderRow = async (id: string) => (await ownerPool.query(`SELECT status, payment_id FROM gateway_order WHERE id = $1`, [id])).rows[0]

describe('payment gateway sandbox', () => {
  it('T-15: a forged event (wrong signature) is 401 and changes nothing', async () => {
    const o = (await pay(1)).json()
    const body = event(o.order_id, o.amount_paise)
    const payments = Number((await ownerPool.query(`SELECT count(*) FROM payment`)).rows[0].count)
    const forged = await deliver(body, sign(body, now(), 'a-guess-at-the-secret-value'))
    expect(forged.statusCode).toBe(401)
    expect(forged.json().error.code).toBe('BAD_SIGNATURE')
    expect((await deliver(body, 'nothing')).statusCode).toBe(401)
    // The body changed after signing: the signature no longer matches.
    const signed = sign(body, now())
    expect((await deliver(body.replace(String(o.amount_paise), '100'), signed)).statusCode).toBe(401)
    expect(await orderRow(o.order_id)).toEqual({ status: 'created', payment_id: null })
    expect(Number((await ownerPool.query(`SELECT count(*) FROM payment`)).rows[0].count)).toBe(payments)
    expect((await ownerPool.query(`SELECT count(*) FROM gateway_event`)).rows[0].count).toBe(0)
  })

  it('refuses an event older than 5 minutes', async () => {
    const o = (await pay(1)).json()
    const body = event(o.order_id, o.amount_paise)
    const res = await deliver(body, sign(body, now() - 301))
    expect(res.statusCode).toBe(401)
    expect(res.json().error.code).toBe('STALE_EVENT')
  })

  it('never receipts a different amount: it waits for the accounts office', async () => {
    const o = (await pay(1)).json()
    const body = event(o.order_id, o.amount_paise - 100)
    const res = (await deliver(body, sign(body, now()))).json()
    expect(res.outcome).toBe('amount_mismatch')
    const row = await orderRow(o.order_id)
    expect(row.status).toBe('amount_mismatch')
    expect((await ownerPool.query(`SELECT status FROM payment WHERE id = $1`, [row.payment_id])).rows[0].status).toBe('queued')
  })

  it('pays an instalment through the sandbox checkout and issues a receipt', async () => {
    const o = (await pay(1)).json()
    expect(o.sandbox).toBe(true)
    const res = await app.inject({ method: 'POST', url: `/api/v1/gateway-sandbox/orders/${o.order_id}/complete`, headers: { cookie: sanjay }, payload: { outcome: 'success' } })
    expect(res.json()).toMatchObject({ outcome: 'receipted' })
    expect(res.json().receipt).toMatch(/^RCT-\d{4}-\d{4}$/)
    expect((await orderRow(o.order_id)).status).toBe('paid')
    expect((await pay(1)).json().error.code).toBe('ALREADY_PAID')
  })

  it('ignores an event ID it has already processed', async () => {
    const o = (await pay(2)).json()
    const body = event(o.order_id, o.amount_paise)
    const first = (await deliver(body, sign(body, now()))).json()
    expect(first.outcome).toBe('receipted')
    const again = (await deliver(body, sign(body, now()))).json()
    expect(again).toMatchObject({ received: true, duplicate: true, outcome: 'ignored' })
    expect((await ownerPool.query(`SELECT count(*) FROM payment WHERE narration LIKE $1`, [`Gateway order ${o.order_id.slice(0, 8)}%`])).rows[0].count).toBe(1)
  })

  it('records a failed payment without charging, and keeps other people’s children out', async () => {
    const o = (await pay(3)).json()
    const res = (await app.inject({ method: 'POST', url: `/api/v1/gateway-sandbox/orders/${o.order_id}/complete`, headers: { cookie: sanjay }, payload: { outcome: 'failure' } })).json()
    expect(res.outcome).toBe('failed')
    expect((await orderRow(o.order_id)).status).toBe('failed')
    const farida = (await signIn(app, 'farida@malwainstitute.example')).cookie
    expect((await pay(3, farida)).statusCode).toBe(403)
    // Riya has no fee plan until she is offered a seat (404), or has paid it once the case study has run (409): no order either way.
    expect([404, 409]).toContain((await app.inject({ method: 'POST', url: '/api/v1/portal/children/APP-2026-0187/pay', headers: { cookie: sanjay }, payload: { seq: 1 } })).statusCode)
  })
})
