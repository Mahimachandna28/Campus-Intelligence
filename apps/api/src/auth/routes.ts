import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { config } from '../config.js'
import { appPool } from '../db/pool.js'
import { withTx } from '../db/tx.js'
import { audit } from '../lib/audit.js'
import { ApiError, unauthorized } from '../lib/errors.js'
import { verifyPassword } from '../lib/password.js'
import { permissionsFor } from './permissions.js'
import { SESSION_COOKIE, newToken } from './session.js'

const LOCK_FAILURES = 5
const LOCK_MINUTES = 15

const Login = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(200),
})

const invalid = () => unauthorized('INVALID_LOGIN', 'The email or password is not right.')

export async function authRoutes(app: FastifyInstance) {
  // POST /api/v1/auth/login (PRD §12.2)
  app.post('/api/v1/auth/login', { config: { access: 'public' } }, async (req, reply) => {
    const { email, password } = Login.parse(req.body)

    // Five failures in 15 minutes lock this email for 15 minutes.
    const { rows: [lock] } = await appPool.query(
      `SELECT count(*)::int AS failures FROM login_attempt
       WHERE email = $1 AND success = false AND occurred_at > now() - make_interval(mins => $2)
         AND occurred_at > coalesce((SELECT max(occurred_at) FROM login_attempt WHERE email = $1 AND success), '-infinity')`,
      [email, LOCK_MINUTES],
    )
    if (lock.failures >= LOCK_FAILURES) {
      throw new ApiError(423, 'LOGIN_LOCKED', `Too many attempts. Please try again in ${LOCK_MINUTES} minutes.`)
    }

    const candidates = (await appPool.query('SELECT * FROM auth_find_user($1)', [email])).rows
    let user = null
    for (const c of candidates) {
      if (await verifyPassword(c.password_hash, password)) {
        user = c
        break
      }
    }
    if (candidates.length === 0) await verifyPassword(null, password) // same timing for unknown emails
    const usable = user && user.status === 'active' && (!user.valid_until || new Date(user.valid_until) > new Date())

    await appPool.query('INSERT INTO login_attempt (email, success, ip) VALUES ($1, $2, $3)', [email, !!usable, req.ip])
    // The message never says whether the email exists.
    if (!usable) throw invalid()

    const { token, hash } = newToken()
    const expiresAt = new Date(Date.now() + config.SESSION_HOURS * 3600_000)
    const org = await withTx({ organizationId: user.organization_id, actorId: user.id, requestId: req.id }, async (db) => {
      const s = await db.query(
        `INSERT INTO user_session (organization_id, user_id, token_hash, expires_at, ip, user_agent)
         VALUES (current_org(), $1, $2, $3, $4, $5) RETURNING id`,
        [user.id, hash, expiresAt, req.ip, req.headers['user-agent']?.slice(0, 300) ?? null],
      )
      await audit(db, 'session.sign_in', { type: 'user_session', id: s.rows[0].id })
      return (await db.query('SELECT id, name FROM organization WHERE id = current_org()')).rows[0]
    })

    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true,
      secure: config.COOKIE_SECURE === 'true',
      sameSite: 'strict',
      path: '/',
      expires: expiresAt,
    })
    return {
      user: { id: user.id, name: user.full_name, roles: user.roles },
      organization: { id: org.id, name: org.name },
      expires_at: expiresAt.toISOString(),
    }
  })

  // POST /api/v1/auth/logout ends the session.
  app.post('/api/v1/auth/logout', { config: { access: 'authenticated' } }, async (req, reply) => {
    await withTx(req.ctx(), async (db) => {
      await db.query('UPDATE user_session SET revoked_at = now() WHERE id = $1', [req.auth!.sessionId])
      await audit(db, 'session.sign_out', { type: 'user_session', id: req.auth!.sessionId })
    })
    reply.clearCookie(SESSION_COOKIE, { path: '/' })
    return reply.status(204).send()
  })

  // GET /api/v1/me: the web app uses it to decide which menu items to show.
  app.get('/api/v1/me', { config: { access: 'authenticated' } }, async (req) => {
    const a = req.auth!
    const org = await withTx(req.ctx(), async (db) => (await db.query('SELECT id, name, timezone FROM organization WHERE id = current_org()')).rows[0])
    return {
      user: { id: a.userId, name: a.fullName, roles: a.roles },
      organization: org,
      permissions: permissionsFor(a.roles),
      expires_at: a.expiresAt.toISOString(),
    }
  })
}
