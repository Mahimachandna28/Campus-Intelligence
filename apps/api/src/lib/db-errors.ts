import { ApiError } from './errors.js'

/**
 * Database rules are the last line of defence. When one of them refuses a
 * write, the person sees a plain message instead of "Something went wrong".
 */
export function fromDbError(err: unknown): ApiError | null {
  const e = err as { code?: string; constraint?: string; detail?: string }
  if (!e || typeof e.code !== 'string') return null
  const where = e.constraint ? [{ name: e.constraint, problem: e.detail ?? 'refused by a database rule' }] : []
  switch (e.code) {
    case '23505':
      return new ApiError(409, 'DUPLICATE', 'A record with the same code already exists.', where)
    case '23P01':
      return new ApiError(409, 'OVERLAP', 'This overlaps an existing record.', where)
    case '23503':
      return new ApiError(422, 'BAD_REFERENCE', 'A linked record does not exist.', where)
    case '23514':
      return new ApiError(422, 'RULE_BROKEN', 'The values break a rule for this record.', where)
    default:
      return null
  }
}
