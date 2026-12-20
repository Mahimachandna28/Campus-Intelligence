import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { withTx } from '../../db/tx.js'
import { parseList, page } from '../../lib/pagination.js'

/** CI-S8 history tab: answers "who did this?" Filters: person, record, action, date. */
export async function auditRoutes(app: FastifyInstance) {
  app.get('/api/v1/admin/audit-events', { config: { access: 'audit.read' } }, async (req) => {
    const { page_size, filters, after } = parseList(req.query, {
      actor_id: z.string().uuid().optional(),
      object_type: z.string().regex(/^[a-z_]+$/).optional(),
      object_id: z.string().uuid().optional(),
      action: z.string().regex(/^[a-z_]+(\.[a-z_]+)?$/).optional(),
      from: z.coerce.date().optional(),
      to: z.coerce.date().optional(),
    })
    const rows = await withTx(req.ctx(), async (db) => {
      const where: string[] = ['true']
      const args: unknown[] = []
      if (filters.actor_id) where.push(`e.actor_id = $${args.push(filters.actor_id)}`)
      if (filters.object_type) where.push(`e.object_type = $${args.push(filters.object_type)}`)
      if (filters.object_id) where.push(`e.object_id = $${args.push(filters.object_id)}`)
      if (filters.action) where.push(filters.action.includes('.') ? `e.action = $${args.push(filters.action)}` : `e.action LIKE $${args.push(`${filters.action}.%`)}`)
      if (filters.from) where.push(`e.occurred_at >= $${args.push(filters.from)}`)
      if (filters.to) where.push(`e.occurred_at < $${args.push(filters.to)}`)
      if (after) where.push(`(e.occurred_at, e.id) < ($${args.push(after.k)}::timestamptz, $${args.push(after.id)}::uuid)`)
      args.push(page_size + 1)
      return (
        await db.query(
          `SELECT e.id, e.occurred_at, e.action, e.object_type, e.object_id, e.before, e.after, e.request_id,
                  e.actor_id, coalesce(u.full_name, 'System') AS actor_name
           FROM audit_event e LEFT JOIN app_user u ON u.id = e.actor_id
           WHERE ${where.join(' AND ')}
           ORDER BY e.occurred_at DESC, e.id DESC LIMIT $${args.length}`,
          args,
        )
      ).rows
    })
    return page(rows, page_size, (r) => ({ k: new Date(r.occurred_at).toISOString(), id: r.id }))
  })
}
