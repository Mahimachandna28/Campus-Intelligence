import { fileURLToPath } from 'node:url'
import { ownerPool } from '../db/pool.js'
import { withTx } from '../db/tx.js'
import { handlersFor, jobHandler, type Job, type OutboxEvent } from './registry.js'
import { sweepExpiredHolds } from '../modules/admissions/offers.js'

/**
 * Background worker (PRD §8, §14.1): the same code, started in worker mode.
 * Claims rows with FOR UPDATE SKIP LOCKED, so several workers can run safely.
 * Claiming uses the owner connection (it spans organizations); every handler
 * then runs as the application role inside that organization's tenant.
 */

const systemUsers = new Map<string, string>()
export async function systemUser(orgId: string) {
  if (!systemUsers.has(orgId)) {
    const { rows } = await ownerPool.query(`SELECT id FROM app_user WHERE organization_id = $1 AND 'system' = ANY(roles) LIMIT 1`, [orgId])
    if (!rows[0]) throw new Error(`Organization ${orgId} has no system user`)
    systemUsers.set(orgId, rows[0].id)
  }
  return systemUsers.get(orgId)!
}

/** Delivers up to `limit` events to their subscribers. Returns how many were handled. */
export async function deliverEvents(limit = 20): Promise<number> {
  const db = await ownerPool.connect()
  try {
    await db.query('BEGIN')
    const { rows } = await db.query<OutboxEvent>(
      `SELECT id, organization_id, type, aggregate_type, aggregate_id, payload FROM outbox_event
       WHERE published_at IS NULL ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`,
      [limit],
    )
    for (const e of rows) {
      const actorId = await systemUser(e.organization_id)
      for (const h of handlersFor(e.type)) {
        await withTx({ organizationId: e.organization_id, actorId, requestId: `evt_${e.id}` }, (tx) => h(tx, e))
      }
      await db.query('UPDATE outbox_event SET published_at = now() WHERE id = $1', [e.id])
    }
    await db.query('COMMIT')
    return rows.length
  } catch (err) {
    await db.query('ROLLBACK')
    throw err
  } finally {
    db.release()
  }
}

/** Runs one ready job. Two retries with back-off, then it stays failed for staff to see. */
export async function runOneJob(): Promise<boolean> {
  const { rows } = await ownerPool.query<Job & { max_attempts: number }>(
    `UPDATE job SET status = 'running', attempts = attempts + 1, locked_at = now(), updated_at = now()
     WHERE id = (SELECT id FROM job WHERE status = 'queued' AND run_after <= now()
                 ORDER BY run_after LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING id, organization_id, kind, payload, attempts, max_attempts`,
  )
  const job = rows[0]
  if (!job) return false
  try {
    const handler = jobHandler(job.kind)
    if (!handler) throw new Error(`No handler for job kind ${job.kind}`)
    const actorId = await systemUser(job.organization_id)
    const result = await withTx({ organizationId: job.organization_id, actorId, requestId: `job_${job.id.slice(0, 8)}` }, (db) => handler(db, job))
    await ownerPool.query(`UPDATE job SET status = 'done', result = $2, error = NULL, updated_at = now() WHERE id = $1`, [job.id, JSON.stringify(result ?? {})])
  } catch (err) {
    const last = job.attempts >= job.max_attempts
    await ownerPool.query(
      `UPDATE job SET status = $2, error = $3, run_after = now() + make_interval(secs => $4), updated_at = now() WHERE id = $1`,
      [job.id, last ? 'failed' : 'queued', (err as Error).message.slice(0, 1000), 5 * 2 ** job.attempts],
    )
  }
  return true
}

/** Requeues jobs whose worker died mid-run (running for more than 10 minutes). */
export async function recoverStuckJobs() {
  await ownerPool.query(`UPDATE job SET status = 'queued', locked_at = NULL WHERE status = 'running' AND locked_at < now() - interval '10 minutes'`)
}

export async function tick() {
  let busy = (await deliverEvents()) > 0
  for (let i = 0; i < 10 && (await runOneJob()); i++) busy = true
  return busy
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let stop = false
  process.on('SIGTERM', () => (stop = true))
  process.on('SIGINT', () => (stop = true))
  console.log('worker started')
  let n = 0
  while (!stop) {
    try {
      if (n % 120 === 0) await recoverStuckJobs()
      // Seat holds end at the reply time; checked about every 5 minutes (PRD §6.1 K).
      if (n % 300 === 0) await sweepExpiredHolds(systemUser)
      n++
      const busy = await tick()
      if (!busy) await new Promise((r) => setTimeout(r, 1000))
    } catch (err) {
      console.error('worker error', err)
      await new Promise((r) => setTimeout(r, 5000))
    }
  }
  await ownerPool.end()
}
