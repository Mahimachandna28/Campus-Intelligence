import fp from 'fastify-plugin'
import cookie from '@fastify/cookie'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { appPool } from '../db/pool.js'
import { withTx, type Ctx } from '../db/tx.js'
import { audit } from '../lib/audit.js'
import { forbidden, unauthorized } from '../lib/errors.js'
import { can, type Access } from './permissions.js'
import { SESSION_COOKIE, hashToken } from './session.js'

export type Auth = {
  sessionId: string
  userId: string
  organizationId: string
  roles: string[]
  fullName: string
  expiresAt: Date
}

declare module 'fastify' {
  interface FastifyRequest {
    auth: Auth | null
    /** Tenant, actor and request id for withTx. Only valid on signed-in routes. */
    ctx(): Ctx
  }
  interface FastifyContextConfig {
    access?: Access
  }
}

/**
 * Reads the session cookie and enforces each route's declared access.
 * A route that declares nothing is refused: deny by default (PRD §15.1).
 */
export const authPlugin = fp(async (app: FastifyInstance) => {
  await app.register(cookie)
  app.decorateRequest('auth', null)
  app.decorateRequest('ctx', function (this: FastifyRequest): Ctx {
    if (!this.auth) throw unauthorized()
    return { organizationId: this.auth.organizationId, actorId: this.auth.userId, requestId: this.id }
  })

  app.addHook('onRequest', async (req) => {
    const token = req.cookies[SESSION_COOKIE]
    if (!token) return
    const s = (await appPool.query('SELECT * FROM auth_session($1)', [hashToken(token)])).rows[0]
    if (!s) return
    const u = await withTx({ organizationId: s.organization_id, actorId: s.user_id, requestId: req.id }, async (db) => {
      return (await db.query('SELECT full_name, roles FROM app_user WHERE id = $1', [s.user_id])).rows[0]
    })
    if (!u) return
    req.auth = { sessionId: s.session_id, userId: s.user_id, organizationId: s.organization_id, roles: u.roles, fullName: u.full_name, expiresAt: s.expires_at }
  })

  app.addHook('preHandler', async (req) => {
    const access = req.routeOptions.config?.access
    if (req.routeOptions.url === undefined) return // not-found handler
    if (!access) throw forbidden('This endpoint has no declared permission.')
    if (access === 'public') return
    if (!req.auth) throw unauthorized()
    if (access === 'authenticated') return
    if (!can(req.auth.roles, access)) {
      // Every refusal is kept (T-13): who tried which route, and what it needed.
      await withTx(req.ctx(), (db) =>
        audit(db, 'access.refused', { type: 'route', id: null }, { after: { method: req.method, route: req.routeOptions.url, params: req.params, needs: access } }),
      ).catch((e) => req.log.error(e))
      throw forbidden()
    }
  })
})
