import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { ADMIN, REGISTRAR, signIn, testApp } from './helpers.js'

let app: FastifyInstance
let cookie: string
let adminId: string
beforeAll(async () => {
  app = await testApp()
  const s = await signIn(app, ADMIN)
  cookie = s.cookie
  adminId = s.body.user.id
})
afterAll(() => app.close())

const invite = (key: string | undefined, email: string, roles = ['teacher']) =>
  app.inject({
    method: 'POST',
    url: '/api/v1/admin/users',
    headers: { cookie, ...(key ? { 'idempotency-key': key } : {}) },
    payload: { email, full_name: 'Leena D’Souza', roles, department: 'Computer Applications' },
  })

describe('safe retries with Idempotency-Key (PRD §12.1)', () => {
  it('requires the header', async () => {
    const res = await invite(undefined, 'leena0@malwainstitute.example')
    expect(res.statusCode).toBe(400)
    expect(res.json().error.code).toBe('IDEMPOTENCY_KEY_REQUIRED')
  })

  it('repeating the same key and body returns the first result and creates nothing new', async () => {
    const a = await invite('invite-leena-0001', 'leena@malwainstitute.example')
    const b = await invite('invite-leena-0001', 'leena@malwainstitute.example')
    expect(a.statusCode).toBe(201)
    expect(b.statusCode).toBe(201)
    expect(b.headers['idempotent-replayed']).toBe('true')
    expect(b.json().id).toBe(a.json().id)
  })

  it('the same key with a different body returns 422', async () => {
    const res = await invite('invite-leena-0001', 'someone.else@malwainstitute.example')
    expect(res.statusCode).toBe(422)
    expect(res.json().error.code).toBe('IDEMPOTENCY_KEY_REUSED')
  })

  it('a new key for an existing email is a conflict', async () => {
    const res = await invite('invite-leena-0002', 'leena@malwainstitute.example')
    expect(res.statusCode).toBe(409)
    expect(res.json().error.code).toBe('EMAIL_TAKEN')
  })
})

describe('conflicting edits with If-Match (PRD §11.2)', () => {
  it('the second save with an old version gets 409 and the newer version', async () => {
    const created = await invite('invite-arnav-0001', 'arnav@malwainstitute.example')
    const { id, version } = created.json()
    const patch = (v: string | undefined, payload: object) =>
      app.inject({ method: 'PATCH', url: `/api/v1/admin/users/${id}`, headers: { cookie, ...(v ? { 'if-match': v } : {}) }, payload })

    expect((await patch(undefined, { department: 'Electronics' })).statusCode).toBe(428)
    const first = await patch(String(version), { department: 'Electronics' })
    expect(first.statusCode).toBe(200)
    expect(first.json().version).toBe(version + 1)
    const second = await patch(String(version), { department: 'Mechanical' })
    expect(second.statusCode).toBe(409)
    expect(second.json().error).toMatchObject({ code: 'VERSION_CHANGED', current_version: version + 1 })
  })

  it('a person cannot change their own role', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/users/${adminId}`,
      headers: { cookie, 'if-match': '1' },
      payload: { roles: ['registrar'] },
    })
    expect(res.statusCode).toBe(422)
    expect(res.json().error.code).toBe('SELF_CHANGE')
  })

  it('disabling a user signs them out and writes the change to history', async () => {
    const reg = await signIn(app, REGISTRAR)
    const list = await app.inject({ url: '/api/v1/admin/users?q=Trivedi', headers: { cookie } })
    const u = list.json().items[0]
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/users/${u.id}`,
      headers: { cookie, 'if-match': String(u.version) },
      payload: { status: 'disabled' },
    })
    expect(res.statusCode).toBe(200)
    expect((await app.inject({ url: '/api/v1/me', headers: { cookie: reg.cookie } })).statusCode).toBe(401)

    const hist = await app.inject({ url: `/api/v1/admin/audit-events?object_id=${u.id}`, headers: { cookie } })
    // Only the changed field is recorded: no other columns, never a password hash.
    expect(hist.json().items[0]).toMatchObject({ action: 'user.disable', actor_name: 'P. Nair' })
    expect(hist.json().items[0].before).toEqual({ status: 'active' })
    expect(hist.json().items[0].after).toEqual({ status: 'disabled' })
    expect(Object.keys(res.json())).not.toContain('password_hash')

    // Put the registrar back for other tests.
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/users/${u.id}`,
      headers: { cookie, 'if-match': String(res.json().version) },
      payload: { status: 'active' },
    })
  })
})

describe('lists (PRD §12.1)', () => {
  it('rejects unknown filters with 400', async () => {
    const res = await app.inject({ url: '/api/v1/admin/users?colour=red', headers: { cookie } })
    expect(res.statusCode).toBe(400)
    expect(res.json().error.code).toBe('UNKNOWN_FILTER')
  })

  it('pages with a cursor without repeating or skipping rows', async () => {
    const all = (await app.inject({ url: '/api/v1/admin/users?page_size=100', headers: { cookie } })).json().items
    const seen: string[] = []
    let cursor: string | null = null
    do {
      const url: string = `/api/v1/admin/users?page_size=3${cursor ? `&cursor=${cursor}` : ''}`
      const body: { items: { id: string }[]; next_cursor: string | null } = (await app.inject({ url, headers: { cookie } })).json()
      seen.push(...body.items.map((u) => u.id))
      cursor = body.next_cursor
    } while (cursor)
    expect(seen).toEqual(all.map((u: { id: string }) => u.id))
  })

  it('caps the page size at 100', async () => {
    expect((await app.inject({ url: '/api/v1/admin/users?page_size=500', headers: { cookie } })).statusCode).toBe(400)
  })
})
