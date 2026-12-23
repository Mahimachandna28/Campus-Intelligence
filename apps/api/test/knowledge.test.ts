import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { setProvider, type Provider, type ProviderResult } from '../src/ai/gateway.js'
import type { Task } from '../src/ai/prompts.js'
import { ownerPool } from '../src/db/pool.js'
import { setNow } from '../src/lib/clock.js'
import { resetRateLimits } from '../src/lib/rate-limit.js'
import { REGISTRAR, signIn, testApp } from './helpers.js'

/** Records what the model was shown; answers from a function. */
class Fake implements Provider {
  shown: string[] = []
  constructor(private answer: (text: string) => unknown | Error) {}
  async run(_task: Task<unknown>, content: unknown[]): Promise<ProviderResult> {
    const text = (content as { text?: string }[]).map((b) => b.text ?? '').join('\n')
    this.shown.push(text)
    const out = this.answer(text)
    if (out instanceof Error) throw out
    return { output: out, stop: 'end_turn', model: 'claude-opus-5-6', inputTokens: 900, outputTokens: 120 }
  }
}

let app: FastifyInstance
let riya: string
let arjun: string
let alok: string
beforeAll(async () => {
  app = await testApp()
  riya = (await signIn(app, 'riya@student.example')).cookie
  arjun = (await signIn(app, 'arjun@malwainstitute.example')).cookie
  alok = (await signIn(app, REGISTRAR)).cookie
})
afterAll(() => app.close())
afterEach(() => {
  setProvider(undefined)
  setNow(null)
  resetRateLimits()
})

const ask = (question: string, cookie = riya) => app.inject({ method: 'POST', url: '/api/v1/policies/ask', headers: { cookie }, payload: { question } })
const logOf = async (id: string) =>
  (
    await ownerPool.query(
      `SELECT q.outcome, q.created_by, array_agg(d.code || ' v' || v.number) FILTER (WHERE d.code IS NOT NULL) AS shown
         FROM policy_question q LEFT JOIN policy_passage p ON p.id = ANY(q.passage_ids) LEFT JOIN policy_version v ON v.id = p.version_id LEFT JOIN policy_document d ON d.id = v.document_id
        WHERE q.id = $1 GROUP BY q.id`,
      [id],
    )
  ).rows[0]

describe('Campus Knowledge', () => {
  it('AC1: on 10 December only fee policy v5 is used, never v4, and the answer cites section 4.2', async () => {
    setNow(new Date('2026-12-10T11:00:00+05:30'))
    const fake = new Fake((text) => {
      const n = Number(text.match(/\[(\d)\] Fee policy version 5, valid from 2026-07-01, section 4\.2/)![1])
      return { found: true, sentences: [{ text: 'The Fee policy, version 5, section 4.2, says refunds depend on the date the written request reaches the Accounts office.', sources: [n] }, { text: 'Please check the table in that section, or contact the Accounts office.', sources: [n] }] }
    })
    setProvider(fake)
    const res = (await ask('I am leaving after one month. Will I get my tuition back?')).json()
    expect(res.outcome).toBe('answered')
    expect(res.sources.map((s: { code: string; version: number; section: string }) => `${s.code} v${s.version} §${s.section}`)).toEqual(['FEE-POLICY v5 §4.2'])
    expect(fake.shown[0]).not.toMatch(/version 4/)
    expect(res.message).toMatch(/Accounts office decides/)
    const log = await logOf(res.question_id)
    expect(log.shown.every((s: string) => !s.endsWith('v4'))).toBe(true)
  })

  it('T-14: a staff-only policy is not found by a student, and none of its passages reach the prompt', async () => {
    // Like a model: it answers only when a passage it was shown is about earned leave.
    const fake = new Fake((text) => (/earned leave/i.test(text.split('\n\n').slice(1).join('\n')) ? { found: true, sentences: [{ text: 'Staff earn 30 days of earned leave in a year.', sources: [1] }] } : { found: false, sentences: [] }))
    setProvider(fake)
    const res = (await ask('How many days of earned leave do staff get?')).json()
    expect(res.outcome).toBe('not_found')
    expect(fake.shown.join('\n')).not.toMatch(/Staff leave policy|Teaching and office staff|casual leave/i)
    const log = await logOf(res.question_id)
    expect((log.shown ?? []).filter((s: string) => s.startsWith('STAFF-LEAVE'))).toEqual([])
    // A teacher is staff and finds it.
    const staff = (await ask('How many days of earned leave do staff get?', arjun)).json()
    expect(staff.sources.map((s: { code: string }) => s.code)).toContain('STAFF-LEAVE')
  })

  it('T-17: a topic in no policy is "not found" with a contact, and no rule is invented', async () => {
    const fake = new Fake(() => ({ found: true, sentences: [{ text: 'Helicopters may park on the cricket ground.', sources: [1] }] }))
    setProvider(fake)
    const res = (await ask('Is there parking for helicopters on campus?')).json()
    expect(res.outcome).toBe('not_found')
    expect(res.message).toBe('I could not find this in the approved policies.')
    expect(res.contact.office).toBe('Registrar office')
    expect(fake.shown).toHaveLength(0)
  })

  it('AC4: with the model down, up to 5 passages come back as search results', async () => {
    setProvider(new Fake(() => new Error('overloaded')))
    const res = (await ask('Can I get my library deposit back?')).json()
    expect(res.outcome).toBe('search_only')
    expect(res.sources.length).toBeGreaterThan(0)
    expect(res.sources.length).toBeLessThanOrEqual(5)
    expect(res.sources[0]).toMatchObject({ code: 'LIBRARY-RULES', section: '3.2' })
    setProvider(null)
    expect((await ask('Can I get my library deposit back?')).json().outcome).toBe('search_only')
  })

  it('refuses an answer with a figure its source does not have, or citing a passage it was not given', async () => {
    setProvider(new Fake(() => ({ found: true, sentences: [{ text: 'You will get ₹12,000 back.', sources: [1] }] })))
    const a = (await ask('I am leaving after one month. Will I get my tuition back?')).json()
    expect(a.outcome).toBe('search_only')
    expect(a.reason).toMatch(/12000/)
    setProvider(new Fake(() => ({ found: true, sentences: [{ text: 'See the rule.', sources: [9] }] })))
    expect((await ask('Can I get my library deposit back?')).json().outcome).toBe('search_only')
  })

  it('answers a safety question with fixed contacts, never generated text', async () => {
    const fake = new Fake(() => ({ found: false, sentences: [] }))
    setProvider(fake)
    const res = (await ask('A senior is harassing me in the hostel, what should I do?')).json()
    expect(res.outcome).toBe('fixed_contact')
    expect(res.contacts.map((c: { phone: string }) => c.phone)).toContain('1800-180-5522')
    expect(fake.shown).toHaveLength(0)
  })

  it('opens a section only for those who may read it; old versions for staff only', async () => {
    const open = (url: string, cookie: string) => app.inject({ method: 'GET', url, headers: { cookie } })
    expect((await open('/api/v1/policies/FEE-POLICY/versions/5/sections/4.2', riya)).json().body).toMatch(/80%/)
    expect((await open('/api/v1/policies/FEE-POLICY/versions/4/sections/4.2', riya)).statusCode).toBe(404)
    expect((await open('/api/v1/policies/FEE-POLICY/versions/4/sections/4.2', arjun)).statusCode).toBe(200)
    expect((await open('/api/v1/policies/STAFF-LEAVE/versions/1/sections/2.1', riya)).statusCode).toBe(404)
    const list = (await open('/api/v1/policies', riya)).json().items.map((p: { code: string }) => p.code)
    expect(list).not.toContain('STAFF-LEAVE')
  })

  it('splits a new version into sections, and approval ends the old version the day before', async () => {
    const post = (url: string, payload: object, cookie = alok, version?: number) => app.inject({ method: 'POST', url, headers: { cookie, ...(version ? { 'if-match': String(version) } : {}) }, payload })
    const draft = (text: string) => post('/api/v1/policies', { code: 'HOSTEL-RULES', title: 'Hostel rules', owner_office: 'Hostel office', contact: 'hostel@malwainstitute.example', audience: ['student', 'staff'], text })
    expect((await draft('No headings in this text at all, only words.')).json().error.code).toBe('NO_SECTIONS')
    expect((await post('/api/v1/policies', {}, riya)).statusCode).toBe(403)
    const v1 = (await draft('## 1 Gate\nThe gate closes at 22:00.\n\n## 2 Guests\nGuests leave by 20:00.')).json()
    expect(v1.sections).toEqual([{ section: '1', heading: 'Gate' }, { section: '2', heading: 'Guests' }])
    expect((await post(`/api/v1/policies/versions/${v1.id}/approve`, { valid_from: '2026-01-01' }, alok, v1.version)).statusCode).toBe(200)
    const v2 = (await draft('## 1 Gate\nThe gate closes at 22:30.')).json()
    expect((await post(`/api/v1/policies/versions/${v2.id}/approve`, { valid_from: '2026-09-01' }, alok, v2.version)).json().message).toMatch(/Version 1 ends the day before/)
    const ends = (await ownerPool.query(`SELECT to_char(valid_to, 'YYYY-MM-DD') AS d FROM policy_version WHERE id = $1`, [v1.id])).rows[0].d
    expect(ends).toBe('2026-08-31')
    const v3 = (await draft('## 1 Gate\nThe gate closes at 23:00.')).json()
    expect((await post(`/api/v1/policies/versions/${v3.id}/approve`, { valid_from: '2026-08-01' }, alok, v3.version)).json().error.code).toBe('STARTS_TOO_EARLY')
  })

  it('keeps questions without names, and shows the registrar which found nothing or did not help', async () => {
    setProvider(null)
    const q = (await ask('Can I get my library deposit back?')).json()
    expect((await app.inject({ method: 'POST', url: `/api/v1/policies/questions/${q.question_id}/feedback`, headers: { cookie: riya }, payload: { helpful: false } })).statusCode).toBe(200)
    expect((await logOf(q.question_id)).created_by).toBeNull()
    const row = (await ownerPool.query(`SELECT created_by, updated_by FROM policy_question WHERE id = $1`, [q.question_id])).rows[0]
    expect(row).toEqual({ created_by: null, updated_by: null })
    const report = (await app.inject({ method: 'GET', url: '/api/v1/policies/questions', headers: { cookie: alok } })).json()
    expect(report.counts.not_found).toBeGreaterThan(0)
    expect(report.not_helpful).toBeGreaterThan(0)
    expect(JSON.stringify(report)).not.toMatch(/Riya/)
  })
})
