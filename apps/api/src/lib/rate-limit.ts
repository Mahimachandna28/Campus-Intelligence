import fp from 'fastify-plugin'
import { config } from '../config.js'
import { ApiError } from './errors.js'

/**
 * Fixed-window limits (PRD §15.1): 120 requests a minute per user (or per IP
 * before sign-in) and 10 a minute for AI tasks. In memory, which is right for
 * one container; move to PostgreSQL or Redis when there is more than one.
 */
type Bucket = { count: number; resetAt: number }
const buckets = new Map<string, Bucket>()

export function hit(key: string, limit: number, windowMs: number, now = Date.now()) {
  let b = buckets.get(key)
  if (!b || b.resetAt <= now) {
    b = { count: 0, resetAt: now + windowMs }
    buckets.set(key, b)
  }
  b.count++
  if (b.count > limit) {
    const retry = Math.ceil((b.resetAt - now) / 1000)
    throw new ApiError(429, 'RATE_LIMITED', `Too many requests. Please wait ${retry} seconds.`, [], { retry_after: retry })
  }
}

export const resetRateLimits = () => buckets.clear()

export const rateLimitPlugin = fp(async (app) => {
  // Drop expired windows once a minute.
  const t = setInterval(() => {
    const now = Date.now()
    for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k)
  }, 60_000)
  t.unref()
  app.addHook('onClose', async () => clearInterval(t))

  app.addHook('preHandler', async (req, reply) => {
    const who = req.auth ? `u:${req.auth.userId}` : `ip:${req.ip}`
    try {
      hit(`all:${who}`, config.RATE_LIMIT_PER_MINUTE, 60_000)
      if (req.url.startsWith('/api/v1/ai/') || req.url === '/api/v1/policies/ask') hit(`ai:${who}`, 10, 60_000)
    } catch (e) {
      if (e instanceof ApiError) reply.header('Retry-After', String(e.extra.retry_after))
      throw e
    }
  })
})
