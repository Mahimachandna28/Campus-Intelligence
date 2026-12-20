import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { ownerPool } from './pool.js'

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../migrations')

/**
 * Applies numbered .sql files in order, each in its own transaction.
 * A file that was already applied must not change: its checksum is compared.
 */
export async function migrate(log = console.log) {
  const db = await ownerPool.connect()
  try {
    await db.query(`CREATE TABLE IF NOT EXISTS schema_migration (
      name text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`)
    const done = new Map((await db.query('SELECT name, checksum FROM schema_migration')).rows.map((r) => [r.name, r.checksum]))
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()
    for (const f of files) {
      const sql = await readFile(path.join(dir, f), 'utf8')
      const sum = createHash('sha256').update(sql).digest('hex')
      if (done.has(f)) {
        if (done.get(f) !== sum) throw new Error(`Migration ${f} changed after it was applied. Add a new migration instead.`)
        continue
      }
      await db.query('BEGIN')
      try {
        await db.query(sql)
        await db.query('INSERT INTO schema_migration (name, checksum) VALUES ($1, $2)', [f, sum])
        await db.query('COMMIT')
        log(`applied ${f}`)
      } catch (e) {
        await db.query('ROLLBACK')
        throw new Error(`Migration ${f} failed: ${(e as Error).message}`)
      }
    }
  } finally {
    db.release()
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  migrate()
    .then(() => ownerPool.end())
    .catch((e) => {
      console.error(e.message)
      process.exit(1)
    })
}
