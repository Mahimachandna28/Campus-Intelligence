// Vercel build: the web app as static files, the API as one Node function, and
// the database migrated (demo data loaded once into an empty database).
// Writes Vercel's Build Output API layout in .vercel/output.
import { execSync } from 'node:child_process'
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { build } from 'esbuild'

const out = '.vercel/output'
const fn = `${out}/functions/api.func`
const run = (cmd, env = {}) => execSync(cmd, { stdio: 'inherit', env: { ...process.env, ...env } })

rmSync(out, { recursive: true, force: true })

console.log('· web app')
run('npm run build -w @ci/web')
cpSync('apps/web/dist', `${out}/static`, { recursive: true })

console.log('· database')
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set: add a Neon database to the project first.')
// Migrations prefer the direct connection when the host gives one.
run('npx tsx apps/api/src/db/setup-hosted.ts', process.env.DATABASE_URL_UNPOOLED ? { DATABASE_URL: process.env.DATABASE_URL_UNPOOLED } : {})

console.log('· API function')
await build({
  entryPoints: ['apps/api/src/vercel.ts'],
  outfile: `${fn}/index.mjs`,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // argon2 is a native module: shipped beside the bundle below.
  external: ['@node-rs/argon2', 'pg-native'],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
})
mkdirSync(`${fn}/node_modules/@node-rs`, { recursive: true })
for (const pkg of ['argon2', 'argon2-linux-x64-gnu']) cpSync(`node_modules/@node-rs/${pkg}`, `${fn}/node_modules/@node-rs/${pkg}`, { recursive: true, dereference: true })
writeFileSync(`${fn}/package.json`, JSON.stringify({ type: 'module' }))
writeFileSync(
  `${fn}/.vc-config.json`,
  JSON.stringify({ runtime: 'nodejs22.x', handler: 'index.mjs', launcherType: 'Nodejs', shouldAddHelpers: false, supportsResponseStreaming: true, maxDuration: 60 }, null, 2),
)

writeFileSync(
  `${out}/config.json`,
  JSON.stringify(
    {
      version: 3,
      routes: [
        { src: '^/api/(.*)$', dest: '/api' },
        { handle: 'filesystem' },
        { src: '^/(.*)$', dest: '/index.html' },
      ],
      // Hobby plans run a cron once a day: it catches background work left over.
      crons: [{ path: '/api/v1/cron/tick', schedule: '30 2 * * *' }],
    },
    null,
    2,
  ),
)
console.log('· done')
