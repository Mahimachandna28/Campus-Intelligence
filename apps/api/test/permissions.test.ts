import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { ADMIN, ADMISSIONS, REGISTRAR, signIn, testApp } from './helpers.js'
import { can, permissionsFor } from '../src/auth/permissions.js'

let app: FastifyInstance
beforeAll(async () => {
  app = await testApp()
  // A route that forgot to declare its permission.
  app.get('/api/v1/test/undeclared', async () => ({ secret: true }))
})
afterAll(() => app.close())

describe('role-based access (PRD §4, §15.1)', () => {
  it('refuses a route without a declared permission, even when signed in', async () => {
    const { cookie } = await signIn(app, ADMIN)
    const res = await app.inject({ url: '/api/v1/test/undeclared', headers: { cookie } })
    expect(res.statusCode).toBe(403)
    expect(res.json().error.code).toBe('FORBIDDEN')
  })

  it('asks for sign-in before checking the role', async () => {
    expect((await app.inject({ url: '/api/v1/admin/users' })).statusCode).toBe(401)
  })

  it('an admissions officer cannot manage users', async () => {
    const { cookie } = await signIn(app, ADMISSIONS)
    expect((await app.inject({ url: '/api/v1/admin/users', headers: { cookie } })).statusCode).toBe(403)
  })

  it('the registrar can read history but cannot manage users', async () => {
    const { cookie } = await signIn(app, REGISTRAR)
    expect((await app.inject({ url: '/api/v1/admin/audit-events', headers: { cookie } })).statusCode).toBe(200)
    expect((await app.inject({ url: '/api/v1/admin/users', headers: { cookie } })).statusCode).toBe(403)
  })

  it('matches the restrictions in the roles table', () => {
    expect(can(['registrar'], 'payment.match')).toBe(false) // cannot enter or change a payment
    expect(can(['admissions_officer'], 'offer.approve')).toBe(false) // cannot approve an offer
    expect(can(['finance_head'], 'payment.import')).toBe(false) // cannot import statements
    expect(can(['timetable_coordinator'], 'timetable.approve')).toBe(false) // cannot publish without approval
    expect(can(['campus_administrator'], 'fee_plan.read')).toBe(false) // cannot see fees
    expect(can(['system_administrator'], 'document.read')).toBe(false) // cannot open documents
    expect(permissionsFor(['guardian'])).toEqual(['policy.ask', 'guardian.portal'])
  })
})
