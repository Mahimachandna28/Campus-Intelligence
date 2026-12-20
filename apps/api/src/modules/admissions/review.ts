import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Db } from '../../db/pool.js'
import { withTx } from '../../db/tx.js'
import { audit } from '../../lib/audit.js'
import { conflict, unprocessable } from '../../lib/errors.js'
import { publish } from '../../lib/outbox.js'
import { ifMatch } from '../../lib/versioning.js'
import { applicationView } from './applications.js'
import { checkVersion, checklist, currentDocs, loadApp, requiredDocs, setStatus, todayIST, type AppRow } from './common.js'
import { checkEligibility, type Rule } from './eligibility.js'

/** Every required document verified, or 422 DOCUMENT_MISSING naming each one (AC2). */
export async function assertDocumentsVerified(db: Db, a: AppRow) {
  const list = checklist(await requiredDocs(db, a.programme_id), await currentDocs(db, a.id))
  const open = list.filter((c) => c.status !== 'verified')
  if (open.length) {
    throw unprocessable(
      'DOCUMENT_MISSING',
      `Not verified yet: ${open.map((c) => `${c.label} (${c.status})`).join(', ')}.`,
      open.map((c) => ({ name: c.kind, problem: c.status === 'returned' ? `returned: ${c.return_reason}` : c.status })),
    )
  }
}

/** Runs the approved rules valid today; stores each result with its source. */
export async function runEligibility(db: Db, a: AppRow) {
  const today = todayIST()
  const rules = (
    await db.query(
      `SELECT id, kind, value, source FROM eligibility_rule
        WHERE programme_id = $1 AND status = 'approved' AND valid_from <= $2::date AND (valid_to IS NULL OR valid_to >= $2::date)
        ORDER BY kind`,
      [a.programme_id, today],
    )
  ).rows as Rule[]
  const starts = (await db.query(`SELECT to_char(starts_on, 'YYYY-MM-DD') AS d FROM intake WHERE id = $1`, [a.intake_id])).rows[0].d
  // Age rules apply on the day classes start.
  const r = checkEligibility(rules, { class_12_percent: a.class_12_percent === null ? null : Number(a.class_12_percent), date_of_birth: a.date_of_birth, on: starts })
  const eligibility = { ...r, checked_at: new Date().toISOString(), rules_found: rules.length }
  await db.query(`UPDATE application SET eligibility = $2, version = version + 1 WHERE id = $1`, [a.id, JSON.stringify(eligibility)])
  a.eligibility = eligibility
  return eligibility
}

export async function reviewRoutes(app: FastifyInstance) {
  /** All documents verified → rules check. A pass makes it eligible; a failure waits for a person. */
  app.post('/api/v1/applications/:no/check-eligibility', { config: { access: 'application.write' } }, async (req) => {
    const { no } = z.object({ no: z.string().max(30) }).parse(req.params)
    const seen = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const a = await loadApp(db, no, true)
      checkVersion(a, seen)
      if (!['submitted', 'in_review'].includes(a.status)) throw conflict('WRONG_STATUS', `This application is ${a.status.replace('_', ' ')}.`)
      await assertDocumentsVerified(db, a)
      if (a.status === 'submitted') await setStatus(db, a, 'in_review', ['submitted'])
      const e = await runEligibility(db, a)
      if (e.outcome === 'eligible') await setStatus(db, a, 'eligible', ['in_review'])
      await audit(db, 'application.check_eligibility', { type: 'application', id: a.id }, { after: { outcome: e.outcome, results: e.results.map((r) => ({ kind: r.kind, passed: r.passed })) } })
      return applicationView(db, await loadApp(db, no))
    })
  })

  /** The officer recommends; the registrar decides (PRD §6.1 F7). */
  app.post('/api/v1/applications/:no/recommend', { config: { access: 'application.write' } }, async (req) => {
    const { no } = z.object({ no: z.string().max(30) }).parse(req.params)
    const seen = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const a = await loadApp(db, no, true)
      checkVersion(a, seen)
      await assertDocumentsVerified(db, a)
      if (a.status !== 'eligible') throw conflict('WRONG_STATUS', 'Check eligibility before recommending an offer.')
      if (a.recommended_by) throw conflict('ALREADY_RECOMMENDED', 'This application is already recommended.')
      await db.query(`UPDATE application SET recommended_by = current_actor(), recommended_at = now(), version = version + 1 WHERE id = $1`, [a.id])
      await audit(db, 'application.recommend', { type: 'application', id: a.id }, { after: { recommended: true } })
      await publish(db, 'offer_recommended', { type: 'application', id: a.id }, { application_no: a.application_no })
      return applicationView(db, await loadApp(db, no))
    })
  })

  /**
   * The registrar's other decisions. not_eligible confirms a failed rule; the
   * system never decides that alone (§6.1 G). more_info sends it back to review.
   */
  app.post('/api/v1/applications/:no/decide', { config: { access: 'offer.approve' } }, async (req) => {
    const { no } = z.object({ no: z.string().max(30) }).parse(req.params)
    const body = z.object({ decision: z.enum(['reject', 'more_info', 'not_eligible']), reason: z.string().trim().min(5).max(500) }).strict().parse(req.body)
    const seen = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const a = await loadApp(db, no, true)
      checkVersion(a, seen)
      const from = a.status
      if (body.decision === 'not_eligible') {
        if (a.eligibility?.outcome !== 'rule_failed') throw conflict('NO_FAILED_RULE', 'No rule failed for this application. Check eligibility first.')
        await setStatus(db, a, 'not_eligible', ['in_review'], { decision_reason: body.reason })
      } else if (body.decision === 'more_info') {
        await setStatus(db, a, 'in_review', ['eligible', 'not_eligible'], { decision_reason: body.reason, recommended_by: null, recommended_at: null })
      } else {
        await setStatus(db, a, 'rejected', ['submitted', 'in_review', 'eligible', 'not_eligible'], { decision_reason: body.reason })
      }
      await audit(db, `application.${body.decision}`, { type: 'application', id: a.id }, { before: { status: from }, after: { status: a.status, reason: body.reason } })
      await publish(db, 'application_decided', { type: 'application', id: a.id }, { application_no: a.application_no, decision: body.decision })
      return applicationView(db, await loadApp(db, no))
    })
  })
}
