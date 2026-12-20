import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { withTx } from '../../db/tx.js'
import { audit } from '../../lib/audit.js'
import { conflict, notFound } from '../../lib/errors.js'
import { idempotent } from '../../lib/idempotency.js'
import { parseList, page } from '../../lib/pagination.js'
import { ifMatch, updateVersioned } from '../../lib/versioning.js'
import { Address, Guardian, createApplication, mobile } from './applications.js'

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD')
const FIELDS = `e.id, e.full_name, e.mobile, to_char(e.date_of_birth, 'YYYY-MM-DD') AS date_of_birth, e.programme_id, e.source, e.owner_id,
  to_char(e.next_contact_on, 'YYYY-MM-DD') AS next_contact_on, e.note, e.status, e.application_id, e.version, e.created_at`

/**
 * Enquiries (PRD §6.1 F1–F2): by form, phone or walk-in. The same mobile, or
 * the same name and birth date, is shown as a possible repeat, never merged
 * by itself.
 */
export async function enquiryRoutes(app: FastifyInstance) {
  app.post('/api/v1/enquiries', { config: { access: 'application.write' } }, async (req, reply) => {
    const body = z
      .object({
        full_name: z.string().trim().min(2).max(120),
        mobile,
        date_of_birth: date.optional(),
        programme_id: z.string().uuid().optional(),
        source: z.enum(['form', 'phone', 'walk_in']),
        next_contact_on: date.optional(),
        note: z.string().trim().max(1000).optional(),
      })
      .strict()
      .parse(req.body)
    return idempotent(req, reply, async (db) => {
      const repeats = (
        await db.query(
          `SELECT 'enquiry' AS kind, id::text AS ref, full_name, status FROM enquiry WHERE mobile = $1 OR (lower(full_name) = lower($2) AND date_of_birth = $3)
           UNION ALL
           SELECT 'application', application_no, full_name, status FROM application WHERE mobile = $1 OR (lower(full_name) = lower($2) AND date_of_birth = $3)
           LIMIT 10`,
          [body.mobile, body.full_name, body.date_of_birth ?? null],
        )
      ).rows
      // The person who takes the call becomes the owner (§6.1 F2).
      const { rows } = await db.query(
        `INSERT INTO enquiry (full_name, mobile, date_of_birth, programme_id, source, owner_id, next_contact_on, note)
         VALUES ($1, $2, $3, $4, $5, current_actor(), $6, $7) RETURNING id`,
        [body.full_name, body.mobile, body.date_of_birth ?? null, body.programme_id ?? null, body.source, body.next_contact_on ?? null, body.note ?? null],
      )
      const e = (await db.query(`SELECT ${FIELDS} FROM enquiry e WHERE id = $1`, [rows[0].id])).rows[0]
      await audit(db, 'enquiry.create', { type: 'enquiry', id: e.id }, { after: { full_name: e.full_name, source: e.source } })
      return { status: 201, body: { ...e, possible_repeats: repeats } }
    })
  })

  app.get('/api/v1/enquiries', { config: { access: 'application.read' } }, async (req) => {
    const { page_size, filters, after } = parseList(req.query, {
      status: z.enum(['open', 'converted', 'closed']).optional(),
      owner: z.union([z.literal('me'), z.string().uuid()]).optional(),
      due: z.enum(['today', 'overdue']).optional(),
    })
    const rows = await withTx(req.ctx(), async (db) => {
      const where = ['true']
      const args: unknown[] = []
      if (filters.status) where.push(`e.status = $${args.push(filters.status)}`)
      if (filters.owner === 'me') where.push('e.owner_id = current_actor()')
      else if (filters.owner) where.push(`e.owner_id = $${args.push(filters.owner)}`)
      if (filters.due === 'today') where.push(`e.next_contact_on = (now() AT TIME ZONE 'Asia/Kolkata')::date`)
      if (filters.due === 'overdue') where.push(`e.next_contact_on < (now() AT TIME ZONE 'Asia/Kolkata')::date AND e.status = 'open'`)
      if (after) where.push(`(e.created_at::text, e.id) < ($${args.push(after.k)}, $${args.push(after.id)}::uuid)`)
      args.push(page_size + 1)
      return (await db.query(`SELECT ${FIELDS}, e.created_at::text AS sort_key FROM enquiry e WHERE ${where.join(' AND ')} ORDER BY e.created_at::text DESC, e.id DESC LIMIT $${args.length}`, args)).rows
    })
    const out = page(rows, page_size, (r) => ({ k: r.sort_key, id: r.id }))
    return { ...out, items: out.items.map(({ sort_key: _s, ...r }) => r) }
  })

  app.patch('/api/v1/enquiries/:id', { config: { access: 'application.write' } }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params)
    const body = z
      .object({
        owner_id: z.string().uuid().optional(),
        next_contact_on: date.nullable().optional(),
        note: z.string().trim().max(1000).nullable().optional(),
        status: z.literal('closed').optional(),
      })
      .strict()
      .refine((b) => Object.keys(b).length > 0, 'Nothing to change')
      .parse(req.body)
    const seen = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const before = (await db.query(`SELECT ${FIELDS} FROM enquiry e WHERE id = $1`, [id])).rows[0]
      if (!before) throw notFound()
      if (before.status === 'converted') throw conflict('WRONG_STATUS', 'This enquiry is already an application.')
      await updateVersioned(db, 'enquiry', id, seen, body)
      await audit(db, 'enquiry.update', { type: 'enquiry', id }, { before: Object.fromEntries(Object.keys(body).map((k) => [k, before[k]])), after: body })
      return (await db.query(`SELECT ${FIELDS} FROM enquiry e WHERE id = $1`, [id])).rows[0]
    })
  })

  /** The enquiry becomes application APP-2026-0187 (§3.2). */
  app.post('/api/v1/enquiries/:id/convert', { config: { access: 'application.write' } }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params)
    const body = z
      .object({
        programme_id: z.string().uuid(),
        intake: z.string(),
        date_of_birth: date,
        address: Address,
        class_12_percent: z.number().min(0).max(100).optional(),
        guardian: Guardian.optional(),
      })
      .strict()
      .parse(req.body)
    return idempotent(req, reply, async (db) => {
      const e = (await db.query(`SELECT id, full_name, mobile, status FROM enquiry WHERE id = $1 FOR UPDATE`, [id])).rows[0]
      if (!e) throw notFound()
      if (e.status !== 'open') throw conflict('WRONG_STATUS', `This enquiry is ${e.status}.`)
      const created = await createApplication(db, { ...body, full_name: e.full_name, mobile: e.mobile }, 'staff', e.id)
      await db.query(`UPDATE application SET owner_id = (SELECT owner_id FROM enquiry WHERE id = $1) WHERE id = $2`, [id, created.id])
      await db.query(`UPDATE enquiry SET status = 'converted', application_id = $2, date_of_birth = $3, version = version + 1 WHERE id = $1`, [id, created.id, body.date_of_birth])
      await audit(db, 'enquiry.convert', { type: 'enquiry', id }, { after: { application_no: created.application_no } })
      return { status: 201, body: created }
    })
  })
}
