import { ownerPool } from './pool.js'

// Background work and public forms act as the organization's system user, so
// history always names an actor.
const cache = new Map<string, string>()

export async function systemUser(orgId: string) {
  if (!cache.has(orgId)) {
    const { rows } = await ownerPool.query(`SELECT id FROM app_user WHERE organization_id = $1 AND 'system' = ANY(roles) LIMIT 1`, [orgId])
    if (!rows[0]) throw new Error(`Organization ${orgId} has no system user`)
    cache.set(orgId, rows[0].id)
  }
  return cache.get(orgId)!
}
