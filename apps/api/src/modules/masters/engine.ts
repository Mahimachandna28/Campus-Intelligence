import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Db } from '../../db/pool.js'
import { withTx } from '../../db/tx.js'
import { audit, diff } from '../../lib/audit.js'
import { conflict, notFound, unprocessable, type FieldProblem } from '../../lib/errors.js'
import { idempotent } from '../../lib/idempotency.js'
import { publish } from '../../lib/outbox.js'
import { parseList, page } from '../../lib/pagination.js'
import { ifMatch, updateVersioned } from '../../lib/versioning.js'
import type { MasterSpec } from './spec.js'

const Params = z.object({ id: z.string().uuid() })

export const pick = (spec: MasterSpec, row: Record<string, unknown>) => Object.fromEntries(spec.columns.map((c) => [c, row[c]]))

/** Refuses links to records this organization cannot see (see MasterSpec.refs). */
export async function checkRefs(db: Db, spec: MasterSpec, body: Record<string, unknown>): Promise<FieldProblem[]> {
  const problems: FieldProblem[] = []
  for (const [field, table] of Object.entries(spec.refs ?? {})) {
    const v = body[field]
    if (v === undefined || v === null) continue
    const { rowCount } = await db.query(`SELECT 1 FROM ${table} WHERE id = $1`, [v])
    if (!rowCount) problems.push({ name: field, problem: 'no such record' })
  }
  return problems
}

/** Insert one record with history and an event. Used by create and by CSV import. */
export async function insertMaster(db: Db, spec: MasterSpec, body: Record<string, unknown>) {
  const problems = [...(spec.check?.(body) ?? []), ...(await checkRefs(db, spec, body))]
  if (problems.length) throw unprocessable('INVALID', 'Some values are not acceptable.', problems)
  const cols = Object.keys(body).filter((k) => body[k] !== undefined)
  const server = Object.entries(spec.serverValues ?? {})
  const names = [...cols, ...server.map(([c]) => c)]
  const values = [...cols.map((_, i) => `$${i + 1}`), ...server.map(([, sql]) => sql)]
  const { rows } = await db.query(
    `INSERT INTO ${spec.table} (${names.join(', ')}) VALUES (${values.join(', ')}) RETURNING *`,
    cols.map((c) => body[c]),
  )
  const row = pick(spec, rows[0])
  await audit(db, `${spec.object}.create`, { type: spec.object, id: row.id as string }, { after: row })
  await publish(db, 'master_changed', { type: spec.object, id: row.id as string }, { change: 'created' })
  return row
}

/** List, read, create and change for one kind of master record. */
export function masterRoutes(spec: MasterSpec) {
  const base = `/api/v1/masters/${spec.path}`
  const fields = spec.columns.join(', ')
  const patchable = Object.fromEntries(
    Object.entries(spec.create.shape)
      .filter(([k]) => !spec.fixed?.includes(k))
      .map(([k, s]) => [k, (s as z.ZodType).optional()]),
  )
  const Patch = z
    .object(patchable)
    .strict()
    .refine((b) => Object.keys(b).length > 0, 'Nothing to change')

  return async (app: FastifyInstance) => {
    app.get(base, { config: { access: spec.read } }, async (req) => {
      const { page_size, filters, after } = parseList(req.query, {
        ...spec.filters,
        ...(spec.search ? { q: z.string().trim().min(1).max(100).optional() } : {}),
      })
      const rows = await withTx(req.ctx(), async (db) => {
        const where: string[] = ['true']
        const args: unknown[] = []
        for (const [k, v] of Object.entries(filters)) {
          if (v === undefined || k === 'q') continue
          where.push(`${k} = $${args.push(v)}`)
        }
        const q = (filters as { q?: string }).q
        if (q && spec.search) {
          const n = args.push(`%${q}%`)
          where.push(`(${spec.search.map((c) => `${c}::text ILIKE $${n}`).join(' OR ')})`)
        }
        if (after) where.push(`((${spec.sort}), id) > ($${args.push(after.k)}, $${args.push(after.id)}::uuid)`)
        args.push(page_size + 1)
        const sql = `SELECT ${fields}, (${spec.sort}) AS sort_key FROM ${spec.table} WHERE ${where.join(' AND ')} ORDER BY (${spec.sort}), id LIMIT $${args.length}`
        return (await db.query(sql, args)).rows
      })
      const out = page(rows, page_size, (r) => ({ k: String(r.sort_key), id: r.id }))
      return { ...out, items: out.items.map((r) => pick(spec, r)) }
    })

    app.get(`${base}/:id`, { config: { access: spec.read } }, async (req) => {
      const { id } = Params.parse(req.params)
      const row = await withTx(req.ctx(), async (db) => (await db.query(`SELECT ${fields} FROM ${spec.table} WHERE id = $1`, [id])).rows[0])
      if (!row) throw notFound()
      return row
    })

    app.post(base, { config: { access: spec.manage } }, async (req, reply) => {
      const body = spec.create.parse(req.body) as Record<string, unknown>
      return idempotent(req, reply, async (db) => ({ status: 201, body: await insertMaster(db, spec, body) }))
    })

    app.patch(`${base}/:id`, { config: { access: spec.manage } }, async (req) => {
      const { id } = Params.parse(req.params)
      const body = Patch.parse(req.body) as Record<string, unknown>
      const seen = ifMatch(req)
      return withTx(req.ctx(), async (db) => {
        const before = (await db.query(`SELECT ${fields} FROM ${spec.table} WHERE id = $1`, [id])).rows[0]
        if (!before) throw notFound()
        if (spec.editableWhen) {
          const ok = (await db.query(`SELECT 1 FROM ${spec.table} WHERE id = $1 AND ${spec.editableWhen.sql}`, [id])).rowCount
          if (!ok) throw conflict('LOCKED', spec.editableWhen.message)
        }
        const problems = [...(spec.check?.({ ...before, ...body }) ?? []), ...(await checkRefs(db, spec, body))]
        if (problems.length) throw unprocessable('INVALID', 'Some values are not acceptable.', problems)
        const after = pick(spec, await updateVersioned(db, spec.table, id, seen, body))
        const keys = Object.keys(body)
        const changed = diff(Object.fromEntries(keys.map((k) => [k, before[k]])), Object.fromEntries(keys.map((k) => [k, after[k]])))
        await audit(db, `${spec.object}.update`, { type: spec.object, id }, changed)
        await publish(db, 'master_changed', { type: spec.object, id }, { change: 'updated', fields: Object.keys(changed.after) })
        return after
      })
    })
  }
}
