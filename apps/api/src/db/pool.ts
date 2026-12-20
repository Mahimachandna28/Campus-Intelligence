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

/** Limited application role. Row-level security applies to every query. */
export const appPool = new pg.Pool({ connectionString: config.APP_DATABASE_URL, max: 10 })

/** Owner role, for migrations, seed and sign-in lookups that run before a tenant is known. */
export const ownerPool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 4 })

export type Db = pg.PoolClient
