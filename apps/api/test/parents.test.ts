import { randomInt } from 'node:crypto'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { ownerPool } from '../src/db/pool.js'
import { setNow } from '../src/lib/clock.js'
import { testMail, testOutbox } from '../src/lib/mail.js'
import { deliverEvents, runOneJob } from '../src/worker/worker.js'
import { ADMISSIONS, REGISTRAR, signIn, testApp } from './helpers.js'

// The case study (PRD §6.3 D): a timetable notice for Section B's 34 students.
let app: FastifyInstance
let office: string
let registrar: string
let sanjay: string
let sectionB: string
beforeAll(async () => {
  app = await testApp()
  office = (await signIn(app, ADMISSIONS)).cookie
  registrar = (await signIn(app, REGISTRAR)).cookie
  sanjay = (await signIn(app, 'sanjay@guardian.example')).cookie
  sectionB = (await ownerPool.query(`SELECT id FROM section WHERE code = 'DCA-B'`)).rows[0].id
})
afterAll(() => app.close())
afterEach(() => {
  setNow(null)
  testMail.down = false
})

const get = (url: string, cookie = office) => app.inject({ method: 'GET', url, headers: { cookie } })
const send = (method: 'POST' | 'PUT', url: string, payload: object, cookie = office, headers: Record<string, string> = {}) => app.inject({ method, url, headers: { cookie, ...headers }, payload })
const key = () => ({ 'idempotency-key': `p-${randomInt(1e9, 9e9)}` })
// Section B, plus Riya by name: she is the 34th student once her fee is matched.
const timetableNotice = (extra: object = {}) => ({
  topic: 'timetable',
  template_code: 'TT-CHANGE-02',
  title: 'Timetable version 4 changes laboratory groups',
  audience: { section_ids: [sectionB], application_nos: ['APP-2026-0187'] },
  vars: { version: '4' },
  ...extra,
})
const riyaOnly = (title: string, extra: object = {}) => ({ topic: 'timetable', template_code: 'TT-CHANGE-02', title, audience: { application_nos: ['APP-2026-0187'] }, vars: { version: '5' }, ...extra })
/** Runs the worker's jobs; jobs kept for later become due, as if that time had come. */
async function drain() {
  for (let i = 0; i < 30; i++) {
    await ownerPool.query(`UPDATE job SET run_after = now() WHERE status = 'queued' AND kind = 'notice.deliver'`)
    if (!(await runOneJob())) break
  }
}
async function create(body: object, cookie = office) {
  const r = await send('POST', '/api/v1/notices', body, cookie, key())
  expect(r.statusCode).toBe(201)
  return r.json() as { id: string; version: number; preview: Record<string, unknown> }
}
const deliveries = async (id: string) => (await get(`/api/v1/notices/${id}`)).json().deliveries as { guardian: string; status: string; reason: string | null; to_masked: string }[]

describe('ParentConnect (CI-M3, PRD §6.3)', () => {
  it('AC1: the preview shows 29 to send and 5 not sent, with reasons; 22 in Hindi and 7 in English', async () => {
    const p = (await send('POST', '/api/v1/notices/preview', timetableNotice())).json()
    expect(p).toMatchObject({ students: 34, to_send: 29, not_sent: 5, by_language: { hi: 22, en: 7 }, needs_approval: false, missing: [] })
    expect(p.by_reason).toEqual({ 'Has not agreed to timetable messages': 3, 'Guardian link not verified': 2 })
    // The least information needed: no details, "please sign in".
    expect(p.samples.hi.body).toContain('कृपया साइन इन करें')
    expect(p.samples.en.body).toMatch(/has changed in version 4\. Please sign in/)
  })

  it('refuses to send a text with an empty placeholder', async () => {
    const n = await create({ topic: 'general', template_code: 'GEN-NOTICE-01', title: 'Holiday', audience: { section_ids: [sectionB] } })
    expect(n.preview.missing).toEqual(['title', 'message'])
    const r = await send('POST', `/api/v1/notices/${n.id}/send`, {}, office, { 'if-match': String(n.version) })
    expect(r.statusCode).toBe(422)
    expect(r.json().error.code).toBe('EMPTY_PLACEHOLDER')
  })

  it('T-10, AC2: a guardian who withdraws consent after the preview is skipped when the worker reaches them', async () => {
    setNow(new Date('2027-01-05T06:00:00Z')) // 11:30 in India
    const n = await create(timetableNotice())
    const r = await send('POST', `/api/v1/notices/${n.id}/send`, {}, office, { 'if-match': String(n.version) })
    expect(r.json().message).toBe('29 messages prepared, 5 not sent with the reason listed')
    // Riya's father turns timetable messages off in the portal before the worker runs.
    const off = await send('PUT', '/api/v1/portal/children/APP-2026-0187/consents', { topics: { timetable: false } }, sanjay)
    expect(off.json().message).toBe('Saved: timetable off')
    const before = testOutbox.length
    await drain()
    const ds = await deliveries(n.id)
    expect(ds.find((d) => d.guardian === 'Sanjay Kumar Verma')).toMatchObject({ status: 'skipped_consent', reason: 'Consent withdrawn before sending' })
    expect(ds.filter((d) => d.status === 'sent')).toHaveLength(28)
    expect(testOutbox.length - before).toBe(28)
    expect(testOutbox.some((m) => m.to === 'sanjay@guardian.example')).toBe(false)
    expect(ds.find((d) => d.status === 'sent')!.to_masked).toMatch(/^.\*\*\*\*@/)
    // The consent history only adds rows.
    const rows = (await ownerPool.query(`SELECT granted FROM guardian_consent c JOIN guardian_link l ON l.id = c.link_id JOIN guardian g ON g.id = l.guardian_id WHERE g.full_name = 'Sanjay Kumar Verma' AND c.topic = 'timetable' ORDER BY c.id`)).rows
    expect(rows.map((x) => x.granted)).toEqual([true, false])
    await send('PUT', '/api/v1/portal/children/APP-2026-0187/consents', { topics: { timetable: true } }, sanjay)
    const csv = await get(`/api/v1/notices/${n.id}/report.csv`)
    expect(csv.body).not.toContain('sanjay@guardian.example')
    expect(csv.body).toContain('s****@guardian.example')
  })

  it('keeps normal messages for 08:00 during quiet hours, and holds a fourth one in a week for the summary', async () => {
    setNow(new Date('2027-01-12T15:30:00Z')) // 21:00 in India
    const a = await create(riyaOnly('Quiet hours test'))
    await send('POST', `/api/v1/notices/${a.id}/send`, {}, office, { 'if-match': String(a.version) })
    await drain()
    expect((await deliveries(a.id))[0]).toMatchObject({ status: 'queued', reason: 'Quiet hours: leaves at 08:00' })
    const after = (await ownerPool.query(`SELECT send_after FROM delivery WHERE notice_id = $1`, [a.id])).rows[0].send_after
    expect(new Date(after).toISOString()).toBe('2027-01-13T02:30:00.000Z')
    setNow(new Date('2027-01-13T04:00:00Z')) // 09:30
    await drain()
    expect((await deliveries(a.id))[0].status).toBe('sent')
    for (const t of ['Second', 'Third', 'Fourth']) {
      const n = await create(riyaOnly(t))
      await send('POST', `/api/v1/notices/${n.id}/send`, {}, office, { 'if-match': String(n.version) })
      await drain()
      const d = (await deliveries(n.id))[0]
      expect(d.status).toBe(t === 'Fourth' ? 'held_for_summary' : 'sent')
    }
  })

  it('shows "Email delayed" and keeps the message in the portal when the provider is down', async () => {
    setNow(new Date('2027-02-02T06:00:00Z'))
    testMail.down = true
    const n = await create(riyaOnly('Provider down'))
    await send('POST', `/api/v1/notices/${n.id}/send`, {}, office, { 'if-match': String(n.version) })
    await drain()
    const d = (await deliveries(n.id))[0]
    expect(d.status).toBe('delayed')
    expect(d.reason).toMatch(/^Email delayed/)
    const portal = (await get('/api/v1/portal/children/APP-2026-0187', sanjay)).json()
    expect(portal.notices.find((x: { title: string }) => x.title === 'Provider down')).toMatchObject({ status: 'delayed' })
  })

  it('AC3: a guardian linked to Riya only gets 404 for another student', async () => {
    const me = (await get('/api/v1/portal/me', sanjay)).json()
    expect(me.children.map((c: { no: string }) => c.no)).toEqual(['APP-2026-0187'])
    const riya = await get('/api/v1/portal/children/APP-2026-0187', sanjay)
    expect(riya.statusCode).toBe(200)
    // Cards only for topics the guardian agreed to; the timetable card appears once Riya has a section.
    expect(Object.keys(riya.json().cards)).toContain('fees')
    expect((await get('/api/v1/portal/children/APP-2026-0171', sanjay)).statusCode).toBe(404)
    // Staff cannot use the portal; a guardian cannot use the office screens.
    expect((await get('/api/v1/notices', sanjay)).statusCode).toBe(403)
  })

  it('a reply becomes a conversation for the right office with a due time', async () => {
    const r = await send('POST', '/api/v1/portal/children/APP-2026-0187/replies', { message: 'Is the lab on Tuesday or Wednesday for Riya?' }, sanjay, key())
    expect(r.statusCode).toBe(201)
    expect(r.json().message).toBe('Sent to the Admissions office. They answer within two working days.')
    const too = await send('POST', '/api/v1/portal/children/APP-2026-0187/replies', { message: 'x'.repeat(1001) }, sanjay, key())
    expect(too.statusCode).toBe(400)
    const list = (await get('/api/v1/conversations')).json().items
    expect(list.find((c: { id: string }) => c.id === r.json().id)).toMatchObject({ student: 'Riya Verma', office: 'Admissions office', status: 'open' })
  })

  it('a wrong-number report stops all messages to that contact and creates a task', async () => {
    const g = (await ownerPool.query(`SELECT id FROM guardian WHERE email LIKE '%.family@example.in' ORDER BY full_name LIMIT 1`)).rows[0]
    const r = await send('POST', `/api/v1/guardians/${g.id}/block`, { reason: 'Number belongs to someone else' })
    expect(r.json().message).toMatch(/stopped/)
    const p = (await send('POST', '/api/v1/notices/preview', timetableNotice())).json()
    expect(p.by_reason['Contact blocked after a wrong-number report']).toBe(1)
    expect((await get('/api/v1/conversations')).json().items.some((c: { kind: string }) => c.kind === 'verify_contact')).toBe(true)
    await ownerPool.query(`UPDATE guardian SET status = 'active', blocked_reason = NULL WHERE id = $1`, [g.id])
  })

  it('an urgent notice needs a second person; the sender cannot approve it', async () => {
    setNow(new Date('2027-03-02T06:00:00Z'))
    const n = await create(riyaOnly('Urgent', { urgency: 'urgent' }), registrar)
    const r = await send('POST', `/api/v1/notices/${n.id}/send`, {}, registrar, { 'if-match': String(n.version) })
    expect(r.json().status).toBe('needs_approval')
    expect((await send('POST', `/api/v1/notices/${n.id}/approve`, {}, registrar)).statusCode).toBe(403)
    const m = await create(riyaOnly('Urgent from the office', { urgency: 'urgent' }))
    await send('POST', `/api/v1/notices/${m.id}/send`, {}, office, { 'if-match': String(m.version) })
    const ok = await send('POST', `/api/v1/notices/${m.id}/approve`, {}, registrar)
    expect(ok.json().message).toBe('Approved. 1 messages prepared, 0 not sent')
  })

  it('a published timetable becomes a draft notice for the affected sections only', async () => {
    const org = (await ownerPool.query(`SELECT organization_id FROM section WHERE id = $1`, [sectionB])).rows[0].organization_id
    await ownerPool.query(`INSERT INTO outbox_event (organization_id, type, aggregate_type, payload) VALUES ($1, 'timetable_published', 'timetable_version', $2)`, [
      org,
      JSON.stringify({ number: 9, previous: 8, sections: [{ id: sectionB, code: 'DCA-B' }], teacher_ids: [], changes: [] }),
    ])
    while ((await deliverEvents(100)) > 0);
    const list = (await get('/api/v1/notices')).json().items
    expect(list.find((n: { source: string }) => n.source === 'timetable_published')).toMatchObject({ title: 'Timetable version 9 changes DCA-B', status: 'draft' })
  })
})
