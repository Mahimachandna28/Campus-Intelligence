import { randomInt } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { ownerPool } from '../src/db/pool.js'
import { testMail, testOutbox } from '../src/lib/mail.js'
import { deliverEvents } from '../src/worker/worker.js'
import { ACCOUNTS, ADMIN, ADMISSIONS, FINANCE_HEAD, REGISTRAR, signIn, testApp } from './helpers.js'

let app: FastifyInstance
beforeAll(async () => {
  app = await testApp()
})
afterAll(() => app.close())

const get = (url: string, cookie: string) => app.inject({ method: 'GET', url, headers: { cookie } })
const post = (url: string, payload: object, cookie?: string, headers: Record<string, string> = {}) => app.inject({ method: 'POST', url, headers: { ...(cookie ? { cookie } : {}), ...headers }, payload })
type Overview = {
  pipeline?: { stage: string; count: number }[]
  stuck: { id: string; office: string; days: number; next: string }[]
  approvals: { id: string; kind: string; title: string; detail: string; own: boolean; decide?: { path: string; version: number | null; reject: boolean } }[]
  reports: Record<string, Record<string, number>>
}

describe('Registrar overview (CI-S1)', () => {
  it('counts the real pipeline and lists what is stuck, longest first', async () => {
    const { cookie } = await signIn(app, REGISTRAR)
    const o: Overview = (await get('/api/v1/overview', cookie)).json()
    const stages = Object.fromEntries(o.pipeline!.map((p) => [p.stage, p.count]))
    const db = Object.fromEntries((await ownerPool.query(`SELECT status, count(*)::int AS n FROM application GROUP BY status`)).rows.map((r) => [r.status, r.n]))
    expect(stages.Enrolled).toBe(db.enrolled)
    expect(stages.Documents).toBe(db.in_review)
    expect(o.stuck.find((s) => s.id === 'APP-2026-0139')).toMatchObject({ office: 'Admissions', days: 5, next: '1 document returned, waiting for a new copy' })
    expect(o.stuck.map((s) => s.days)).toEqual([...o.stuck.map((s) => s.days)].sort((a, b) => b - a))
    // Recommended offers wait for the registrar; they open the application, since an offer needs a section and fee plan.
    const offers = o.approvals.filter((a) => a.kind === 'Offer')
    expect(offers.length).toBeGreaterThan(0)
    expect(offers.every((a) => !a.decide)).toBe(true)
    expect(o.reports.admissions.enrolled).toBe(db.enrolled)
  })

  it('shows each office only its own parts', async () => {
    const accounts: Overview = (await get('/api/v1/overview', (await signIn(app, ACCOUNTS)).cookie)).json()
    expect(accounts.pipeline).toBeUndefined()
    expect(accounts.stuck.some((s) => s.office === 'Accounts' && /score|No likely/.test(s.next))).toBe(true)
    expect(accounts.stuck.some((s) => s.office === 'Admissions')).toBe(false)
    expect(accounts.reports.collection.receipts).toBeGreaterThan(0)
    const admissions: Overview = (await get('/api/v1/overview', (await signIn(app, ADMISSIONS)).cookie)).json()
    expect(admissions.reports.collection).toBeUndefined()
    expect(admissions.approvals.some((a) => a.kind === 'Offer')).toBe(false)
  })

  it('decides from the overview with the same rules as the full screen: never one’s own request', async () => {
    const accounts = (await signIn(app, ACCOUNTS)).cookie
    const pay = (await ownerPool.query(`SELECT a.application_no FROM receipt r JOIN application a ON a.id = r.application_id WHERE r.status = 'issued' LIMIT 1`)).rows[0]
    const fp = (await ownerPool.query(`SELECT i.id FROM fee_plan_instalment i JOIN fee_plan f ON f.id = i.fee_plan_id JOIN application a ON a.id = f.application_id WHERE a.application_no = $1 AND i.paid_paise < i.amount_paise ORDER BY i.seq LIMIT 1`, [pay.application_no])).rows[0]
    const ask = await post('/api/v1/waivers', { instalment_id: fp.id, amount: 500, reason: 'Late fee waived after flood in the village' }, accounts, { 'idempotency-key': `o-${randomInt(1e9, 9e9)}` })
    expect(ask.statusCode).toBe(201)
    const mine: Overview = (await get('/api/v1/overview', accounts)).json()
    const w = mine.approvals.find((a) => a.kind === 'Waiver')!
    expect(w.own).toBe(true)
    expect(w.decide).toBeUndefined()
    const head = (await signIn(app, FINANCE_HEAD)).cookie
    const theirs: Overview = (await get('/api/v1/overview', head)).json()
    const item = theirs.approvals.find((a) => a.kind === 'Waiver')!
    expect(item.decide).toMatchObject({ reject: true })
    const ok = await post(`/api/v1${item.decide!.path}`, { decision: 'approve' }, head, { 'if-match': String(item.decide!.version) })
    expect(ok.statusCode).toBe(200)
    expect(((await get('/api/v1/overview', head)).json() as Overview).approvals.some((a) => a.id === item.id)).toBe(false)
  })

  it('is closed to guardians', async () => {
    expect((await get('/api/v1/overview', (await signIn(app, 'sanjay@guardian.example')).cookie)).statusCode).toBe(403)
  })
})

describe('Admin (CI-S8)', () => {
  it('an invited person sets a password once from the e-mailed link, and access ends on the given date', async () => {
    const admin = (await signIn(app, ADMIN)).cookie
    const email = `p.nair.${randomInt(1e6, 9e6)}@malwainstitute.example`
    const r = await post('/api/v1/admin/users', { email, full_name: 'P. Nair', roles: ['accounts_officer'], valid_until: '2027-01-31T18:29:59Z' }, admin, { 'idempotency-key': `i-${randomInt(1e9, 9e9)}` })
    expect(r.statusCode).toBe(201)
    testMail.down = false
    while ((await deliverEvents(100)) > 0);
    const mail = testOutbox.find((m) => m.to === email)!
    expect(mail.text).toContain('Your access ends on 31 January 2027')
    const token = mail.text.match(/\/accept\/([A-Za-z0-9_-]+)/)![1]
    expect((await get(`/api/v1/invitations/${token}`, '')).json()).toMatchObject({ full_name: 'P. Nair', email })
    // Before accepting, the account cannot sign in.
    expect((await post('/api/v1/auth/login', { email, password: 'correct horse battery' })).statusCode).toBe(401)
    expect((await post(`/api/v1/invitations/${token}`, { password: 'short' })).statusCode).toBe(400)
    const ok = await post(`/api/v1/invitations/${token}`, { password: 'correct horse battery' })
    expect(ok.json().message).toBe(`Welcome, P. Nair. Sign in with ${email} and your new password.`)
    expect((await post(`/api/v1/invitations/${token}`, { password: 'another long password' })).statusCode).toBe(404)
    const login = await post('/api/v1/auth/login', { email, password: 'correct horse battery' })
    expect(login.statusCode).toBe(200)
    // The stored token is a hash, never the link itself.
    const stored = (await ownerPool.query(`SELECT token_hash FROM user_invitation i JOIN app_user u ON u.id = i.user_id WHERE u.email = $1`, [email])).rows[0].token_hash
    expect(stored).not.toBe(token)
  })

  it('a wrong or made-up link is 404', async () => {
    expect((await get(`/api/v1/invitations/${'x'.repeat(43)}`, '')).statusCode).toBe(404)
  })

  it('exports the audit search as CSV, and the export is itself recorded', async () => {
    const { cookie } = await signIn(app, REGISTRAR)
    const r = await get('/api/v1/admin/audit-events.csv?action=user', cookie)
    expect(r.statusCode).toBe(200)
    expect(r.body.split(/\r?\n/)[0]).toBe('occurred_at,actor,action,object_type,object_id,request_id')
    expect(r.body).toContain('user.invite')
    const logged = (await ownerPool.query(`SELECT after FROM audit_event WHERE action = 'export.audit' ORDER BY occurred_at DESC LIMIT 1`)).rows[0]
    expect(logged.after.filters).toEqual({ action: 'user' })
    expect((await get('/api/v1/admin/audit-events.csv', (await signIn(app, ADMISSIONS)).cookie)).statusCode).toBe(403)
  })
})
