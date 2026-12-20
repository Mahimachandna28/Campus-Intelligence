import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { ADMIN, signIn, testApp } from './helpers.js'
import { ownerPool } from '../src/db/pool.js'
import { withTx } from '../src/db/tx.js'
import { enqueue } from '../src/lib/jobs.js'
import { publish } from '../src/lib/outbox.js'
import { handleJob, on } from '../src/worker/registry.js'
import { deliverEvents, runOneJob } from '../src/worker/worker.js'

let app: FastifyInstance
let ctx: { organizationId: string; actorId: string; requestId: string }
let cookie: string
beforeAll(async () => {
  app = await testApp()
  const s = await signIn(app, ADMIN)
  cookie = s.cookie
  ctx = { organizationId: s.body.organization.id, actorId: s.body.user.id, requestId: 'req_worker_test' }
  await ownerPool.query('UPDATE outbox_event SET published_at = now() WHERE published_at IS NULL')
  await ownerPool.query(`UPDATE job SET status = 'done' WHERE status = 'queued'`)
})
afterAll(() => app.close())

describe('internal events (outbox, PRD §8)', () => {
  it('an event saved with a change reaches its subscriber, inside the right tenant', async () => {
    const got: { type: string; org: string }[] = []
    on('test_happened', async (db, e) => {
      const { rows } = await db.query('SELECT current_org() AS org')
      got.push({ type: e.type, org: rows[0].org })
    })
    await withTx(ctx, (db) => publish(db, 'test_happened', { type: 'test' }, { n: 1 }))
    expect(await deliverEvents()).toBe(1)
    expect(got).toEqual([{ type: 'test_happened', org: ctx.organizationId }])
    expect(await deliverEvents()).toBe(0) // delivered once
  })

  it('an event is not saved when its change rolls back', async () => {
    await expect(
      withTx(ctx, async (db) => {
        await publish(db, 'test_happened', { type: 'test' })
        throw new Error('change failed')
      }),
    ).rejects.toThrow('change failed')
    expect(await deliverEvents()).toBe(0)
  })
})

describe('background jobs (PRD §12.1 long work)', () => {
  it('runs a job and shows its result to the person who started it', async () => {
    const id = await withTx(ctx, (db) => enqueue(db, 'system.echo', { hello: 'Indore' }))
    expect(await runOneJob()).toBe(true)
    const res = await app.inject({ url: `/api/v1/jobs/${id}`, headers: { cookie } })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ status: 'done', result: { echo: { hello: 'Indore' } } })
  })

  it('retries twice, then leaves the job failed with its error', async () => {
    handleJob('test.always_fails', async () => {
      throw new Error('bank file unreadable')
    })
    const id = await withTx(ctx, (db) => enqueue(db, 'test.always_fails'))
    for (let i = 0; i < 3; i++) {
      await ownerPool.query('UPDATE job SET run_after = now() WHERE id = $1', [id])
      expect(await runOneJob()).toBe(true)
    }
    const { rows } = await ownerPool.query('SELECT status, attempts, error FROM job WHERE id = $1', [id])
    expect(rows[0]).toEqual({ status: 'failed', attempts: 3, error: 'bank file unreadable' })
  })
})
