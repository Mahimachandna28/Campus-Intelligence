import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { ownerPool } from '../src/db/pool.js'
import { ACCOUNTS, ADMIN, ADMISSIONS, FINANCE_HEAD, REGISTRAR, signIn, testApp } from './helpers.js'
import { FAKE_PDF, JPG, PDF, PNG, multipart } from './fixtures.js'

let app: FastifyInstance
let officer: string
let registrar: string
let accounts: string
let programme_id: string
let intake_id: string
let sectionA: string
let sectionTiny: string
let fee_structure_id: string

type Method = 'GET' | 'POST' | 'PATCH'
const call = (method: Method, cookie: string, url: string, payload?: object, headers: Record<string, string> = {}) =>
  app.inject({ method, url, headers: { cookie, ...headers }, ...(payload ? { payload } : {}) })
const create = (cookie: string, url: string, payload: object) => call('POST', cookie, url, payload, { 'idempotency-key': randomUUID() })
const get = (no: string, cookie = officer) => call('GET', cookie, `/api/v1/applications/${no}`).then((r) => r.json())

const RIYA = {
  intake: '2031-01',
  full_name: 'Riya Verma',
  date_of_birth: '2008-03-14',
  mobile: '98260 12310',
  address: { line1: '12 Example Nagar', city: 'Indore', state: 'Madhya Pradesh', pin_code: '452001' },
  guardian: { full_name: 'Sanjay Kumar Verma', relation: 'father', mobile: '9826012311' },
}
let mob = 9826020000
const person = (over: object = {}) => ({ ...RIYA, programme_id, mobile: String(mob++), ...over })

async function upload(no: string, kind: string, file = PDF, cookie = officer) {
  const m = multipart({ kind }, { name: `${kind}.pdf`, type: 'application/pdf', data: file })
  return app.inject({ method: 'POST', url: `/api/v1/applications/${no}/documents`, headers: { cookie, ...m.headers }, payload: m.payload })
}
const doc = async (no: string, kind: string) => (await get(no)).documents.find((d: { kind: string }) => d.kind === kind)
const act = async (no: string, path: string, cookie = officer, body?: object) => {
  const a = await get(no)
  return call('POST', cookie, `/api/v1/applications/${no}/${path}`, body, { 'if-match': String(a.version) })
}
const verify = async (no: string, kind: string, fields: object = {}) => {
  const d = await doc(no, kind)
  return call('POST', officer, `/api/v1/applications/${no}/documents/${d.id}/verify`, { fields }, { 'if-match': String(d.version) })
}

/** An application with all four documents verified and eligibility checked. */
async function eligibleApplication(over: object = {}) {
  const res = await create(officer, '/api/v1/applications', person(over))
  const no = res.json().application_no
  for (const k of ['class_12_marksheet', 'photo', 'identity', 'transfer_certificate']) await upload(no, k, k === 'photo' ? PNG : PDF)
  await act(no, 'submit')
  await verify(no, 'class_12_marksheet', { percent: 71.4, name_on_document: 'Riya Verma' })
  for (const k of ['photo', 'identity', 'transfer_certificate']) await verify(no, k)
  await act(no, 'check-eligibility')
  return no
}
const replyBy = (days = 3) => new Date(Date.now() + days * 86_400_000).toISOString()
const offer = (no: string, section = sectionA, extra: object = {}) =>
  get(no, registrar).then((a) =>
    call('POST', registrar, `/api/v1/applications/${no}/offer`, { section_id: section, reply_by: replyBy(), fee_structure_id, scholarship_code: 'ADM-MERIT', ...extra }, { 'if-match': String(a.version) }),
  )

beforeAll(async () => {
  app = await testApp()
  officer = (await signIn(app, ADMISSIONS)).cookie
  registrar = (await signIn(app, REGISTRAR)).cookie
  accounts = (await signIn(app, ACCOUNTS)).cookie
  const admin = (await signIn(app, ADMIN)).cookie
  const finance = (await signIn(app, FINANCE_HEAD)).cookie
  programme_id = (await create(registrar, '/api/v1/masters/programmes', { code: 'ADM-DCA', name: 'Admissions test DCA', department: 'Computer Applications', duration_months: 12 })).json().id
  intake_id = (await create(registrar, '/api/v1/masters/intakes', { programme_id, code: '2031-01', starts_on: '2031-01-06', applications_open_on: '2026-01-01', applications_close_on: '2030-12-31' })).json().id
  await ownerPool.query(`UPDATE intake SET status = 'open' WHERE id = $1`, [intake_id])
  sectionA = (await create(registrar, '/api/v1/masters/sections', { intake_id, code: 'ADM-A', capacity: 60 })).json().id
  sectionTiny = (await create(registrar, '/api/v1/masters/sections', { intake_id, code: 'ADM-T', capacity: 1 })).json().id
  const rule = (await create(admin, '/api/v1/masters/eligibility-rules', { programme_id, kind: 'min_class_12_percent', value: 50, source: 'Test ordinance', valid_from: '2026-01-01' })).json()
  await call('POST', registrar, `/api/v1/masters/eligibility-rules/${rule.id}/approve`, undefined, { 'if-match': '1' })
  const sch = (await create(admin, '/api/v1/masters/scholarship-rules', { code: 'ADM-MERIT', name: 'Merit', percent: 10, applies_to_head: 'tuition', source: 'Test policy', valid_from: '2026-01-01' })).json()
  await call('POST', registrar, `/api/v1/masters/scholarship-rules/${sch.id}/approve`, undefined, { 'if-match': '1' })
  const fs = (
    await create(accounts, '/api/v1/fee-structures', {
      programme_id, intake_id, name: 'Admissions test fees',
      heads: [
        { code: 'tuition', name: 'Tuition', amount: 48000 },
        { code: 'laboratory', name: 'Laboratory', amount: 9000 },
        { code: 'examination', name: 'Examination', amount: 3000 },
        { code: 'library_deposit', name: 'Library deposit', amount: 2000, refundable: true },
      ],
      instalments: [{ percent: 50, due_kind: 'at_admission' }, { percent: 25, due_kind: 'on_date', due_on: '2031-04-01' }, { percent: 25, due_kind: 'on_date', due_on: '2031-07-01' }],
    })
  ).json()
  await call('POST', finance, `/api/v1/fee-structures/${fs.id}/approve`, undefined, { 'if-match': '1' })
  fee_structure_id = fs.id
})
afterAll(() => app.close())

describe('applications (PRD §6.1, §12.3)', () => {
  it('creates a draft with a readable number and the checklist', async () => {
    const res = await create(officer, '/api/v1/applications', person())
    expect(res.statusCode).toBe(201)
    const body = res.json()
    expect(body.application_no).toMatch(/^APP-\d{4}-\d{4}$/)
    expect(body.status).toBe('draft')
    expect(body.missing_documents).toEqual(['class_12_marksheet', 'photo', 'identity', 'transfer_certificate'])
    const a = await get(body.application_no)
    expect(a.mobile).toMatch(/^\+91\d{10}$/)
    expect(a.next_action).toBe('Waiting for: Class 12 mark sheet, Photo, Identity document, Transfer certificate')
  })

  it('the same person twice is 409 POSSIBLE_DUPLICATE with the first number', async () => {
    const p = person()
    const first = (await create(officer, '/api/v1/applications', p)).json()
    const again = await create(officer, '/api/v1/applications', p)
    expect(again.statusCode).toBe(409)
    expect(again.json().error).toMatchObject({ code: 'POSSIBLE_DUPLICATE', application_no: first.application_no })
  })

  it('under 18 needs a guardian; the PIN code and a closed intake are checked', async () => {
    const minor = await create(officer, '/api/v1/applications', person({ date_of_birth: '2010-05-01', guardian: undefined }))
    expect(minor.json().error.code).toBe('GUARDIAN_REQUIRED')
    const pin = await create(officer, '/api/v1/applications', person({ address: { ...RIYA.address, pin_code: '052001' } }))
    expect(pin.statusCode).toBe(400)
    await ownerPool.query(`UPDATE intake SET status = 'closed' WHERE id = $1`, [intake_id])
    try {
      expect((await create(officer, '/api/v1/applications', person())).json().error.code).toBe('INTAKE_CLOSED')
    } finally {
      await ownerPool.query(`UPDATE intake SET status = 'open' WHERE id = $1`, [intake_id])
    }
  })

  it('accounts cannot open applications or documents', async () => {
    expect((await call('GET', accounts, '/api/v1/applications')).statusCode).toBe(403)
  })
})

describe('documents', () => {
  let no: string
  beforeAll(async () => {
    no = (await create(officer, '/api/v1/applications', person())).json().application_no
  })

  it('T-13: accounts opening a real mark sheet gets 403, and the attempt is written to history', async () => {
    const m = await upload(no, 'class_12_marksheet')
    expect(m.statusCode).toBe(201)
    const r = await call('GET', accounts, `/api/v1/applications/${no}`)
    expect(r.statusCode).toBe(403)
    const { rows } = await ownerPool.query(`SELECT after FROM audit_event WHERE action = 'access.refused' AND after->'params'->>'no' = $1`, [no])
    expect(rows[0].after).toMatchObject({ method: 'GET', route: '/api/v1/applications/:no', needs: 'application.read' })
  })

  it('refuses a file that is not really a PDF, JPG or PNG', async () => {
    const res = await upload(no, 'identity', FAKE_PDF)
    expect(res.statusCode).toBe(422)
    expect(res.json().error.code).toBe('FILE_TYPE')
  })

  it('an upload gives a short-lived link that opens the file', async () => {
    const res = await upload(no, 'photo', JPG)
    expect(res.statusCode).toBe(201)
    const file = await app.inject({ method: 'GET', url: res.json().url })
    expect(file.headers['content-type']).toBe('image/jpeg')
  })

  it('return needs a reason; a new upload replaces the returned file', async () => {
    await upload(no, 'transfer_certificate')
    await act(no, 'submit')
    const tc = await doc(no, 'transfer_certificate')
    const bad = await call('POST', officer, `/api/v1/applications/${no}/documents/${tc.id}/return`, { reason: 'no' }, { 'if-match': String(tc.version) })
    expect(bad.statusCode).toBe(400)
    const ret = await call('POST', officer, `/api/v1/applications/${no}/documents/${tc.id}/return`, { reason: 'The photo is blurred. Please scan it again.' }, { 'if-match': String(tc.version) })
    expect(ret.json().status).toBe('in_review')
    expect(ret.json().next_action).toBe('Transfer certificate returned')
    await upload(no, 'transfer_certificate')
    expect((await doc(no, 'transfer_certificate')).status).toBe('uploaded')
    const all = await ownerPool.query(`SELECT d.status FROM application_document d JOIN application a ON a.id = d.application_id WHERE a.application_no = $1 AND kind = 'transfer_certificate' ORDER BY d.created_at`, [no])
    expect(all.rows.map((r) => r.status)).toEqual(['replaced', 'uploaded'])
  })

  it('the mark sheet needs its result typed; a different name is flagged, not refused', async () => {
    await upload(no, 'class_12_marksheet')
    expect((await verify(no, 'class_12_marksheet')).json().error.fields[0].name).toBe('fields.percent')
    const ok = await verify(no, 'class_12_marksheet', { percent: 71.4, name_on_document: 'Riya S. Verma' })
    expect(ok.statusCode).toBe(200)
    expect(ok.json().name_differs).toBe(true)
    expect(ok.json().class_12_percent).toBe(71.4)
  })

  it('T-03, AC2: a returned document blocks Recommend with 422 DOCUMENT_MISSING naming it', async () => {
    // Its own application, so the test also runs alone (npm run test:p0).
    const no = (await create(officer, '/api/v1/applications', person())).json().application_no
    await upload(no, 'transfer_certificate')
    await act(no, 'submit')
    const tc = await doc(no, 'transfer_certificate')
    await call('POST', officer, `/api/v1/applications/${no}/documents/${tc.id}/return`, { reason: 'Still blurred, please rescan.' }, { 'if-match': String(tc.version) })
    const res = await act(no, 'recommend')
    expect(res.statusCode).toBe(422)
    expect(res.json().error.code).toBe('DOCUMENT_MISSING')
    expect(res.json().error.fields.map((f: { name: string }) => f.name)).toContain('transfer_certificate')
  })
})

describe('eligibility, offer and seats', () => {
  it('Riya: eligible at 71.4% against 50%, with the rule and its source', async () => {
    const no = await eligibleApplication()
    const a = await get(no)
    expect(a.status).toBe('eligible')
    expect(a.eligibility.results[0]).toMatchObject({ kind: 'min_class_12_percent', required: 50, actual: 71.4, passed: true, source: 'Test ordinance' })
    expect(a.next_action).toBe('Recommend an offer')
  })

  it('a failed rule never rejects by itself: a person confirms not_eligible', async () => {
    const no = (await create(officer, '/api/v1/applications', person())).json().application_no
    for (const k of ['class_12_marksheet', 'photo', 'identity', 'transfer_certificate']) await upload(no, k)
    await act(no, 'submit')
    await verify(no, 'class_12_marksheet', { percent: 42 })
    for (const k of ['photo', 'identity', 'transfer_certificate']) await verify(no, k)
    const checked = (await act(no, 'check-eligibility')).json()
    expect(checked.status).toBe('in_review')
    expect(checked.eligibility.outcome).toBe('rule_failed')
    expect((await act(no, 'decide', officer, { decision: 'not_eligible', reason: 'Class 12 below 50%' })).statusCode).toBe(403)
    const decided = await act(no, 'decide', registrar, { decision: 'not_eligible', reason: 'Class 12 result 42% is below the 50% minimum.' })
    expect(decided.json().status).toBe('not_eligible')
  })

  it('the registrar offers a seat; the fee plan is 57,200 in 28,600, 14,300 and 14,300', async () => {
    const no = await eligibleApplication()
    expect((await offer(no)).json().error.code).toBe('NOT_RECOMMENDED')
    await act(no, 'recommend')
    expect((await act(no, 'offer', officer, {})).statusCode).toBe(403)
    const res = await offer(no)
    expect(res.statusCode).toBe(200)
    const o = res.json()
    expect(o.status).toBe('offered')
    expect(o.section).toBe('ADM-A')
    expect(o.fee_plan.payable_paise / 100).toBe(57200)
    expect(o.fee_plan.instalments.map((i: { amount_paise: number }) => i.amount_paise / 100)).toEqual([28600, 14300, 14300])
    // A second call returns the first offer and holds no second seat.
    const again = await offer(no)
    expect(again.json().seat_hold_expires_at).toBe(o.seat_hold_expires_at)
    const seats = (await call('GET', registrar, `/api/v1/sections/${sectionA}/seats`)).json()
    expect(seats).toMatchObject({ capacity: 60, enrolled: 0, held: 1, free: 59 })
  })

  it('T-01, AC1: one free seat and two approvals at the same moment: one seat, one 409 NO_SEAT', async () => {
    const [a, b] = [await eligibleApplication(), await eligibleApplication()]
    await act(a, 'recommend')
    await act(b, 'recommend')
    const results = await Promise.all([offer(a, sectionTiny), offer(b, sectionTiny)])
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409])
    expect(results.find((r) => r.statusCode === 409)!.json().error.code).toBe('NO_SEAT')
    expect((await call('GET', registrar, `/api/v1/sections/${sectionTiny}/seats`)).json().free).toBe(0)
  })

  it('T-04, AC3: when the reply time passes without acceptance, the hold ends and a seat frees up', async () => {
    const { expireHolds } = await import('../src/modules/admissions/offers.js')
    const { withTx } = await import('../src/db/tx.js')
    const holder = (await ownerPool.query(`SELECT a.application_no, a.organization_id, h.id FROM seat_hold h JOIN application a ON a.id = h.application_id WHERE h.section_id = $1 AND h.status = 'active'`, [sectionTiny])).rows[0]
    await ownerPool.query(`UPDATE seat_hold SET expires_at = now() - interval '1 minute' WHERE id = $1`, [holder.id])
    expect((await call('GET', registrar, `/api/v1/sections/${sectionTiny}/seats`)).json().free).toBe(1)
    const sys = (await ownerPool.query(`SELECT id FROM app_user WHERE organization_id = $1 AND 'system' = ANY(roles)`, [holder.organization_id])).rows[0].id
    const n = await withTx({ organizationId: holder.organization_id, actorId: sys, requestId: 'test' }, expireHolds)
    expect(n).toBe(1)
    const a = await get(holder.application_no)
    expect(a.status).toBe('expired')
    expect(a.fee_plan).toBeNull()
  })

  it('accept, then the paid first instalment enrolls a student with a number', async () => {
    const no = await eligibleApplication()
    await act(no, 'recommend')
    await offer(no)
    expect((await act(no, 'accept')).json().status).toBe('accepted')
    expect((await act(no, 'enroll', registrar)).json().error.code).toBe('FIRST_INSTALMENT_UNPAID')
    // Campus Finance records the payment in Phase 4; here it is set directly.
    await ownerPool.query(
      `UPDATE fee_plan_instalment i SET paid_paise = amount_paise FROM fee_plan p, application a WHERE i.fee_plan_id = p.id AND p.application_id = a.id AND a.application_no = $1 AND i.seq = 1`,
      [no],
    )
    const enrolled = (await act(no, 'enroll', registrar)).json()
    expect(enrolled.status).toBe('enrolled')
    expect(enrolled.student_no).toMatch(/^STU-31-\d{4}$/)
    const seats = (await call('GET', registrar, `/api/v1/sections/${sectionA}/seats`)).json()
    expect(seats.enrolled).toBe(1)
    const evt = await ownerPool.query(`SELECT payload FROM outbox_event WHERE type = 'student_enrolled' ORDER BY id DESC LIMIT 1`)
    expect(evt.rows[0].payload.student_no).toBe(enrolled.student_no)
  })

  it('withdrawing an offer frees the seat at once', async () => {
    const no = await eligibleApplication()
    await act(no, 'recommend')
    await offer(no)
    const before = (await call('GET', registrar, `/api/v1/sections/${sectionA}/seats`)).json().held
    const w = await act(no, 'withdraw', officer, { reason: 'Joined another college' })
    expect(w.json().status).toBe('withdrawn')
    expect((await call('GET', registrar, `/api/v1/sections/${sectionA}/seats`)).json().held).toBe(before - 1)
  })
})

describe('board and enquiries', () => {
  it('the board filters by status and shows days waiting and the next action', async () => {
    const res = (await call('GET', officer, `/api/v1/applications?intake_id=${intake_id}&status=eligible`)).json()
    expect(res.items.length).toBeGreaterThan(0)
    expect(res.items[0]).toMatchObject({ status: 'eligible', waiting_days: 0, documents: { required: 4, verified: 4, returned: 0 } })
    expect((await call('GET', officer, '/api/v1/applications?colour=red')).json().error.code).toBe('UNKNOWN_FILTER')
    const sum = (await call('GET', officer, `/api/v1/applications/summary?intake_id=${intake_id}`)).json()
    expect(sum.counts.offered + sum.counts.enrolled + sum.counts.eligible).toBeGreaterThan(0)
  })

  it('an enquiry shows repeats and becomes an application owned by the same officer', async () => {
    const e = (await create(officer, '/api/v1/enquiries', { full_name: 'Riya Verma', mobile: RIYA.mobile, date_of_birth: RIYA.date_of_birth, source: 'phone', next_contact_on: '2031-01-02' })).json()
    expect(e.status).toBe('open')
    const repeat = (await create(officer, '/api/v1/enquiries', { full_name: 'Riya Verma', mobile: RIYA.mobile, source: 'walk_in' })).json()
    expect(repeat.possible_repeats.length).toBeGreaterThan(0)
    const conv = await create(officer, `/api/v1/enquiries/${e.id}/convert`, { programme_id, intake: '2031-01', date_of_birth: RIYA.date_of_birth, address: RIYA.address, guardian: RIYA.guardian })
    expect(conv.statusCode).toBe(201)
    const a = await get(conv.json().application_no)
    expect(a.owner_id).toBe((await ownerPool.query(`SELECT id FROM app_user WHERE email = $1`, [ADMISSIONS])).rows[0].id)
  })

  it('exports the admissions list as CSV', async () => {
    const res = await call('GET', officer, '/api/v1/applications/export.csv')
    expect(res.headers['content-type']).toContain('text/csv')
    expect(res.body.split('\r\n')[0]).toBe('application_no,full_name,programme,intake,status,class_12_percent,applied_on,student_no')
  })
})
