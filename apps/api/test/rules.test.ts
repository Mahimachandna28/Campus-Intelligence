import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { ACCOUNTS, ADMIN, FINANCE_HEAD, REGISTRAR, signIn, testApp } from './helpers.js'

let app: FastifyInstance
let admin: string
let registrar: string
let programme_id: string

const send = (method: 'POST' | 'PATCH' | 'GET', cookie: string, url: string, payload?: object, headers: object = {}) =>
  app.inject({ method, url, headers: { cookie, ...headers }, ...(payload ? { payload } : {}) })
const create = (cookie: string, path: string, body: object) => send('POST', cookie, `/api/v1/masters/${path}`, body, { 'idempotency-key': randomUUID() })

beforeAll(async () => {
  app = await testApp()
  admin = (await signIn(app, ADMIN)).cookie
  registrar = (await signIn(app, REGISTRAR)).cookie
  programme_id = (await create(registrar, 'programmes', { code: 'RULE-TST', name: 'Rule test programme', department: 'Test', duration_months: 12 })).json().id
})
afterAll(() => app.close())

describe('eligibility and scholarship rules (PRD §6.1 G)', () => {
  let ruleId: string

  it('a rule needs a source and starts as a draft', async () => {
    const none = await create(admin, 'eligibility-rules', { programme_id, kind: 'min_class_12_percent', value: 50, valid_from: '2026-07-01' })
    expect(none.statusCode).toBe(400)
    const res = await create(admin, 'eligibility-rules', { programme_id, kind: 'min_class_12_percent', value: 50, source: 'University ordinance 14', valid_from: '2026-07-01' })
    expect(res.statusCode).toBe(201)
    expect(res.json().status).toBe('draft')
    ruleId = res.json().id
  })

  it('the person who prepared it cannot approve it', async () => {
    const mine = (await create(registrar, 'eligibility-rules', { programme_id, kind: 'min_age', value: 17, source: 'Prospectus 2027', valid_from: '2026-07-01' })).json()
    const res = await send('POST', registrar, `/api/v1/masters/eligibility-rules/${mine.id}/approve`, undefined, { 'if-match': '1' })
    expect(res.statusCode).toBe(403)
    expect(res.json().error.code).toBe('SAME_PERSON')
  })

  it('the registrar approves; the approved rule is locked', async () => {
    const ok = await send('POST', registrar, `/api/v1/masters/eligibility-rules/${ruleId}/approve`, undefined, { 'if-match': '1' })
    expect(ok.statusCode).toBe(200)
    expect(ok.json().status).toBe('approved')
    const edit = await send('PATCH', admin, `/api/v1/masters/eligibility-rules/${ruleId}`, { value: 45 }, { 'if-match': '2' })
    expect(edit.statusCode).toBe(409)
    expect(edit.json().error.code).toBe('LOCKED')
  })

  it('two approved versions of one rule may not overlap in time', async () => {
    const next = (await create(admin, 'eligibility-rules', { programme_id, kind: 'min_class_12_percent', value: 45, source: 'Ordinance 14, amended', valid_from: '2027-01-01' })).json()
    const res = await send('POST', registrar, `/api/v1/masters/eligibility-rules/${next.id}/approve`, undefined, { 'if-match': '1' })
    expect(res.statusCode).toBe(409)
    expect(res.json().error.code).toBe('OVERLAP')
  })

  it('an approved scholarship applies to the fee plan; a withdrawn one does not', async () => {
    const s = (await create(admin, 'scholarship-rules', { code: 'merit-tst', name: 'Merit test', percent: 10, applies_to_head: 'tuition', source: 'Scholarship policy 2026', valid_from: '2026-07-01' })).json()
    await send('POST', registrar, `/api/v1/masters/scholarship-rules/${s.id}/approve`, undefined, { 'if-match': '1' })

    const accounts = (await signIn(app, ACCOUNTS)).cookie
    const finance = (await signIn(app, FINANCE_HEAD)).cookie
    const intake_id = (await create(registrar, 'intakes', { programme_id, code: '2027-01', starts_on: '2027-01-04', applications_open_on: '2026-10-01', applications_close_on: '2026-12-20' })).json().id
    const fs = (
      await send('POST', accounts, '/api/v1/fee-structures', {
        programme_id, intake_id, name: 'Rule test fees',
        heads: [{ code: 'tuition', name: 'Tuition', amount: 48000 }, { code: 'laboratory', name: 'Laboratory', amount: 14000 }],
        instalments: [{ percent: 50, due_kind: 'at_admission' }, { percent: 25, due_kind: 'on_date', due_on: '2027-04-01' }, { percent: 25, due_kind: 'on_date', due_on: '2027-07-01' }],
      }, { 'idempotency-key': randomUUID() })
    ).json()
    await send('POST', finance, `/api/v1/fee-structures/${fs.id}/approve`, undefined, { 'if-match': '1' })

    const plan = (await send('GET', accounts, `/api/v1/fee-structures/${fs.id}/plan?admission_date=2026-12-12&scholarship_code=MERIT-TST`)).json()
    expect(plan.payable_paise / 100).toBe(57200)
    expect(plan.instalments.map((i: { amount_paise: number }) => i.amount_paise / 100)).toEqual([28600, 14300, 14300])

    // Before the rule is valid, it does not apply.
    const early = await send('GET', accounts, `/api/v1/fee-structures/${fs.id}/plan?admission_date=2026-06-01&scholarship_code=MERIT-TST`)
    expect(early.json().error.code).toBe('NO_SUCH_SCHOLARSHIP')

    await send('POST', registrar, `/api/v1/masters/scholarship-rules/${s.id}/withdraw`, undefined, { 'if-match': '2' })
    const after = await send('GET', accounts, `/api/v1/fee-structures/${fs.id}/plan?admission_date=2026-12-12&scholarship_code=MERIT-TST`)
    expect(after.statusCode).toBe(422)
  })
})
