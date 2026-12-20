import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { withTx } from '../../db/tx.js'
import { audit } from '../../lib/audit.js'
import { ApiError, conflict, notFound } from '../../lib/errors.js'
import { publish } from '../../lib/outbox.js'
import { ifMatch, updateVersioned } from '../../lib/versioning.js'
import { masterRoutes, pick } from '../masters/engine.js'
import { importRoutes } from '../masters/import.js'
import type { MasterSpec } from '../masters/spec.js'

// Eligibility and scholarship rules (PRD §6.1 G): they differ by state,
// university and council, so they are settings with a source and a date,
// prepared by one person and approved by the registrar. Only approved rules
// valid on the day are used.

const id = z.string().uuid()
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD')
const source = z.string().trim().min(3).max(300)
const STATUS = z.enum(['draft', 'approved', 'withdrawn'])
const dates = (b: Record<string, unknown>) =>
  b.valid_to && b.valid_from && String(b.valid_to) < String(b.valid_from) ? [{ name: 'valid_to', problem: 'must not be before valid_from' }] : []
const draftOnly = { sql: `status = 'draft'`, message: 'An approved rule cannot change. Withdraw it and prepare a new version.' }
const STATE = ['status', 'approved_by', 'approved_at'] as const

export const eligibilityRules: MasterSpec = {
  path: 'eligibility-rules',
  table: 'eligibility_rule',
  object: 'eligibility_rule',
  label: 'Eligibility rules',
  columns: ['id', 'programme_id', 'kind', 'value', 'source', 'valid_from', 'valid_to', ...STATE, 'created_by', 'version', 'created_at', 'updated_at'],
  create: z.object({
    programme_id: id,
    kind: z.enum(['min_class_12_percent', 'min_age', 'max_age']),
    value: z.number().min(0).max(100),
    source,
    valid_from: date,
    valid_to: date.nullable().optional(),
  }),
  fixed: ['programme_id', 'kind'],
  check: dates,
  refs: { programme_id: 'programme' },
  editableWhen: draftOnly,
  filters: { programme_id: id.optional(), status: STATUS.optional(), kind: z.string().max(40).optional() },
  sort: `kind || ' ' || valid_from::text`,
  read: 'masters.read',
  manage: 'masters.manage',
  csv: {
    columns: ['programme_code', 'kind', 'value', 'source', 'valid_from', 'valid_to'],
    types: { value: 'num' },
    lookups: { programme_id: { from: ['programme_code'], sql: 'SELECT id FROM programme WHERE code = $1', label: 'programme' } },
    example: { programme_code: 'DCA', kind: 'min_class_12_percent', value: '50', source: 'University ordinance 14, clause 3', valid_from: '2026-07-01', valid_to: '' },
  },
}

export const scholarshipRules: MasterSpec = {
  path: 'scholarship-rules',
  table: 'scholarship_rule',
  object: 'scholarship_rule',
  label: 'Scholarship rules',
  columns: ['id', 'code', 'name', 'percent', 'applies_to_head', 'programme_id', 'source', 'valid_from', 'valid_to', ...STATE, 'created_by', 'version', 'created_at', 'updated_at'],
  create: z.object({
    code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,30}$/, 'use letters, digits or hyphens'),
    name: z.string().trim().min(3).max(120),
    percent: z.number().positive().max(100),
    applies_to_head: z.string().trim().toLowerCase().regex(/^[a-z_]{2,30}$/),
    programme_id: id.nullable().optional(),
    source,
    valid_from: date,
    valid_to: date.nullable().optional(),
  }),
  fixed: ['code'],
  check: dates,
  refs: { programme_id: 'programme' },
  editableWhen: draftOnly,
  filters: { status: STATUS.optional(), programme_id: id.optional() },
  search: ['code', 'name'],
  sort: `code || ' ' || valid_from::text`,
  read: 'masters.read',
  manage: 'masters.manage',
}

const RULES = [eligibilityRules, scholarshipRules]

export async function ruleRoutes(app: FastifyInstance) {
  for (const spec of RULES) {
    await app.register(masterRoutes(spec))
    await app.register(importRoutes(spec))

    /** Approve a draft rule: never by the person who prepared it. */
    app.post(`/api/v1/masters/${spec.path}/:id/approve`, { config: { access: 'rules.approve' } }, async (req) => {
      const { id: rid } = z.object({ id }).parse(req.params)
      const seen = ifMatch(req)
      return withTx(req.ctx(), async (db) => {
        const r = (await db.query(`SELECT * FROM ${spec.table} WHERE id = $1`, [rid])).rows[0]
        if (!r) throw notFound()
        if (r.created_by === req.auth!.userId) throw new ApiError(403, 'SAME_PERSON', 'You prepared this rule, so someone else must approve it.')
        if (r.status !== 'draft') throw conflict('NOT_DRAFT', `This rule is already ${r.status}.`)
        // An approved rule may not overlap another approved version (database exclusion → 409 OVERLAP).
        const after = await updateVersioned(db, spec.table, rid, seen, { status: 'approved', approved_by: req.auth!.userId, approved_at: new Date() })
        await audit(db, `${spec.object}.approve`, { type: spec.object, id: rid }, { before: { status: 'draft' }, after: { status: 'approved' } })
        await publish(db, 'rule_approved', { type: spec.object, id: rid }, {})
        return pick(spec, after)
      })
    })

    /** Withdraw an approved rule, e.g. when the council changes it. History keeps it. */
    app.post(`/api/v1/masters/${spec.path}/:id/withdraw`, { config: { access: 'rules.approve' } }, async (req) => {
      const { id: rid } = z.object({ id }).parse(req.params)
      const seen = ifMatch(req)
      return withTx(req.ctx(), async (db) => {
        const r = (await db.query(`SELECT status FROM ${spec.table} WHERE id = $1`, [rid])).rows[0]
        if (!r) throw notFound()
        if (r.status === 'withdrawn') throw conflict('NOT_APPROVED', 'This rule is already withdrawn.')
        const after = await updateVersioned(db, spec.table, rid, seen, { status: 'withdrawn' })
        await audit(db, `${spec.object}.withdraw`, { type: spec.object, id: rid }, { before: { status: r.status }, after: { status: 'withdrawn' } })
        return pick(spec, after)
      })
    })
  }
}

export { RULES }
