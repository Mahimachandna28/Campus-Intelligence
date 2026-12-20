import Fastify from 'fastify'
import pg from 'pg'

// Phase 0 stub. Phase 1 adds auth, permissions, tenant isolation, audit,
// the standard error shape, idempotency keys and the outbox.
const app = Fastify({ logger: true })
const pool = process.env.DATABASE_URL ? new pg.Pool({ connectionString: process.env.DATABASE_URL }) : null

app.get('/api/v1/health', async () => {
  let database = 'not configured'
  if (pool) {
    try {
      await pool.query('select 1')
      database = 'ok'
    } catch {
      database = 'unreachable'
    }
  }
  return { status: 'ok', database, time: new Date().toISOString() }
})

const port = Number(process.env.PORT ?? 4000)
app.listen({ port, host: '0.0.0.0' }).catch((err) => {
  app.log.error(err)
  process.exit(1)
})
