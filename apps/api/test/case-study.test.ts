import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { ownerPool } from '../src/db/pool.js'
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
    await ownerPool.query(`UPDATE fee_plan_instalment i SET paid_paise = amount_paise FROM fee_plan p WHERE p.id = i.fee_plan_id AND p.application_id = $1 AND i.seq = 1`, [a.id])
    const en = await post(registrar, `/api/v1/applications/${no}/enroll`, undefined, a.version)
    a = en.json()
    expect(a.student_no).toBe('STU-27-0034')
    expect((await get(`/api/v1/sections/${sectionB.id}/seats`)).enrolled).toBe(34)
  })
})
