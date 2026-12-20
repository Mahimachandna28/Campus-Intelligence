import { z } from 'zod'
import { badRequest } from './errors.js'

/**
 * Lists (PRD §12.1): ?page_size=25&cursor=..., at most 100 a page.
 * Filters are query parameters, and an unknown filter returns 400.
 * The cursor is the sort value and id of the last row, so pages stay stable
 * while new rows arrive.
 */
export function parseList<S extends z.ZodRawShape>(query: unknown, filters: S) {
  const q = (query ?? {}) as Record<string, unknown>
  const known = new Set(['page_size', 'cursor', ...Object.keys(filters)])
  const unknown = Object.keys(q).filter((k) => !known.has(k))
  if (unknown.length) {
    throw badRequest('UNKNOWN_FILTER', `Unknown filter: ${unknown.join(', ')}.`, unknown.map((name) => ({ name, problem: 'not a filter for this list' })))
  }
  const { page_size, cursor, ...rest } = q
  const base = Base.parse({ page_size, cursor })
  const f = z.object(filters).parse(rest)
  return { page_size: base.page_size, filters: f, after: base.cursor ? decodeCursor(base.cursor) : null }
}

const Base = z.object({
  page_size: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(500).optional(),
})

export type Cursor = { k: string; id: string }

export const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString('base64url')

function decodeCursor(s: string): Cursor {
  try {
    const c = JSON.parse(Buffer.from(s, 'base64url').toString())
    if (typeof c.k === 'string' && typeof c.id === 'string') return c
  } catch {
    // fall through
  }
  throw badRequest('BAD_CURSOR', 'The cursor is not valid. Start again from the first page.')
}

/** Fetch page_size + 1 rows; the extra one tells whether there is a next page. */
export function page<T>(rows: T[], size: number, key: (r: T) => Cursor) {
  const items = rows.slice(0, size)
  const next = rows.length > size ? encodeCursor(key(items[items.length - 1])) : null
  return { items, next_cursor: next }
}
