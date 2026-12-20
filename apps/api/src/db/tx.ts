import type pg from 'pg'
import { appPool, type Db } from './pool.js'

export type Ctx = {
  organizationId: string
  actorId: string
  requestId: string
}

/**
 * Runs `fn` in one transaction as the application role, with the tenant and
 * actor set for this transaction only. Row-level security policies read
 * `app.organization_id`, so a query without a WHERE clause still cannot see
 * another organization's rows (PRD §11.2).
 */
export async function withTx<T>(ctx: Ctx, fn: (db: Db) => Promise<T>, pool: pg.Pool = appPool): Promise<T> {
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    await db.query(
      `SELECT set_config('app.organization_id', $1, true),
              set_config('app.actor_id', $2, true),
              set_config('app.request_id', $3, true)`,
      [ctx.organizationId, ctx.actorId, ctx.requestId],
    )
    const out = await fn(db)
    await db.query('COMMIT')
    return out
  } catch (e) {
    await db.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    db.release()
  }
}
