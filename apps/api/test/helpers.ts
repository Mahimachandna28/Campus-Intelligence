import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import { DEMO_PASSWORD } from '../src/db/seed.js'
import { ownerPool } from '../src/db/pool.js'
import { resetRateLimits } from '../src/lib/rate-limit.js'

export async function testApp() {
  resetRateLimits()
  await ownerPool.query('DELETE FROM login_attempt')
  return buildApp({ logger: false })
}

/** Signs in and returns the cookie header to send with later requests. */
export async function signIn(app: FastifyInstance, email: string, password = DEMO_PASSWORD) {
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email, password } })
  if (res.statusCode !== 200) throw new Error(`sign-in failed for ${email}: ${res.body}`)
  const c = res.cookies.find((c) => c.name === 'ci_session')!
  return { cookie: `ci_session=${c.value}`, body: res.json() }
}

export const ADMIN = 'admin@malwainstitute.example'
export const REGISTRAR = 'alok@malwainstitute.example'
export const ADMISSIONS = 'ritu@malwainstitute.example'
export const OTHER_ORG_REGISTRAR = 'registrar@narmada.example'
export const ACCOUNTS = 'farida@malwainstitute.example'
export const FINANCE_HEAD = 'finance.head@malwainstitute.example'
export const HOD = 'neha@malwainstitute.example'
