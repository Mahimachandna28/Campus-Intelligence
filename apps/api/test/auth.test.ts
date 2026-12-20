import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { ADMISSIONS, signIn, testApp } from './helpers.js'

let app: FastifyInstance
beforeAll(async () => {
  app = await testApp()
})
afterAll(() => app.close())

const login = (email: string, password: string) => app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email, password } })

describe('sign-in (PRD §12.2)', () => {
  it('returns the user, organization and expiry, and sets a secure cookie', async () => {
    const res = await login(ADMISSIONS, 'campus-demo-2026')
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.user).toMatchObject({ name: 'Ritu Saxena', roles: ['admissions_officer'] })
    expect(body.organization.name).toBe('Malwa Institute of Technology and Skills')
    const c = res.cookies.find((c) => c.name === 'ci_session')!
    expect(c.httpOnly).toBe(true)
    expect(c.sameSite).toBe('Strict')
    // Session expiry after 10 hours.
    const hours = (new Date(body.expires_at).getTime() - Date.now()) / 3600_000
    expect(hours).toBeGreaterThan(9.9)
    expect(hours).toBeLessThanOrEqual(10)
  })

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const a = await login(ADMISSIONS, 'wrong')
    const b = await login('nobody@example.org', 'wrong')
    expect(a.statusCode).toBe(401)
    expect(b.statusCode).toBe(401)
    expect(a.json().error.code).toBe('INVALID_LOGIN')
    expect(a.json().error.message).toBe(b.json().error.message)
  })

  it('locks the email for 15 minutes after five failures, even with the right password', async () => {
    const email = 'manoj@malwainstitute.example'
    for (let i = 0; i < 5; i++) expect((await login(email, 'wrong')).statusCode).toBe(401)
    const res = await login(email, 'campus-demo-2026')
    expect(res.statusCode).toBe(423)
    expect(res.json().error.code).toBe('LOGIN_LOCKED')
  })

  it('/me returns roles and permissions; logout ends the session', async () => {
    const { cookie } = await signIn(app, ADMISSIONS)
    const me = await app.inject({ url: '/api/v1/me', headers: { cookie } })
    expect(me.statusCode).toBe(200)
    expect(me.json().permissions).toContain('document.verify')
    expect(me.json().permissions).not.toContain('offer.approve')

    const out = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { cookie } })
    expect(out.statusCode).toBe(204)
    expect((await app.inject({ url: '/api/v1/me', headers: { cookie } })).statusCode).toBe(401)
  })

  it('refuses a sign-in request from another website', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: 'https://evil.example' },
      payload: { email: ADMISSIONS, password: 'campus-demo-2026' },
    })
    expect(res.statusCode).toBe(403)
  })

  it('every error has the standard shape with a request id', async () => {
    const res = await app.inject({ url: '/api/v1/does-not-exist' })
    expect(res.statusCode).toBe(404)
    expect(res.json().error).toMatchObject({ code: 'NOT_FOUND', fields: [] })
    expect(res.json().error.request_id).toMatch(/^req_/)
    expect(res.headers['x-request-id']).toBe(res.json().error.request_id)
  })
})
