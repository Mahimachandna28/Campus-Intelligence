import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { ROLES } from '../../auth/permissions.js'
import { withTx } from '../../db/tx.js'
import { audit, diff } from '../../lib/audit.js'
import { notFound, unprocessable } from '../../lib/errors.js'
import { publish } from '../../lib/outbox.js'
import { ifMatch, updateVersioned } from '../../lib/versioning.js'
import { USER_FIELDS, pickUser } from './users.js'

const Params = z.object({ id: z.string().uuid() })
const Patch = z
  .object({
    roles: z.array(z.enum(ROLES)).min(1).max(4).optional(),
    status: z.enum(['active', 'disabled']).optional(),
    department: z.string().trim().max(80).nullable().optional(),
    valid_until: z.coerce.date().nullable().optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0, 'Nothing to change')

/** PATCH /api/v1/admin/users/{id}: change role, disable, or set an end date (CI-S8). */
export async function updateUserRoutes(app: FastifyInstance) {
  app.patch('/api/v1/admin/users/:id', { config: { access: 'user.manage' } }, async (req) => {
    const { id } = Params.parse(req.params)
    const body = Patch.parse(req.body)
    const seen = ifMatch(req)

    // CI-S8 validation rule: a person cannot change their own role or disable themselves.
    if (id === req.auth!.userId && (body.roles || body.status)) {
      throw unprocessable('SELF_CHANGE', 'You cannot change your own role or status. Ask another administrator.')
    }

    return withTx(req.ctx(), async (db) => {
      const before = (await db.query(`SELECT ${USER_FIELDS} FROM app_user WHERE id = $1 AND NOT ('system' = ANY(roles))`, [id])).rows[0]
      if (!before) throw notFound()
      const after = pickUser(await updateVersioned<Record<string, unknown>>(db, 'app_user', id, seen, body))
      // History records only the fields the request changed, never other columns.
      const fields = Object.keys(body)
      const changed = diff(
        Object.fromEntries(fields.map((f) => [f, before[f]])),
        Object.fromEntries(fields.map((f) => [f, after[f]])),
      )
      const action = body.roles ? 'user.change_role' : body.status === 'disabled' ? 'user.disable' : body.status === 'active' ? 'user.enable' : 'user.update'
      await audit(db, action, { type: 'app_user', id }, changed)

      // A disabled user or a role change signs the person out everywhere.
      if (body.status === 'disabled' || body.roles) {
        await db.query('UPDATE user_session SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [id])
      }
      await publish(db, 'user_changed', { type: 'app_user', id }, { fields: Object.keys(changed.after) })
      return after
    })
  })
}
