import { createHash, randomBytes } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { config } from '../../config.js'
import type { Db } from '../../db/pool.js'
import { ownerPool } from '../../db/pool.js'
import { withTx } from '../../db/tx.js'
import { audit } from '../../lib/audit.js'
import { notFound } from '../../lib/errors.js'
import { sendMail } from '../../lib/mail.js'
import { hashPassword } from '../../lib/password.js'
import { hit } from '../../lib/rate-limit.js'

const sha = (t: string) => createHash('sha256').update(t).digest('hex')
const Token = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{40,60}$/) })

/** Creates a one-time link and e-mails it (the worker runs this on `user_invited`). */
export async function sendInvitation(db: Db, userId: string) {
  const u = (await db.query(`SELECT u.email, u.full_name, u.status, u.valid_until, o.name AS org FROM app_user u JOIN organization o ON o.id = u.organization_id WHERE u.id = $1`, [userId])).rows[0]
  if (!u || u.status !== 'invited') return
  const token = randomBytes(32).toString('base64url')
  await db.query(`INSERT INTO user_invitation (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '7 days')`, [userId, sha(token)])
  const until = u.valid_until ? `\nYour access ends on ${new Date(u.valid_until).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' })}.` : ''
  await sendMail({
    to: u.email,
    subject: `Your ${u.org} account`,
    text: `Dear ${u.full_name},\n\nYou have been invited to Campus Intelligence at ${u.org}. Choose your password here (the link works once, for 7 days):\n${config.WEB_ORIGIN}/accept/${token}${until}\n`,
  })
}

/** Finds a live invitation by its token, across institutions: the person is not signed in yet. */
async function findInvitation(token: string) {
  const r = (
    await ownerPool.query(
      `SELECT i.id, i.organization_id, i.user_id, u.full_name, u.email, u.status, o.name AS org
         FROM user_invitation i JOIN app_user u ON u.id = i.user_id JOIN organization o ON o.id = i.organization_id
        WHERE i.token_hash = $1 AND i.used_at IS NULL AND i.expires_at > now() AND o.status = 'active'`,
      [sha(token)],
    )
  ).rows[0]
  // An expired, used or unknown link all look the same.
  if (!r || r.status !== 'invited') throw notFound('This link has expired or was already used. Ask your administrator for a new one.')
  return r
}

export async function acceptRoutes(app: FastifyInstance) {
  const pub = { config: { access: 'public' as const } }

  app.get('/api/v1/invitations/:token', pub, async (req) => {
    hit(`invite:${req.ip}`, 20, 60_000)
    const { token } = Token.parse(req.params)
    const r = await findInvitation(token)
    return { full_name: r.full_name, email: r.email, institution: r.org }
  })

  app.post('/api/v1/invitations/:token', pub, async (req) => {
    hit(`invite:${req.ip}`, 20, 60_000)
    const { token } = Token.parse(req.params)
    const { password } = z
      .object({ password: z.string().min(12, 'Use at least 12 characters.').max(200) })
      .strict()
      .parse(req.body)
    const r = await findInvitation(token)
    const hash = await hashPassword(password)
    await withTx({ organizationId: r.organization_id, actorId: r.user_id, requestId: req.id }, async (db) => {
      const used = await db.query(`UPDATE user_invitation SET used_at = now(), version = version + 1 WHERE id = $1 AND used_at IS NULL`, [r.id])
      if (!used.rowCount) throw notFound('This link has expired or was already used.')
      await db.query(`UPDATE app_user SET password_hash = $2, status = 'active', version = version + 1 WHERE id = $1 AND status = 'invited'`, [r.user_id, hash])
      // Older links for the same person stop working too.
      await db.query(`UPDATE user_invitation SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`, [r.user_id])
      await audit(db, 'user.accept_invitation', { type: 'app_user', id: r.user_id })
    })
    return { message: `Welcome, ${r.full_name}. Sign in with ${r.email} and your new password.` }
  })
}
