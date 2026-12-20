import fp from 'fastify-plugin'
import { config } from '../config.js'
import { forbidden } from './errors.js'

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * CSRF protection for cookie sessions (PRD §15.1). Besides the SameSite=Strict
 * cookie, a state-changing request must come from our own web origin. Requests
 * without an Origin header (curl, server-to-server) are allowed in development
 * and must carry one in production.
 */
export const csrfPlugin = fp(async (app) => {
  const allowed = new Set(config.WEB_ORIGIN.split(',').map((s) => s.trim()))
  app.addHook('onRequest', async (req) => {
    if (SAFE.has(req.method)) return
    const origin = req.headers.origin
    if (!origin) {
      if (config.NODE_ENV === 'production') throw forbidden('Requests must come from the web application.')
      return
    }
    if (!allowed.has(origin)) throw forbidden('Requests must come from the web application.')
  })
})
