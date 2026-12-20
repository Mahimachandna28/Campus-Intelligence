import type { FastifyRequest } from 'fastify'
import type { Db } from '../db/pool.js'
import { ApiError, conflict } from './errors.js'

/**
 * Conflicting edits (PRD §11.2, §12.1). Every editable record returns its
 * `version`; the client sends it back in If-Match.
 */
export function ifMatch(req: FastifyRequest): number {
  const raw = req.headers['if-match']
  const n = Number(String(raw ?? '').replace(/^W\//, '').replace(/"/g, ''))
  if (!raw || !Number.isInteger(n) || n < 1) {
    throw new ApiError(428, 'VERSION_REQUIRED', 'Send the version you are editing in the If-Match header.')
  }
  return n
}

/**
 * UPDATE ... SET version = version + 1 WHERE id = :id AND version = :seen.
 * If no row changed, someone else saved first: 409 with the newer version.
 * `table` and column names come from code, never from the request.
 */
export async function updateVersioned<T extends Record<string, unknown>>(
  db: Db,
  table: string,
  id: string,
  seen: number,
  changes: Record<string, unknown>,
): Promise<T> {
  const cols = Object.keys(changes)
  const sets = cols.map((c, i) => `${c} = $${i + 3}`)
  sets.push('version = version + 1')
  const { rows } = await db.query(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = $1 AND version = $2 RETURNING *`, [
    id,
    seen,
    ...cols.map((c) => changes[c]),
  ])
  if (rows[0]) return rows[0] as T
  const cur = await db.query(`SELECT version FROM ${table} WHERE id = $1`, [id])
  if (!cur.rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Not found.')
  throw conflict('VERSION_CHANGED', 'Someone else changed this record. Reload to see their change.', {
    current_version: cur.rows[0].version,
  })
}
