import type { Db } from '../db/pool.js'

/**
 * Internal events (PRD §8). A module never calls another module directly: it
 * saves an event in the same transaction as its change, and the worker hands
 * it to every module that subscribed. If the change rolls back, so does the
 * event, so nothing is announced that did not happen.
 */
export async function publish(db: Db, type: string, aggregate: { type: string; id?: string | null }, payload: Record<string, unknown> = {}) {
  const { rows } = await db.query(
    `INSERT INTO outbox_event (organization_id, type, aggregate_type, aggregate_id, payload, request_id)
     VALUES (current_org(), $1, $2, $3, $4, nullif(current_setting('app.request_id', true), ''))
     RETURNING id`,
    [type, aggregate.type, aggregate.id ?? null, JSON.stringify(payload)],
  )
  return rows[0].id as number
}
