import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { ROLES } from '../../auth/permissions.js'
import { audit } from '../../lib/audit.js'
import { conflict } from '../../lib/errors.js'
import { idempotent } from '../../lib/idempotency.js'
import { publish } from '../../lib/outbox.js'
import { USER_FIELDS } from './users.js'

const Invite = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  full_name: z.string().trim().min(2).max(120),
  roles: z.array(z.enum(ROLES)).min(1).max(4),
  department: z.string().trim().max(80).optional(),
  // Access for a limited time, e.g. "Access for P. Nair ends on 31 January 2027" (CI-S8).
  valid_until: z.coerce.date().refine((d) => d > new Date(), 'must be in the future').optional(),
})

/** POST /api/v1/admin/users: invite with role and end date (PRD §12.6). */
export async function inviteRoutes(app: FastifyInstance) {
  app.post('/api/v1/admin/users', { config: { access: 'user.manage' } }, async (req, reply) => {
    const body = Invite.parse(req.body)
    return idempotent(req, reply, async (db) => {
      const exists = await db.query('SELECT 1 FROM app_user WHERE email = $1', [body.email])
      if (exists.rowCount) throw conflict('EMAIL_TAKEN', 'Someone in this institution already uses this email.')
      const { rows } = await db.query(
        `INSERT INTO app_user (organization_id, email, full_name, roles, department, valid_until, status, created_by, updated_by)
         VALUES (current_org(), $1, $2, $3, $4, $5, 'invited', current_actor(), current_actor())
         RETURNING ${USER_FIELDS}`,
        [body.email, body.full_name, body.roles, body.department ?? null, body.valid_until ?? null],
      )
      const user = rows[0]
      await audit(db, 'user.invite', { type: 'app_user', id: user.id }, { after: { email: user.email, roles: user.roles, valid_until: user.valid_until } })
      // Communication sends the invitation e-mail when it subscribes (Phase 7).
      await publish(db, 'user_invited', { type: 'app_user', id: user.id }, { email: user.email })
      return { status: 201, body: user }
    })
  })
}
