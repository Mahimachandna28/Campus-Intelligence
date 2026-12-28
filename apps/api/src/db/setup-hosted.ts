import { fileURLToPath } from 'node:url'
import { config } from '../config.js'
import { ownerPool } from './pool.js'
import { migrate } from './migrate.js'
import { seed } from './seed.js'

/**
 * For a hosted database (Vercel build): apply migrations, let the app role
 * sign in with APP_DB_PASSWORD, and load the demo data once, only into an
 * empty database. Running it again changes nothing that is already there.
 */
export async function setupHosted() {
  if (!config.APP_DB_PASSWORD) throw new Error('Set APP_DB_PASSWORD (24 or more letters and digits).')
  await migrate()
  // The password is letters and digits only (checked in config), so it is safe to inline.
  await ownerPool.query(`ALTER ROLE campus_app LOGIN PASSWORD '${config.APP_DB_PASSWORD}'`)
  const orgs = Number((await ownerPool.query(`SELECT count(*) FROM organization`)).rows[0].count)
  if (orgs === 0 && config.DEMO_SITE) {
    console.log('empty database: loading the demo data')
    await seed()
  } else console.log(orgs ? 'demo data already loaded' : 'empty database; DEMO_SITE is off, so no demo data')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  setupHosted()
    .then(() => ownerPool.end())
    .catch((e) => {
      console.error(e.message)
      process.exit(1)
    })
}
