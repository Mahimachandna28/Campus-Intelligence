import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { ownerPool } from '../src/db/pool.js'
import { match } from '../src/modules/placement/core.js'
import { REGISTRAR, signIn, testApp } from './helpers.js'

// Placement Intelligence (PRD §6.8).
let app: FastifyInstance
let vikram: string
let alok: string
let student: string
let opening: string
beforeAll(async () => {
  app = await testApp()
  vikram = (await signIn(app, 'vikram@malwainstitute.example')).cookie
  alok = (await signIn(app, REGISTRAR)).cookie
  const email = (await ownerPool.query(`SELECT email FROM app_user WHERE email LIKE '%@student.example' AND email <> 'riya@student.example'`)).rows[0].email
  student = (await signIn(app, email)).cookie
  opening = (await ownerPool.query(`SELECT id FROM job_opening WHERE title = 'Junior Database Assistant'`)).rows[0].id
})
afterAll(() => app.close())

const get = (url: string, cookie = vikram) => app.inject({ method: 'GET', url, headers: { cookie } })
const send = (method: 'POST' | 'PUT', url: string, payload: object, cookie = vikram, version?: number) =>
  app.inject({ method, url, headers: { cookie, ...(version ? { 'if-match': String(version) } : {}) }, payload })
const NEEDS = [
  { skill: 'SQL basics', weight: 4, must: true, min_level: 2 },
  { skill: 'Spreadsheet', weight: 3, must: true, min_level: 2 },
  { skill: 'Python', weight: 2, must: false, min_level: 1 },
  { skill: 'Customer communication', weight: 1, must: false, min_level: 1 },
]

describe('matching', () => {
  it('AC1: example D is 65%, with both required skills present', () => {
    const m = match(NEEDS, [
      { skill: 'SQL basics', level: 3, evidence: 'verified' },
      { skill: 'Spreadsheet', level: 4, evidence: 'verified' },
      { skill: 'Python', level: 2, evidence: 'self' },
    ])
    expect(m.score).toBe(65)
    expect(m.must_ok).toBe(true)
    expect(m.lines.map((l) => l.points)).toEqual([3, 3, 0.5, 0])
    expect(m.explanation).toMatch(/^Strong in SQL basics and Spreadsheet\. Python is stated but not verified\./)
    expect(m.summary).toBe('You have 2 of 2 required skills. To improve: Python')
  })

  it('shows a missing required skill as "not yet ready", not hidden', () => {
    const m = match(NEEDS, [{ skill: 'Spreadsheet', level: 4, evidence: 'verified' }])
    expect(m.must_ok).toBe(false)
    expect(m.explanation).toMatch(/Not yet ready: SQL basics is required/)
    expect(m.summary).toBe('You have 1 of 2 required skills. To improve: SQL basics')
  })

  it('T-19: two students with equal skills and another gender get the same match', async () => {
    const [a, b] = (await ownerPool.query(`SELECT st.id, st.organization_id FROM student st JOIN placement_consent c ON c.student_id = st.id ORDER BY st.student_no DESC LIMIT 2`)).rows
    for (const [s, g] of [[a, 'female'], [b, 'male']] as const) {
      await ownerPool.query(`UPDATE placement_profile SET gender = $2 WHERE student_id = $1`, [s.id, g])
      await ownerPool.query(`DELETE FROM student_skill WHERE student_id = $1`, [s.id])
      await ownerPool.query(`INSERT INTO student_skill (organization_id, student_id, skill, level, evidence) VALUES ($1, $2, 'SQL basics', 3, 'verified'), ($1, $2, 'Python', 2, 'self')`, [s.organization_id, s.id])
    }
    expect((await send('POST', `/api/v1/placement/openings/${opening}/rematch`, {})).statusCode).toBe(200)
    const rows = (await get(`/api/v1/placement/openings/${opening}`)).json().matches
    const sa = rows.find((r: { student_id: string }) => r.student_id === a.id)
    const sb = rows.find((r: { student_id: string }) => r.student_id === b.id)
    expect(sa.score).toBe(sb.score)
    expect(sa.explanation).toBe(sb.explanation)
    // Nothing about the person reaches the stored reasons.
    expect(JSON.stringify(sa.details)).not.toMatch(/female|male|gender/)
  })
})

describe('the officer', () => {
  it('AC2: a student without placement consent is in no list and no count', async () => {
    // The seed leaves STU-27-0029 to 0033 without consent.
    const none = (await ownerPool.query(`SELECT st.id FROM student st WHERE st.student_no BETWEEN 'STU-27-0029' AND 'STU-27-0033' AND NOT EXISTS (SELECT 1 FROM placement_consent c WHERE c.student_id = st.id)`)).rows.map((r) => r.id)
    expect(none.length).toBe(5)
    const agreed = Number((await ownerPool.query(`SELECT count(*) FROM placement_consent WHERE withdrawn_at IS NULL`)).rows[0].count)
    const o = (await get(`/api/v1/placement/openings/${opening}`)).json()
    expect(o.matches.some((m: { student_id: string }) => none.includes(m.student_id))).toBe(false)
    const listed = (await get('/api/v1/placement/openings')).json().items.find((x: { id: string }) => x.id === opening)
    expect(listed.matched).toBe(agreed)
  })

  it('AC3: removing a student from the shortlist without a reason returns 422 REASON_REQUIRED', async () => {
    const listed = (await get(`/api/v1/placement/openings/${opening}`)).json().matches.find((m: { application_status: string }) => m.application_status === 'shortlisted')
    const res = await send('POST', `/api/v1/placement/openings/${opening}/shortlist`, { student_id: listed.student_id, action: 'remove' })
    expect(res.statusCode).toBe(422)
    expect(res.json().error.code).toBe('REASON_REQUIRED')
    const ok = await send('POST', `/api/v1/placement/openings/${opening}/shortlist`, { student_id: listed.student_id, action: 'remove', reason: 'Not available for the interview dates' })
    expect(ok.statusCode).toBe(200)
    const after = (await get(`/api/v1/placement/openings/${opening}`)).json().matches.find((m: { student_id: string }) => m.student_id === listed.student_id)
    expect(after).toMatchObject({ application_status: 'applied', shortlist: 'remove', shortlist_reason: 'Not available for the interview dates' })
  })

  it('refuses a photo or age with the reason, and joins equal skill names', async () => {
    const employer = (await ownerPool.query(`SELECT id FROM employer WHERE status = 'approved' LIMIT 1`)).rows[0].id
    const base = { employer_id: employer, title: 'Data Entry Operator', place: 'Indore', positions: 2, last_date: '2027-12-31', pay_min_rupees: 180000, pay_max_rupees: 220000, programme_codes: ['DCA'] }
    const photo = await send('POST', '/api/v1/placement/openings', { ...base, photo: true, skills: [{ skill: 'Excel', weight: 3 }] })
    expect(photo.statusCode).toBe(422)
    expect(photo.json().error.code).toBe('FIELD_NOT_ALLOWED')
    expect(photo.json().error.message).toMatch(/cannot ask for a photo/)
    const dup = await send('POST', '/api/v1/placement/openings', { ...base, skills: [{ skill: 'MS Excel', weight: 3 }, { skill: 'Spreadsheet', weight: 2 }] })
    expect(dup.json().error.code).toBe('DUPLICATE_SKILL')
    const ok = await send('POST', '/api/v1/placement/openings', { ...base, skills: [{ skill: 'MS Excel', weight: 3, must: true }] })
    expect(ok.statusCode).toBe(201)
    expect(ok.json().skills.map((s: { skill: string }) => s.skill)).toEqual(['Spreadsheet'])
    const pay = await send('POST', '/api/v1/placement/openings', { ...base, pay_min_rupees: 300000, skills: [{ skill: 'Python', weight: 1 }] })
    expect(pay.statusCode).toBe(422)
  })

  it('publishes only after the registrar approves a new employer', async () => {
    const draft = (await ownerPool.query(`SELECT o.id, o.version, e.id AS employer, e.version AS ev FROM job_opening o JOIN employer e ON e.id = o.employer_id WHERE o.title = 'Billing Executive'`)).rows[0]
    expect((await send('POST', `/api/v1/placement/openings/${draft.id}/publish`, {}, vikram, draft.version)).json().error.code).toBe('EMPLOYER_NOT_APPROVED')
    expect((await send('POST', `/api/v1/placement/employers/${draft.employer}/decision`, { decision: 'approve' }, vikram, draft.ev)).statusCode).toBe(403)
    const queue = (await app.inject({ method: 'GET', url: '/api/v1/placement/employers/pending', headers: { cookie: alok } })).json().items
    expect(queue.map((e: { id: string }) => e.id)).toContain(draft.employer)
    expect((await app.inject({ method: 'GET', url: '/api/v1/placement/employers/pending', headers: { cookie: vikram } })).statusCode).toBe(403)
    expect((await send('POST', `/api/v1/placement/employers/${draft.employer}/decision`, { decision: 'approve' }, alok, draft.ev)).statusCode).toBe(200)
    const res = await send('POST', `/api/v1/placement/openings/${draft.id}/publish`, {}, vikram, draft.version)
    const agreed = Number((await ownerPool.query(`SELECT count(*) FROM placement_consent WHERE withdrawn_at IS NULL`)).rows[0].count)
    expect(res.json().message).toContain(`${agreed} students`)
  })

  it('shares the shortlist with the agreed fields only, and shows group totals without names', async () => {
    const res = (await send('POST', `/api/v1/placement/openings/${opening}/share`, {})).json()
    expect(res.csv.split('\r\n')[0]).toBe('student_no,name,programme,match_percent,skills')
    expect(res.csv).not.toMatch(/female|male|@|\+91/)
    const f = (await get(`/api/v1/placement/openings/${opening}/fairness`)).json()
    expect(f.applied).toBeGreaterThan(0)
    expect(f.by_gender.map((g: { group: string }) => g.group).sort()).toEqual(expect.arrayContaining(['female', 'male']))
    expect(JSON.stringify(f)).not.toMatch(/STU-27/)
    expect((await get(`/api/v1/placement/openings/${opening}`)).json().shares.length).toBe(1)
  })
})

describe('the student', () => {
  it('sees their own match and what is missing, and applies once', async () => {
    const me = (await get('/api/v1/placement/me', student)).json()
    const o = me.openings.find((x: { id: string }) => x.id === opening)
    expect(o.score).toBe(65)
    expect(o.summary).toBe('You have 2 of 2 required skills. To improve: Python')
    expect((await send('POST', `/api/v1/placement/openings/${opening}/apply`, {}, student)).statusCode).toBe(201)
    expect((await send('POST', `/api/v1/placement/openings/${opening}/apply`, {}, student)).json().error.code).toBe('ALREADY_APPLIED')
    expect((await get('/api/v1/placement/openings', student)).statusCode).toBe(403)
  })

  it('withdrawing consent removes them from every list at once', async () => {
    const id = (await ownerPool.query(`SELECT st.id FROM student st JOIN app_user u ON u.id = st.user_id WHERE u.email LIKE '%@student.example' AND u.email <> 'riya@student.example'`)).rows[0].id
    const before = (await get(`/api/v1/placement/openings/${opening}`)).json().matches.map((m: { student_id: string }) => m.student_id)
    expect(before).toContain(id)
    expect((await send('PUT', '/api/v1/placement/me/consent', { agree: false }, student)).statusCode).toBe(200)
    const after = (await get(`/api/v1/placement/openings/${opening}`)).json().matches.map((m: { student_id: string }) => m.student_id)
    expect(after).not.toContain(id)
    expect((await get('/api/v1/placement/me', student)).json().openings).toEqual([])
    // Agreeing again brings them back.
    expect((await send('PUT', '/api/v1/placement/me/consent', { agree: true, valid_until: '2027-06-30' }, student)).statusCode).toBe(200)
    expect((await get(`/api/v1/placement/openings/${opening}`)).json().matches.map((m: { student_id: string }) => m.student_id)).toContain(id)
  })
})
