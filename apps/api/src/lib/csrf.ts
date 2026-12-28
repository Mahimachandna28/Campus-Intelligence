import fp from 'fastify-plugin'
import { config } from '../config.js'
import { forbidden } from './errors.js'

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS'])
export const WEBHOOK_PATH = '/api/v1/payments/gateway/webhook'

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
    // The payment gateway calls this server to server; its signature is the check (PRD §15.1).
    if (req.url === WEBHOOK_PATH) return
    const origin = req.headers.origin
    if (!origin) {
      if (config.NODE_ENV === 'production') throw forbidden('Requests must come from the web application.')
      return
    }
    // The site's own address is always allowed: on Vercel every deployment has its own URL.
    const self = `${req.headers['x-forwarded-proto'] === 'http' ? 'http' : 'https'}://${req.headers['x-forwarded-host'] ?? req.headers.host}`
    if (!allowed.has(origin) && !(config.NODE_ENV === 'production' && origin === self)) throw forbidden('Requests must come from the web application.')
  })
})
