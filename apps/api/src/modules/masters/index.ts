import type { FastifyInstance } from 'fastify'
import { can } from '../../auth/permissions.js'
import { withTx } from '../../db/tx.js'
import { masterRoutes } from './engine.js'
import { importRoutes } from './import.js'
import { MASTERS } from './resources.js'
import { RULES } from '../rules/index.js'

export async function masterDataRoutes(app: FastifyInstance) {
  for (const spec of MASTERS) {
    await app.register(masterRoutes(spec))
    await app.register(importRoutes(spec))
  }

  /** GET /api/v1/masters: what the Setup screen shows on its tabs, with counts. */
  app.get('/api/v1/masters', { config: { access: 'masters.read' } }, async (req) => {
    const counts = await withTx(req.ctx(), async (db) => {
      const sql = [...MASTERS, ...RULES].map((s) => `SELECT '${s.path}' AS path, count(*)::int AS n FROM ${s.table}`).join(' UNION ALL ')
      return Object.fromEntries((await db.query(sql)).rows.map((r) => [r.path, r.n]))
    })
    return {
      items: [...MASTERS, ...RULES].map((s) => ({
        path: s.path,
        label: s.label,
        count: counts[s.path] ?? 0,
        csv: s.csv ? { columns: s.csv.columns, example: s.csv.example } : null,
        can_manage: can(req.auth!.roles, s.manage),
        approval: RULES.includes(s) ? { can_approve: can(req.auth!.roles, 'rules.approve') } : null,
      })),
    }
  })
}
