import { createHash } from 'node:crypto'
import type { FastifyReply, FastifyRequest } from 'fastify'
import type { Db } from '../db/pool.js'
import { withTx, type Ctx } from '../db/tx.js'
import { ApiError, badRequest, unprocessable } from './errors.js'

export type Result = { status: number; body: unknown }

/**
 * Safe retries (PRD §11.2, §12.1). A POST that creates something important
 * carries an Idempotency-Key header. The work and the stored response commit
 * in one transaction, so:
 *   - the same key and body returns the first result, without doing it again;
 *   - the same key with a different body returns 422;
 *   - a second request racing the first waits on the key row, then gets the first result.
 * Keys are kept for 24 hours. Public forms pass their own context (no session).
 */
export async function idempotent(req: FastifyRequest, reply: FastifyReply, work: (db: Db) => Promise<Result>, ctx: Ctx = req.ctx()) {
  const key = req.headers['idempotency-key']
  if (typeof key !== 'string' || key.length < 8 || key.length > 200) {
    throw badRequest('IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header (8 to 200 characters).')
  }
  const hash = createHash('sha256')
    .update(`${req.method} ${req.routeOptions.url} ${JSON.stringify(req.body ?? null)}`)
    .digest('hex')

  const out = await withTx(ctx, async (db) => {
    await db.query(`DELETE FROM idempotency_key WHERE key = $1 AND created_at < now() - interval '24 hours'`, [key])
    const ins = await db.query(
      `INSERT INTO idempotency_key (organization_id, key, user_id, method, path, request_hash)
       VALUES (current_org(), $1, current_actor(), $2, $3, $4)
       ON CONFLICT DO NOTHING RETURNING key`,
      [key, req.method, req.routeOptions.url, hash],
    )
    if (ins.rowCount === 0) {
      const prev = (await db.query('SELECT request_hash, status_code, response FROM idempotency_key WHERE key = $1', [key])).rows[0]
      if (prev.request_hash !== hash) throw unprocessable('IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different request.')
      if (prev.status_code === null) throw new ApiError(409, 'REQUEST_IN_PROGRESS', 'The first request with this key is still running.')
      return { status: prev.status_code as number, body: prev.response, replayed: true }
    }
    const res = await work(db)
    await db.query('UPDATE idempotency_key SET status_code = $2, response = $3 WHERE key = $1', [key, res.status, JSON.stringify(res.body)])
    return { ...res, replayed: false }
  })

  if (out.replayed) reply.header('Idempotent-Replayed', 'true')
  return reply.status(out.status).send(out.body)
}
