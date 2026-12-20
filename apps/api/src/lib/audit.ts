import type { Db } from '../db/pool.js'

// Values of these fields never reach the audit log in clear text (PRD §11.1).
const SENSITIVE = /password|token|secret|phone|mobile|identity|aadhaar|bank_reference|narration/i

export function mask(v: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (!v) return null
  return Object.fromEntries(
    Object.entries(v).map(([k, val]) => {
      if (!SENSITIVE.test(k) || val === null || val === undefined) return [k, val]
      const s = String(val)
      return [k, s.length > 4 ? `••••${s.slice(-4)}` : '••••']
    }),
  )
}

/** Only the fields that changed, so the history stays readable. */
export function diff(before: Record<string, unknown>, after: Record<string, unknown>) {
  const keys = Object.keys(after).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
  return {
    before: Object.fromEntries(keys.map((k) => [k, before[k]])),
    after: Object.fromEntries(keys.map((k) => [k, after[k]])),
  }
}

/**
 * Writes one audit event inside the caller's transaction, so the event and
 * the change commit or roll back together. Tenant, actor and request id come
 * from the transaction settings made by withTx.
 */
export async function audit(
  db: Db,
  action: string,
  object: { type: string; id?: string | null },
  change: { before?: Record<string, unknown> | null; after?: Record<string, unknown> | null } = {},
) {
  await db.query(
    `INSERT INTO audit_event (organization_id, actor_id, action, object_type, object_id, before, after, request_id)
     VALUES (current_org(), current_actor(), $1, $2, $3, $4, $5, current_setting('app.request_id'))`,
    [action, object.type, object.id ?? null, mask(change.before), mask(change.after)],
  )
}
