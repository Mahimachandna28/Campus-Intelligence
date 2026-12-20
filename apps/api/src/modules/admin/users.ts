import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { ROLES } from '../../auth/permissions.js'
import { withTx } from '../../db/tx.js'
import { parseList, page } from '../../lib/pagination.js'

// User fields an administrator may see. Never the password hash.
export const USER_COLUMNS = ['id', 'email', 'full_name', 'roles', 'department', 'status', 'valid_until', 'version', 'created_at', 'updated_at'] as const
export const USER_FIELDS = USER_COLUMNS.join(', ')

/** Keeps only the fields an administrator may see. */
export const pickUser = (row: Record<string, unknown>) => Object.fromEntries(USER_COLUMNS.map((c) => [c, row[c]]))

/** CI-S8 Administration: users tab. */
export async function userListRoutes(app: FastifyInstance) {
  app.get('/api/v1/admin/users', { config: { access: 'user.manage' } }, async (req) => {
    const { page_size, filters, after } = parseList(req.query, {
      status: z.enum(['invited', 'active', 'disabled']).optional(),
      role: z.enum(ROLES).optional(),
      q: z.string().trim().min(1).max(100).optional(),
    })
    const rows = await withTx(req.ctx(), async (db) => {
      const where: string[] = [`NOT ('system' = ANY(roles))`]
      const args: unknown[] = []
      if (filters.status) where.push(`status = $${args.push(filters.status)}`)
      if (filters.role) where.push(`$${args.push(filters.role)} = ANY(roles)`)
      if (filters.q) where.push(`(full_name ILIKE $${args.push(`%${filters.q}%`)} OR email::text ILIKE $${args.length})`)
      if (after) where.push(`(lower(full_name), id) > ($${args.push(after.k)}, $${args.push(after.id)}::uuid)`)
      args.push(page_size + 1)
      return (await db.query(`SELECT ${USER_FIELDS} FROM app_user WHERE ${where.join(' AND ')} ORDER BY lower(full_name), id LIMIT $${args.length}`, args)).rows
    })
    return page(rows, page_size, (r) => ({ k: String(r.full_name).toLowerCase(), id: r.id }))
  })
}
