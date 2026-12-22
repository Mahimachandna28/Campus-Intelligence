import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { ACCOUNTS, ADMISSIONS, REGISTRAR, signIn, testApp } from './helpers.js'

// The seeded master data reproduces the PRD case study (§3, T-02).
let app: FastifyInstance
let registrar: string
beforeAll(async () => {
  app = await testApp()
  registrar = (await signIn(app, REGISTRAR)).cookie
})
afterAll(() => app.close())
const get = (url: string, cookie = registrar) => app.inject({ method: 'GET', url, headers: { cookie } }).then((r) => r.json())

describe('seeded case study: DCA January 2027', () => {
  it('Riya’s fee plan from the approved structure and MERIT-10', async () => {
    const accounts = (await signIn(app, ACCOUNTS)).cookie
    const dca = (await get('/api/v1/masters/programmes?q=DCA')).items.find((p: { code: string }) => p.code === 'DCA')
    const fs = (await get(`/api/v1/fee-structures?programme_id=${dca.id}&status=approved`, accounts)).items[0]
    expect(fs.total_paise / 100).toBe(62000)
    const plan = await get(`/api/v1/fee-structures/${fs.id}/plan?admission_date=2026-12-12&scholarship_code=MERIT-10`, accounts)
    expect(plan.payable_paise / 100).toBe(57200)
    expect(plan.instalments.map((i: { due: string; amount_paise: number }) => [i.due, i.amount_paise / 100])).toEqual([
      ['2026-12-12', 28600],
      ['2027-04-01', 14300],
      ['2027-07-01', 14300],
    ])
  })

  it('Lab 2 has 30 seats, and the Database laboratory is a 2-hour lab block', async () => {
    const lab2 = (await get('/api/v1/masters/rooms?q=LAB-2')).items[0]
    expect([lab2.name, lab2.capacity, lab2.type]).toEqual(['Lab 2', 30, 'laboratory'])
    const dbl = (await get('/api/v1/masters/courses?q=DCA-DBL')).items[0]
    expect([dbl.hours_per_week, dbl.block_hours, dbl.room_type]).toEqual([2, 2, 'laboratory'])
  })

  it('Kulkarni and Arjun may teach the Database laboratory; Leena may not', async () => {
    const dbl = (await get('/api/v1/masters/courses?q=DCA-DBL')).items[0]
    const quals = (await get(`/api/v1/masters/teacher-qualifications?course_id=${dbl.id}`)).items
    const teachers = (await get('/api/v1/masters/teachers')).items
    const names = quals.map((q: { teacher_id: string }) => teachers.find((t: { id: string }) => t.id === q.teacher_id).full_name).sort()
    expect(names).toEqual(['Arjun Rao', 'Dr. Neha Kulkarni'])
  })

  it('a 5-day week of 6 slots', async () => {
    expect((await get('/api/v1/masters/time-slots?page_size=100')).items.filter((s: { day: number }) => s.day <= 5)).toHaveLength(30)
  })
})

describe('seeded case study: Riya Verma, APP-2026-0187 (PRD §3.2, §6.1 D)', () => {
  const post = (cookie: string, url: string, payload: object | undefined, version: number) =>
    app.inject({ method: 'POST', url, headers: { cookie, 'if-match': String(version) }, ...(payload ? { payload } : {}) })

  it('documents verified, eligible, offered in DCA-B with 3 free seats, enrolled as STU-27-0034 with 34 in the section', async () => {
    const officer = (await signIn(app, ADMISSIONS)).cookie
    const no = 'APP-2026-0187'
    let a = await get(`/api/v1/applications/${no}`, officer)
    expect(a.next_action).toBe('Verify 1 document')
    const tc = a.documents.find((d: { kind: string }) => d.kind === 'transfer_certificate')
    a = (await post(officer, `/api/v1/applications/${no}/documents/${tc.id}/verify`, { fields: {} }, tc.version)).json()
    a = (await post(officer, `/api/v1/applications/${no}/check-eligibility`, undefined, a.version)).json()
    expect(a.status).toBe('eligible')
    expect(a.eligibility.results.map((r: { explanation: string }) => r.explanation)).toContain('Class 12: 71.4%, minimum 50%.')
    a = (await post(officer, `/api/v1/applications/${no}/recommend`, undefined, a.version)).json()

    const sectionB = (await get('/api/v1/masters/sections')).items.find((s: { code: string }) => s.code === 'DCA-B')
    expect(await get(`/api/v1/sections/${sectionB.id}/seats`)).toMatchObject({ capacity: 40, enrolled: 33, held: 4, free: 3 })

    const fs = (await get(`/api/v1/fee-structures?programme_id=${a.programme_id}&status=approved`, (await signIn(app, ACCOUNTS)).cookie)).items[0]
    const replyBy = new Date(Date.now() + 2 * 86_400_000).toISOString()
    const o = (await post(registrar, `/api/v1/applications/${no}/offer`, { section_id: sectionB.id, reply_by: replyBy, fee_structure_id: fs.id, scholarship_code: 'MERIT-10' }, a.version)).json()
    expect(o.section).toBe('DCA-B')
    expect([o.fee_plan.total_paise, o.fee_plan.scholarship_paise, o.fee_plan.payable_paise].map((p: number) => p / 100)).toEqual([62000, 4800, 57200])
    expect((await get(`/api/v1/sections/${sectionB.id}/seats`)).free).toBe(2)

    a = (await post(officer, `/api/v1/applications/${no}/accept`, undefined, o.application.version)).json()
    expect(a.status).toBe('accepted')

    // PRD §3.3: ₹28,600 by UPI from "SANJAY K VERMA", no reference. Scored, not decided.
    const farida = (await signIn(app, ACCOUNTS)).cookie
    const line = (await get('/api/v1/payments?status=queued&q=SANJAY', farida)).items[0]
    expect(line).toMatchObject({ amount_paise: 2860000, status: 'queued', payer_name: 'SANJAY K VERMA' })
    const c = await get(`/api/v1/payments/${line.id}/candidates?limit=20`, farida)
    expect(c.formula).toBe('match-1.2')
    // Other tests add applicants of their own, so each of the three is checked by name.
    const of = (n: string) => c.candidates.find((x: { name: string; application_no: string }) => x.name === n && ['APP-2026-0187', 'APP-2026-0171', 'APP-2026-0190'].includes(x.application_no))
    expect(c.candidates[0]).toMatchObject({ name: 'Riya Verma', score: 68, reasons: { amount: 40, reference: 0, name: 18, date: 10 } })
    expect(of('Rahul Verma')).toMatchObject({ score: 59, reasons: { amount: 40, reference: 0, name: 9, date: 10 } })
    expect(line.status).toBe('queued')
    expect(of('Kavita Jain')).toMatchObject({ score: 50, reasons: { amount: 40, reference: 0, name: 0, date: 10 } })
    expect(c.candidates[0].contact.guardian_mobile).toBe('+919826012311')

    // AC4: more than the payment is refused.
    const riyaFirst = c.candidates[0].instalment_id
    const allocate = (payload: object, key: string) =>
      app.inject({ method: 'POST', url: `/api/v1/payments/${line.id}/allocations`, headers: { cookie: farida, 'idempotency-key': key }, payload })
    const over = await allocate({ allocations: [{ instalment_id: riyaFirst, amount: 28600 }, { application_no: 'APP-2026-0171', amount: 100, as: 'credit' }] }, 'case-over-1')
    expect(over.statusCode).toBe(422)
    expect(over.json().error.code).toBe('OVER_ALLOCATED')

    // Farida calls the guardian; the last four digits of the UPI reference agree. She approves.
    const ok = await allocate({ allocations: [{ instalment_id: riyaFirst, amount: 28600 }], note: 'Called registered number, last 4 digits agree' }, 'case-match-1')
    expect(ok.statusCode).toBe(201)
    expect(ok.json()).toMatchObject({ status: 'receipted', receipts: [{ application_no: no }], events: expect.arrayContaining(['first_instalment_paid']) })
    // The seeded receipts end at RCT-…-1128, so Riya's is 1129 on a fresh database
    // (here other test files take numbers at the same time).
    const rct = ok.json().receipts[0].receipt_no
    const year = rct.slice(4, 8)
    expect(rct).toMatch(/^RCT-\d{4}-\d{4}$/)
    expect(Number(rct.slice(9))).toBeGreaterThanOrEqual(1129)
    expect((await get(`/api/v1/receipts/RCT-${year}-1128`, farida)).status).toBe('issued')
    const ledger = await get(`/api/v1/ledgers/${no}`, farida)
    expect([ledger.totals.paid_paise, ledger.totals.due_paise].map((p: number) => p / 100)).toEqual([28600, 28600])

    // Admissions waits for first_instalment_paid, then enrols her.
    const { deliverEvents } = await import('../src/worker/worker.js')
    while ((await deliverEvents(100)) > 0);
    a = await get(`/api/v1/applications/${no}`)
    expect((await get(`/api/v1/sections/${sectionB.id}/seats`)).enrolled).toBe(34)
  })
})
