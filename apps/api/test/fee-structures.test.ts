import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { ownerPool } from '../src/db/pool.js'
import { ACCOUNTS, FINANCE_HEAD, REGISTRAR, signIn, testApp } from './helpers.js'

let app: FastifyInstance
let accounts: string
let finance: string
let programme_id: string
let intake_id: string

const send = (method: 'POST' | 'PUT' | 'GET', cookie: string, url: string, payload?: object, headers: object = {}) =>
  app.inject({ method, url, headers: { cookie, ...headers }, ...(payload ? { payload } : {}) })

// PRD §3.2: the DCA fee structure, in rupees.
const DCA = {
  name: 'DCA January 2027',
  source: 'Fee committee minutes, 2 November 2026',
  heads: [
    { code: 'tuition', name: 'Tuition', amount: 48000 },
    { code: 'laboratory', name: 'Laboratory', amount: 9000 },
    { code: 'examination', name: 'Examination', amount: 3000 },
    { code: 'library_deposit', name: 'Library deposit', amount: 2000, refundable: true },
  ],
  instalments: [
    { percent: 50, due_kind: 'at_admission' },
    { percent: 25, due_kind: 'on_date', due_on: '2027-04-01' },
    { percent: 25, due_kind: 'on_date', due_on: '2027-07-01' },
  ],
}

beforeAll(async () => {
  app = await testApp()
  accounts = (await signIn(app, ACCOUNTS)).cookie
  finance = (await signIn(app, FINANCE_HEAD)).cookie
  const registrar = (await signIn(app, REGISTRAR)).cookie
  const p = await send('POST', registrar, '/api/v1/masters/programmes', { code: 'FEE-TST', name: 'Fee test programme', department: 'Test', duration_months: 12 }, { 'idempotency-key': randomUUID() })
  programme_id = p.json().id
  const i = await send('POST', registrar, '/api/v1/masters/intakes', { programme_id, code: '2027-01', starts_on: '2027-01-04', applications_open_on: '2026-10-01', applications_close_on: '2026-12-20' }, { 'idempotency-key': randomUUID() })
  intake_id = i.json().id
})
afterAll(() => app.close())

const create = (cookie: string, body: object) => send('POST', cookie, '/api/v1/fee-structures', { programme_id, intake_id, ...body }, { 'idempotency-key': randomUUID() })

describe('fee structures (PRD §6.4)', () => {
  let sid: string

  it('accounts prepare a draft; heads are stored in paise', async () => {
    const res = await create(accounts, DCA)
    expect(res.statusCode).toBe(201)
    const s = res.json()
    expect(s.status).toBe('draft')
    expect(s.total_paise).toBe(6_200_000)
    expect(s.heads.find((h: { code: string }) => h.code === 'library_deposit').refundable).toBe(true)
    sid = s.id
  })

  it('a schedule that is not 100% is refused with a reason', async () => {
    const res = await create(accounts, { ...DCA, instalments: DCA.instalments.slice(0, 2) })
    expect(res.statusCode).toBe(422)
    expect(res.json().error.message).toContain('75%')
  })

  it('a dated instalment needs a date', async () => {
    const res = await create(accounts, { ...DCA, instalments: [{ percent: 100, due_kind: 'on_date' }] })
    expect(res.json().error.fields[0].name).toBe('instalments.0.due_on')
  })

  it('the finance head cannot prepare one, and accounts cannot approve', async () => {
    expect((await create(finance, DCA)).statusCode).toBe(403)
    expect((await send('POST', accounts, `/api/v1/fee-structures/${sid}/approve`, undefined, { 'if-match': '1' })).statusCode).toBe(403)
  })

  it('the person who prepared it cannot approve it, even holding both roles', async () => {
    await ownerPool.query(`UPDATE app_user SET roles = array_append(roles, 'finance_head') WHERE email = $1`, [ACCOUNTS])
    try {
      const both = (await signIn(app, ACCOUNTS)).cookie
      const res = await send('POST', both, `/api/v1/fee-structures/${sid}/approve`, undefined, { 'if-match': '1' })
      expect(res.statusCode).toBe(403)
      expect(res.json().error.code).toBe('SAME_PERSON')
    } finally {
      await ownerPool.query(`UPDATE app_user SET roles = array_remove(roles, 'finance_head') WHERE email = $1`, [ACCOUNTS])
    }
  })

  it('accounts may correct a draft with the current version', async () => {
    const res = await send('PUT', accounts, `/api/v1/fee-structures/${sid}`, { ...DCA, name: 'DCA January 2027 (v2)' }, { 'if-match': '1' })
    expect(res.statusCode).toBe(200)
    expect(res.json().version).toBe(2)
  })

  it('the finance head approves; it is then frozen', async () => {
    const res = await send('POST', finance, `/api/v1/fee-structures/${sid}/approve`, undefined, { 'if-match': '2' })
    expect(res.statusCode).toBe(200)
    expect(res.json().status).toBe('approved')
    const edit = await send('PUT', accounts, `/api/v1/fee-structures/${sid}`, DCA, { 'if-match': '3' })
    expect(edit.statusCode).toBe(409)
    expect(edit.json().error.code).toBe('NOT_DRAFT')
  })

  it('approving a newer structure retires the older one', async () => {
    const next = (await create(accounts, { ...DCA, name: 'DCA January 2027 (revised)' })).json()
    await send('POST', finance, `/api/v1/fee-structures/${next.id}/approve`, undefined, { 'if-match': '1' })
    const old = (await send('GET', accounts, `/api/v1/fee-structures/${sid}`)).json()
    expect(old.status).toBe('retired')
    const approved = (await send('GET', accounts, `/api/v1/fee-structures?intake_id=${intake_id}&status=approved`)).json()
    expect(approved.items.map((s: { id: string }) => s.id)).toEqual([next.id])
  })

  it('the plan for an admission date follows the schedule', async () => {
    const res = await send('GET', accounts, `/api/v1/fee-structures/${sid}/plan?admission_date=2026-12-12`)
    expect(res.statusCode).toBe(200)
    expect(res.json().instalments.map((i: { amount_paise: number }) => i.amount_paise / 100)).toEqual([31000, 15500, 15500])
  })

  it('the live preview computes Riya’s plan without saving anything', async () => {
    const res = await send('POST', accounts, '/api/v1/fee-plans/preview', { heads: DCA.heads, instalments: DCA.instalments, scholarship_percent: 10, admission_date: '2026-12-12' })
    expect(res.statusCode).toBe(200)
    const p = res.json()
    expect([p.total_paise, p.scholarship_paise, p.payable_paise].map((n: number) => n / 100)).toEqual([62000, 4800, 57200])
    expect(p.instalments.map((i: { amount_paise: number }) => i.amount_paise / 100)).toEqual([28600, 14300, 14300])
  })
})
