import pg from 'pg'
import { config } from '../config.js'

// bigint (int8) columns hold money in paise: return them as numbers.
// Safe up to 2^53 paise, far beyond any fee.
pg.types.setTypeParser(20, (v) => Number(v))
// A date is a calendar day (intake starts 2027-01-04), not an instant: keep it
// as YYYY-MM-DD so no time zone can move it to the day before.
pg.types.setTypeParser(1082, (v) => v)
// numeric (percentages such as 10.00) as numbers.
pg.types.setTypeParser(1700, (v) => Number(v))

// Hosted databases give sslmode=require, which the driver already treats as
// verify-full and warns about: say verify-full so the meaning is explicit.
const url = (u: string) => u.replace(/([?&])sslmode=(require|prefer|verify-ca)\b/, '$1sslmode=verify-full')

// On Vercel the function is paused between requests and the database drops idle
// connections meanwhile: keep them briefly, and never let a dropped one crash the process.
const idleTimeoutMillis = process.env.VERCEL ? 5_000 : 10_000

/** Limited application role. Row-level security applies to every query. */
export const appPool = new pg.Pool({ connectionString: url(config.APP_DATABASE_URL), max: 10, idleTimeoutMillis })

/** Owner role, for migrations, seed and sign-in lookups that run before a tenant is known. */
export const ownerPool = new pg.Pool({ connectionString: url(config.DATABASE_URL), max: 4, idleTimeoutMillis })

for (const pool of [appPool, ownerPool]) pool.on('error', (e) => console.error('idle database connection closed:', e.message))

export type Db = pg.PoolClient
