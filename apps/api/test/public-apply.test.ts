import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { ownerPool } from '../src/db/pool.js'
import { REGISTRAR, signIn, testApp } from './helpers.js'
import { PDF, multipart } from './fixtures.js'

// The public application form (CI-S10): no staff session.
let app: FastifyInstance
let programme_id: string
const base = '/api/v1/public/malwa'
const MOBILE = '9893011122'

const post = (url: string, payload: object, headers: Record<string, string> = {}) => app.inject({ method: 'POST', url, payload, headers })

beforeAll(async () => {
  app = await testApp()
  const registrar = (await signIn(app, REGISTRAR)).cookie
  const h = () => ({ cookie: registrar, 'idempotency-key': randomUUID() })
  programme_id = (await post('/api/v1/masters/programmes', { code: 'PUB-CTT', name: 'Public test certificate', department: 'Commerce', duration_months: 6 }, h())).json().id
  const intake = (await post('/api/v1/masters/intakes', { programme_id, code: '2031-07', starts_on: '2031-07-07', applications_open_on: '2026-01-01', applications_close_on: '2030-12-31' }, h())).json()
  await ownerPool.query(`UPDATE intake SET status = 'open' WHERE id = $1`, [intake.id])
})
afterAll(() => app.close())

async function verifiedToken(mobile = MOBILE) {
  const code = (await post(`${base}/mobile-codes`, { mobile })).json().dev_code
  return (await post(`${base}/mobile-codes/verify`, { mobile, code })).json().mobile_token as string
}
const form = (mobile_token: string, mobile = MOBILE) => ({
  programme_id,
  intake: '2031-07',
  full_name: 'Aman Gupta',
  date_of_birth: '2005-08-20',
  mobile,
  address: { line1: '4 Station Road', city: 'Dewas', state: 'Madhya Pradesh', pin_code: '455001' },
  mobile_token,
})

describe('public application form (CI-S10)', () => {
  it('lists programmes with open intakes and their checklist, without signing in', async () => {
    const res = await app.inject({ method: 'GET', url: base })
    expect(res.statusCode).toBe(200)
    const p = res.json().programmes.find((x: { code: string }) => x.code === 'PUB-CTT')
    expect(p.intakes[0].code).toBe('2031-07')
    expect(p.documents[0]).toEqual({ kind: 'class_12_marksheet', label: 'Class 12 mark sheet' })
    expect((await app.inject({ method: 'GET', url: '/api/v1/public/nowhere' })).statusCode).toBe(404)
  })

  it('a wrong code counts down; five wrong tries end it', async () => {
    const m = '9893000001'
    const sent = (await post(`${base}/mobile-codes`, { mobile: m })).json()
    expect(sent).toMatchObject({ sent: true, expires_in: 600 })
    const wrong = sent.dev_code === '000000' ? '111111' : '000000'
    const first = await post(`${base}/mobile-codes/verify`, { mobile: m, code: wrong })
    expect(first.json().error.message).toContain('4 tries left')
    for (let i = 0; i < 4; i++) await post(`${base}/mobile-codes/verify`, { mobile: m, code: wrong })
    const locked = await post(`${base}/mobile-codes/verify`, { mobile: m, code: sent.dev_code })
    expect(locked.statusCode).toBe(429)
  })

  it('three codes in 15 minutes is the limit for one number', async () => {
    const m = '9893000002'
    for (let i = 0; i < 3; i++) expect((await post(`${base}/mobile-codes`, { mobile: m })).statusCode).toBe(200)
    expect((await post(`${base}/mobile-codes`, { mobile: m })).json().error.code).toBe('TOO_MANY_CODES')
  })

  it('applying needs a verified mobile, and the token is for that number only', async () => {
    const token = await verifiedToken()
    const other = await post(`${base}/applications`, form(token, '9893099999'), { 'idempotency-key': randomUUID() })
    expect(other.json().error.code).toBe('MOBILE_NOT_VERIFIED')
  })

  let no: string
  let applicant: string
  it('applies, uploads, and sees one line of what to do next', async () => {
    const token = await verifiedToken()
    const res = await post(`${base}/applications`, form(token), { 'idempotency-key': randomUUID() })
    expect(res.statusCode).toBe(201)
    no = res.json().application_no
    applicant = res.json().applicant_token
    expect(applicant).toBeTruthy()
    expect(res.json().possible_duplicates).toBeUndefined()

    const view = (await app.inject({ method: 'GET', url: `${base}/applications/${no}`, headers: { 'x-applicant-token': applicant } })).json()
    expect(view.next_step).toBe('Upload your class 12 mark sheet, photo, identity document, transfer certificate.')
    expect(view.owner_id).toBeUndefined()

    const m = multipart({ kind: 'photo' }, { name: 'me.pdf', type: 'application/pdf', data: PDF })
    const up = await app.inject({ method: 'POST', url: `${base}/applications/${no}/documents`, headers: { 'x-applicant-token': applicant, ...m.headers }, payload: m.payload })
    expect(up.statusCode).toBe(201)
    expect(up.json().checklist.find((c: { kind: string }) => c.kind === 'photo').status).toBe('uploaded')

    const sub = await post(`${base}/applications/${no}/submit`, {}, { 'x-applicant-token': applicant })
    expect(sub.json().status).toBe('submitted')
  })

  it('a mobile token works once', async () => {
    const token = await verifiedToken('9893055555')
    await post(`${base}/applications`, form(token, '9893055555'), { 'idempotency-key': randomUUID() })
    const again = await post(`${base}/applications`, { ...form(token, '9893055555'), full_name: 'Someone Else' }, { 'idempotency-key': randomUUID() })
    expect(again.json().error.code).toBe('MOBILE_NOT_VERIFIED')
  })

  it('without the right token the application looks like it does not exist', async () => {
    expect((await app.inject({ method: 'GET', url: `${base}/applications/${no}` })).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: `${base}/applications/${no}`, headers: { 'x-applicant-token': 'x'.repeat(32) } })).statusCode).toBe(404)
    // Another institution's address does not find it either.
    expect((await app.inject({ method: 'GET', url: `/api/v1/public/narmada/applications/${no}`, headers: { 'x-applicant-token': applicant } })).statusCode).toBe(404)
  })
})
