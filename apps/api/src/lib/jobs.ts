import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Db } from '../db/pool.js'
import { withTx } from '../db/tx.js'
import { notFound } from './errors.js'

/**
 * Long work (PRD §12.1): the API saves a job and returns 202 with its id.
 * The client polls GET /api/v1/jobs/{job_id}.
 */
export async function enqueue(db: Db, kind: string, payload: Record<string, unknown> = {}, opts: { runAfter?: Date; maxAttempts?: number } = {}) {
  const { rows } = await db.query(
    `INSERT INTO job (organization_id, kind, payload, run_after, max_attempts, created_by)
     VALUES (current_org(), $1, $2, coalesce($3, now()), $4, current_actor()) RETURNING id`,
    [kind, JSON.stringify(payload), opts.runAfter ?? null, opts.maxAttempts ?? 3],
  )
  return rows[0].id as string
}

const Id = z.object({ job_id: z.string().uuid() })

export async function jobRoutes(app: FastifyInstance) {
  app.get('/api/v1/jobs/:job_id', { config: { access: 'authenticated' } }, async (req) => {
    const { job_id } = Id.parse(req.params)
    // Row-level security hides other organizations' jobs; people see only their own.
    const job = await withTx(req.ctx(), async (db) =>
      (await db.query(
        `SELECT id AS job_id, kind, status, attempts, result, error, created_at, updated_at
         FROM job WHERE id = $1 AND created_by = current_actor()`,
        [job_id],
      )).rows[0],
    )
    if (!job) throw notFound()
    return job
  })
}
