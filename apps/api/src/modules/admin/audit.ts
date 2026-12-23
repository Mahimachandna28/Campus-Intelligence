import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { withTx } from '../../db/tx.js'
import { parseList, page } from '../../lib/pagination.js'
import { audit } from '../../lib/audit.js'
import { toCsv } from '../../lib/csv.js'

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

  /** The same search as a CSV file. Each export is itself recorded (PRD §15.2). */
  app.get('/api/v1/admin/audit-events.csv', { config: { access: 'audit.read' } }, async (req, reply) => {
    const f = z
      .object({
        actor_id: z.string().uuid().optional(),
        object_type: z.string().regex(/^[a-z_]+$/).optional(),
        action: z.string().regex(/^[a-z_]+(\.[a-z_]+)?$/).optional(),
        from: z.coerce.date().optional(),
        to: z.coerce.date().optional(),
      })
      .parse(req.query)
    const rows = await withTx(req.ctx(), async (db) => {
      const where: string[] = ['true']
      const args: unknown[] = []
      if (f.actor_id) where.push(`e.actor_id = $${args.push(f.actor_id)}`)
      if (f.object_type) where.push(`e.object_type = $${args.push(f.object_type)}`)
      if (f.action) where.push(f.action.includes('.') ? `e.action = $${args.push(f.action)}` : `e.action LIKE $${args.push(`${f.action}.%`)}`)
      if (f.from) where.push(`e.occurred_at >= $${args.push(f.from)}`)
      if (f.to) where.push(`e.occurred_at < $${args.push(f.to)}`)
      const out = (
        await db.query(
          `SELECT to_char(e.occurred_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS') AS occurred_at, coalesce(u.full_name, 'System') AS actor, e.action, e.object_type,
                  coalesce(e.object_id::text, '') AS object_id, coalesce(e.request_id, '') AS request_id
             FROM audit_event e LEFT JOIN app_user u ON u.id = e.actor_id WHERE ${where.join(' AND ')} ORDER BY e.occurred_at DESC LIMIT 10000`,
          args,
        )
      ).rows
      await audit(db, 'export.audit', { type: 'audit_event', id: null }, { after: { filters: f, rows: out.length } })
      return out
    })
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', 'attachment; filename="audit-history.csv"')
      .send(toCsv(['occurred_at', 'actor', 'action', 'object_type', 'object_id', 'request_id'], rows))
  })
}
