import type { IncomingMessage, ServerResponse } from 'node:http'
import { attachDatabasePool, waitUntil } from '@vercel/functions'
import { buildApp } from './app.js'
import { config } from './config.js'
import { appPool, ownerPool } from './db/pool.js'
import { systemUser } from './db/system-user.js'
import { unauthorized } from './lib/errors.js'
import { sweepExpiredHolds } from './modules/admissions/offers.js'
// Loads the event subscribers too.
import { recoverStuckJobs, tick } from './worker/worker.js'

/**
 * The API as one Vercel Function. Vercel keeps no process running between
 * requests, so the worker's loop is replaced by two triggers: after every
 * request that changes something, pending events and jobs run once the
 * response has gone (waitUntil); and a daily cron catches anything left,
 * such as a notice held for quiet hours.
 */
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS'])
// Releases idle connections before Vercel pauses the function, so none is dead on the next request.
attachDatabasePool(appPool)
attachDatabasePool(ownerPool)

const dropped = (e: unknown) => /Connection terminated|ECONNRESET|connection.*closed|terminating connection/i.test((e as Error)?.message ?? '')
/** One retry when a connection dropped while the function was paused. */
async function retrying<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    if (!dropped(e)) throw e
    return fn()
  }
}
let draining: Promise<void> | null = null
let lastSweep = 0

async function drain(): Promise<void> {
  if (draining) return draining
  draining = (async () => {
    try {
      if (Date.now() - lastSweep > 5 * 60_000) {
        lastSweep = Date.now()
        await retrying(() => recoverStuckJobs())
        await retrying(() => sweepExpiredHolds(systemUser))
      }
      // At most a few rounds, well inside the function's time limit.
      for (let i = 0; i < 15 && (await retrying(() => tick())); i++);
    } catch (e) {
      console.error('background work failed', e)
    } finally {
      draining = null
    }
  })()
  return draining
}

const ready = (async () => {
  const app = await buildApp()
  app.addHook('onResponse', async (req) => {
    if (!SAFE.has(req.method)) waitUntil(drain())
  })
  app.get('/api/v1/cron/tick', { config: { access: 'public' } }, async (req) => {
    if (!config.CRON_SECRET || req.headers.authorization !== `Bearer ${config.CRON_SECRET}`) throw unauthorized('BAD_CRON_SECRET', 'Only the scheduler may call this.')
    lastSweep = 0
    await drain()
    return { ok: true }
  })
  await app.ready()
  return app
})()

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const app = await ready
  await new Promise<void>((resolve) => {
    res.on('close', resolve)
    app.server.emit('request', req, res)
  })
}
