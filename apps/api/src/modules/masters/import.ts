import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Db } from '../../db/pool.js'
import { withTx } from '../../db/tx.js'
import { audit } from '../../lib/audit.js'
import { CsvError, parseCsv, toCsv, type CsvRow } from '../../lib/csv.js'
import { fromDbError } from '../../lib/db-errors.js'
import { ApiError, badRequest, unprocessable } from '../../lib/errors.js'
import { idempotent } from '../../lib/idempotency.js'
import { insertMaster } from './engine.js'
import type { MasterSpec } from './spec.js'

const MAX_ROWS = 2000
const Body = z.object({ csv: z.string().min(1).max(1_000_000), dry_run: z.boolean().default(false) }).strict()

type RowProblem = { line: number; field: string; problem: string }

/** Thrown at the end of a dry run so the transaction rolls back after every check has run. */
class DryRun {
  constructor(public result: unknown) {}
}

const YES = new Set(['yes', 'y', 'true', '1'])
const NO = new Set(['no', 'n', 'false', '0'])

/** One CSV row to a request body, or the problems with it. */
async function toBody(db: Db, spec: MasterSpec, row: CsvRow): Promise<{ body?: Record<string, unknown>; problems: RowProblem[] }> {
  const csv = spec.csv!
  const problems: RowProblem[] = []
  const add = (field: string, problem: string) => problems.push({ line: row.line, field, problem })
  const body: Record<string, unknown> = {}
  const sources = new Set(Object.values(csv.lookups ?? {}).flatMap((l) => l.from))

  for (const [col, raw] of Object.entries(row.values)) {
    if (sources.has(col) || raw === '') continue
    const type = csv.types?.[col]
    if (type === 'int' || type === 'num') {
      const n = Number(raw.replace(/,/g, ''))
      if (!Number.isFinite(n) || (type === 'int' && !Number.isInteger(n))) add(col, `"${raw}" is not a ${type === 'int' ? 'whole number' : 'number'}`)
      else body[col] = n
    } else if (type === 'bool') {
      const v = raw.toLowerCase()
      if (YES.has(v)) body[col] = true
      else if (NO.has(v)) body[col] = false
      else add(col, `"${raw}" should be yes or no`)
    } else if (type === 'list') body[col] = raw.split(';').map((s) => s.trim()).filter(Boolean)
    else body[col] = raw
  }

  for (const [field, l] of Object.entries(csv.lookups ?? {})) {
    const values = l.from.map((c) => row.values[c] ?? '')
    if (values.every((v) => v === '')) continue
    const found = (await db.query(l.sql, values)).rows[0]
    if (found) body[field] = found.id
    else add(l.from.join(' + '), `no ${l.label} "${values.join(' ')}"`)
  }

  const parsed = spec.create.safeParse(body)
  if (!parsed.success) {
    for (const i of parsed.error.issues) {
      const field = String(i.path[0] ?? '(row)')
      // Name the column the person typed, not the internal link field.
      const lookup = csv.lookups?.[field]
      const name = lookup ? lookup.from.join(' + ') : field
      // A value already reported as unreadable is not reported again as missing.
      if (problems.some((p) => p.field === name)) continue
      // "kitchen" should be one of: classroom, laboratory, … reads better than the validator's text.
      const allowed = (i as { values?: unknown[] }).values
      add(name, i.code === 'invalid_value' && allowed ? `"${row.values[field] ?? ''}" should be one of: ${allowed.join(', ')}` : i.message)
    }
  }
  return parsed.success && !problems.length ? { body: parsed.data as Record<string, unknown>, problems } : { problems }
}

/**
 * Import is all or nothing (PRD §5.1): every row is checked, every problem is
 * reported with its line, and nothing is saved unless every row is good. A
 * dry run does the same work, including the database rules, then rolls back.
 */
async function runImport(db: Db, spec: MasterSpec, text: string, dryRun: boolean) {
  let parsed
  try {
    parsed = parseCsv(text)
  } catch (e) {
    if (e instanceof CsvError) throw unprocessable('BAD_CSV', `Line ${e.line}: ${e.message}`)
    throw e
  }
  const allowed = new Set(spec.csv!.columns)
  const unknown = parsed.header.filter((h) => !allowed.has(h))
  if (unknown.length) {
    throw badRequest('UNKNOWN_COLUMN', `Unknown column: ${unknown.join(', ')}. Download the template for the expected columns.`,
      unknown.map((name) => ({ name, problem: 'not a column for this import' })))
  }
  if (!parsed.rows.length) throw unprocessable('BAD_CSV', 'The file has a header but no rows.')
  if (parsed.rows.length > MAX_ROWS) throw unprocessable('TOO_MANY_ROWS', `At most ${MAX_ROWS} rows in one file.`)

  const problems: RowProblem[] = []
  const created: Record<string, unknown>[] = []
  for (const row of parsed.rows) {
    const r = await toBody(db, spec, row)
    problems.push(...r.problems)
    if (!r.body) continue
    // A savepoint per row lets later rows still be checked after one is refused.
    await db.query('SAVEPOINT import_row')
    try {
      created.push(await insertMaster(db, spec, r.body))
      await db.query('RELEASE SAVEPOINT import_row')
    } catch (e) {
      await db.query('ROLLBACK TO SAVEPOINT import_row')
      const err = fromDbError(e) ?? e
      if (!(err instanceof ApiError)) throw e
      if (err.fields.length && err.code === 'INVALID') err.fields.forEach((f) => problems.push({ line: row.line, field: f.name, problem: f.problem }))
      else problems.push({ line: row.line, field: '(row)', problem: err.message })
    }
  }

  if (problems.length) {
    throw new ApiError(422, 'BAD_ROWS', `${new Set(problems.map((p) => p.line)).size} row(s) need fixing. Nothing was saved.`,
      problems.slice(0, 200).map((p) => ({ name: `row ${p.line} · ${p.field}`, problem: p.problem })),
      { rows: problems.slice(0, 200) })
  }
  const result = { dry_run: dryRun, rows: parsed.rows.length, created: created.length, items: created.slice(0, 20) }
  if (dryRun) throw new DryRun(result)
  await audit(db, `${spec.object}.import`, { type: spec.object }, { after: { rows: created.length } })
  return result
}

/** POST /api/v1/masters/{path}/import and GET .../template for kinds that take CSV. */
export function importRoutes(spec: MasterSpec) {
  const base = `/api/v1/masters/${spec.path}`
  return async (app: FastifyInstance) => {
    if (!spec.csv) return
    const csv = spec.csv

    app.get(`${base}/template`, { config: { access: spec.read } }, async (_req, reply) =>
      reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="${spec.path}-template.csv"`)
        .send(toCsv(csv.columns, [csv.example])),
    )

    app.post(`${base}/import`, { config: { access: spec.manage }, bodyLimit: 1_200_000 }, async (req, reply) => {
      const body = Body.parse(req.body)
      if (body.dry_run) {
        try {
          await withTx(req.ctx(), (db) => runImport(db, spec, body.csv, true))
        } catch (e) {
          if (e instanceof DryRun) return e.result
          throw e
        }
      }
      return idempotent(req, reply, async (db) => ({ status: 201, body: await runImport(db, spec, body.csv, false) }))
    })
  }
}
