import { fileURLToPath } from 'node:url'
import { ownerPool } from './pool.js'
import { migrate } from './migrate.js'

/** Development only: apply migrations and let the app role sign in with a known password. */
export async function setupDev() {
  await migrate()
  await ownerPool.query(`ALTER ROLE campus_app LOGIN PASSWORD 'campus_app'`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  setupDev()
    .then(() => ownerPool.end())
    .catch((e) => {
      console.error(e.message)
      process.exit(1)
    })
}
