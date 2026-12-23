import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { withTx } from '../../db/tx.js'
import { audit } from '../../lib/audit.js'
import { now } from '../../lib/clock.js'
import { toCsv } from '../../lib/csv.js'
import { ApiError, conflict, notFound } from '../../lib/errors.js'
import { publish } from '../../lib/outbox.js'
import { ifMatch } from '../../lib/versioning.js'
import { can } from '../../auth/permissions.js'
import { runTask } from '../../ai/gateway.js'
import { answerPolicy } from '../../ai/prompts.js'
import { istDate } from '../campus/core.js'
import { FIXED_CONTACTS, audienceOf, checkAnswer, cite, isSafetyQuestion, search, splitPassages, type Passage } from './core.js'

/** Who to ask when no approved policy answers (§6.6 F6). */
const GENERAL_CONTACT = { office: 'Registrar office', contact: 'registrar@malwainstitute.example · 0731-400-1000 · Monday to Saturday, 10:00 to 17:00' }
const Code = z.string().regex(/^[A-Z0-9-]{2,30}$/)

const sourceOf = (p: Passage) => ({
  n: p.n,
  passage_id: p.passage_id,
  code: p.code,
  policy: p.policy,
  version: p.version,
  valid_from: p.valid_from,
  section: p.section,
  heading: p.heading,
  text: p.body,
  office: p.owner_office,
  contact: p.contact,
})

export async function knowledgeRoutes(app: FastifyInstance) {
  /**
   * Ask a question (§6.6 F3–F9). Safety questions get fixed contacts. The
   * search sees only what this role may read today. A model writes from those
   * passages only, and the server checks the answer; without a model, or if
   * the answer fails the checks, the passages are shown as search results.
   */
  app.post('/api/v1/policies/ask', { config: { access: 'policy.ask' } }, async (req) => {
    const { question } = z.object({ question: z.string().trim().min(3).max(500) }).strict().parse(req.body)
    const audience = audienceOf(req.auth!.roles)
    const today = istDate(now())
    return withTx(req.ctx(), async (db) => {
      const id = randomUUID()
      const save = (outcome: string, passages: Passage[], answer: unknown, callId: string | null) =>
        db.query(`INSERT INTO policy_question (id, question, asker_role, outcome, passage_ids, answer, ai_call_id) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [
          id,
          question,
          audience,
          outcome,
          passages.map((p) => p.passage_id),
          answer === null ? null : JSON.stringify(answer),
          callId,
        ])
      if (isSafetyQuestion(question)) {
        await save('fixed_contact', [], null, null)
        return { question_id: id, outcome: 'fixed_contact', message: 'Please contact these people now. They are available to help, and this page cannot.', contacts: FIXED_CONTACTS, sources: [] }
      }
      const passages = await search(db, question, audience, today)
      if (!passages.length) {
        await save('not_found', [], null, null)
        return { question_id: id, outcome: 'not_found', message: 'I could not find this in the approved policies.', contact: GENERAL_CONTACT, sources: [] }
      }
      const content = `Question: ${question}\n\n${passages.map((p) => `[${p.n}] ${cite(p)}\n${p.body}`).join('\n\n')}`
      let out: Awaited<ReturnType<typeof runTask<import('../../ai/prompts.js').PolicyAnswer>>>
      try {
        out = await runTask(db, answerPolicy, [{ type: 'text', text: content }], { object: { type: 'policy_question', id }, check: (a) => checkAnswer(a, passages) })
      } catch (e) {
        // Today's AI money is spent: the search results still help.
        if (e instanceof ApiError && e.code === 'DAILY_AI_LIMIT') out = { mode: 'manual', call_id: null, reason: e.message }
        else throw e
      }
      const sources = passages.map(sourceOf)
      const top = passages[0]
      if (out.mode === 'manual') {
        await save('search_only', passages, null, out.call_id)
        return { question_id: id, outcome: 'search_only', message: 'These sections of the approved policies match your question. Open one to read the rule.', reason: out.reason.replace(/ Type the values from the document\.$/, ''), sources, contact: { office: top.owner_office, contact: top.contact } }
      }
      if (!out.output.found) {
        await save('not_found', passages, out.output, out.call_id)
        return { question_id: id, outcome: 'not_found', message: 'I could not find this in the approved policies.', contact: GENERAL_CONTACT, sources: [] }
      }
      const used = new Set(out.output.sentences.flatMap((s) => s.sources))
      await save('answered', passages, out.output, out.call_id)
      return {
        question_id: id,
        outcome: 'answered',
        sentences: out.output.sentences,
        sources: sources.filter((s) => used.has(s.n)),
        contact: { office: top.owner_office, contact: top.contact },
        message: `This explains the rule. ${top.owner_office} decides your case.`,
      }
    })
  })

  app.post('/api/v1/policies/questions/:id/feedback', { config: { access: 'policy.ask' } }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params)
    const { helpful } = z.object({ helpful: z.boolean() }).strict().parse(req.body)
    return withTx(req.ctx(), async (db) => {
      const r = await db.query(`UPDATE policy_question SET helpful = $2, updated_at = now() WHERE id = $1 AND helpful IS NULL AND created_at > now() - interval '1 day'`, [id, helpful])
      if (!r.rowCount) throw notFound('This question cannot take feedback any more.')
      return { message: 'Thank you. The registrar sees which answers did not help.' }
    })
  })

  /** The policies this person may read today; staff who approve also see drafts and history. */
  app.get('/api/v1/policies', { config: { access: 'policy.ask' } }, async (req) => {
    const audience = audienceOf(req.auth!.roles)
    const editor = can(req.auth!.roles, 'policy.approve')
    return withTx(req.ctx(), async (db) => {
      const rows = (
        await db.query(
          `SELECT d.code, d.title, d.owner_office, d.contact, v.id AS version_id, v.number, v.status, v.audience, to_char(v.valid_from, 'YYYY-MM-DD') AS valid_from,
                  to_char(v.valid_to, 'YYYY-MM-DD') AS valid_to, v.version, v.source_name,
                  (v.status = 'approved' AND v.valid_from <= $2::date AND (v.valid_to IS NULL OR v.valid_to >= $2::date)) AS current,
                  (SELECT json_agg(json_build_object('section', p.section, 'heading', p.heading) ORDER BY p.seq) FROM policy_passage p WHERE p.version_id = v.id) AS sections
             FROM policy_version v JOIN policy_document d ON d.id = v.document_id
            WHERE ($3 OR (v.status = 'approved' AND $1 = ANY(v.audience) AND ($1 = 'staff' OR (v.valid_from <= $2::date AND (v.valid_to IS NULL OR v.valid_to >= $2::date)))))
            ORDER BY d.title, v.number DESC`,
          [audience, istDate(now()), editor],
        )
      ).rows
      return { items: rows, audience, can_edit: editor }
    })
  })

  /** One section, to open from an answer (§6.6 J). The same filters as search; old versions for staff only. */
  app.get('/api/v1/policies/:code/versions/:number/sections/:section', { config: { access: 'policy.ask' } }, async (req) => {
    const p = z.object({ code: Code, number: z.coerce.number().int().min(1), section: z.string().regex(/^\d+(\.\d+)*$/) }).parse(req.params)
    const audience = audienceOf(req.auth!.roles)
    return withTx(req.ctx(), async (db) => {
      const row = (
        await db.query(
          `SELECT d.code, d.title, d.owner_office, d.contact, v.number, v.status, to_char(v.valid_from, 'YYYY-MM-DD') AS valid_from, to_char(v.valid_to, 'YYYY-MM-DD') AS valid_to,
                  p.section, p.heading, p.body, p.audience,
                  (v.status = 'approved' AND v.valid_from <= $5::date AND (v.valid_to IS NULL OR v.valid_to >= $5::date)) AS current
             FROM policy_passage p JOIN policy_version v ON v.id = p.version_id JOIN policy_document d ON d.id = v.document_id
            WHERE d.code = $1 AND v.number = $2 AND p.section = $3 AND v.status = 'approved' AND $4 = ANY(p.audience)`,
          [p.code, p.number, p.section, audience, istDate(now())],
        )
      ).rows[0]
      if (!row || (!row.current && audience !== 'staff')) throw notFound('No such section.')
      return row
    })
  })

  /** A new version as a draft, split into passages by its numbered headings (§6.6 F1). */
  app.post('/api/v1/policies', { config: { access: 'policy.approve' } }, async (req, reply) => {
    const b = z
      .object({
        code: Code,
        title: z.string().trim().min(3).max(160),
        owner_office: z.string().trim().min(3).max(80),
        contact: z.string().trim().min(3).max(160),
        audience: z.array(z.enum(['student', 'guardian', 'staff'])).min(1).max(3),
        source_name: z.string().trim().max(160).optional(),
        text: z.string().min(20).max(60_000),
      })
      .strict()
      .parse(req.body)
    const sections = splitPassages(b.text)
    const out = await withTx(req.ctx(), async (db) => {
      const doc = (
        await db.query(
          `INSERT INTO policy_document (code, title, owner_office, contact) VALUES ($1, $2, $3, $4)
           ON CONFLICT (organization_id, code) DO UPDATE SET title = EXCLUDED.title, owner_office = EXCLUDED.owner_office, contact = EXCLUDED.contact, version = policy_document.version + 1
           RETURNING id`,
          [b.code, b.title, b.owner_office, b.contact],
        )
      ).rows[0]
      if ((await db.query(`SELECT 1 FROM policy_version WHERE document_id = $1 AND status = 'draft'`, [doc.id])).rowCount) throw conflict('DRAFT_EXISTS', 'This policy already has a draft. Approve or withdraw it first.')
      const number = (await db.query(`SELECT coalesce(max(number), 0) + 1 AS n FROM policy_version WHERE document_id = $1`, [doc.id])).rows[0].n
      const v = (await db.query(`INSERT INTO policy_version (document_id, number, audience, source_name) VALUES ($1, $2, $3, $4) RETURNING id, version`, [doc.id, number, b.audience, b.source_name ?? null])).rows[0]
      for (const [i, s] of sections.entries()) {
        await db.query(`INSERT INTO policy_passage (version_id, seq, section, heading, body, audience) VALUES ($1, $2, $3, $4, $5, $6)`, [v.id, i + 1, s.section, s.heading, s.body, b.audience])
      }
      await audit(db, 'policy.draft', { type: 'policy_version', id: v.id }, { after: { code: b.code, number, sections: sections.length } })
      return { id: v.id, version: v.version, number, sections: sections.map((s) => ({ section: s.section, heading: s.heading })), message: `Version ${number} saved as a draft with ${sections.length} sections.` }
    })
    return reply.code(201).send(out)
  })

  /** The registrar approves with a start date; the old version ends the day before (§6.6 F2). */
  app.post('/api/v1/policies/versions/:id/approve', { config: { access: 'policy.approve' } }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params)
    const { valid_from } = z.object({ valid_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).strict().parse(req.body)
    const version = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const v = (await db.query(`SELECT v.*, d.code FROM policy_version v JOIN policy_document d ON d.id = v.document_id WHERE v.id = $1 FOR UPDATE OF v`, [id])).rows[0]
      if (!v) throw notFound('No such version.')
      if (v.version !== version) throw conflict('VERSION_CONFLICT', 'Someone changed this version. Reload it.', { current_version: v.version })
      if (v.status !== 'draft') throw conflict('NOT_DRAFT', `Version ${v.number} is already ${v.status}.`)
      const prev = (await db.query(`SELECT id, number, to_char(valid_from, 'YYYY-MM-DD') AS valid_from FROM policy_version WHERE document_id = $1 AND status = 'approved' AND (valid_to IS NULL OR valid_to >= $2::date) ORDER BY valid_from DESC`, [v.document_id, valid_from])).rows
      if (prev.some((p) => p.valid_from >= valid_from)) throw conflict('STARTS_TOO_EARLY', `Version ${prev[0].number} starts on or after ${valid_from}. Choose a later start date.`)
      for (const p of prev) await db.query(`UPDATE policy_version SET valid_to = $2::date - 1, version = version + 1 WHERE id = $1`, [p.id, valid_from])
      await db.query(`UPDATE policy_version SET status = 'approved', valid_from = $2, approved_by = current_actor(), approved_at = now(), version = version + 1 WHERE id = $1`, [id, valid_from])
      await audit(db, 'policy.approve', { type: 'policy_version', id }, { before: { status: 'draft' }, after: { status: 'approved', valid_from, ended: prev.map((p) => p.number) } })
      await publish(db, 'policy_approved', { type: 'policy_version', id }, { code: v.code, number: v.number, valid_from })
      return { message: `${v.code} version ${v.number} applies from ${valid_from}.${prev.length ? ` Version ${prev.map((p) => p.number).join(', ')} ends the day before.` : ''}` }
    })
  })

  /** Questions people asked, without names (§6.6 H): which found nothing, which did not help. */
  app.get('/api/v1/policies/questions', { config: { access: 'policy.approve' } }, async (req, reply) => {
    const q = z.object({ outcome: z.enum(['answered', 'search_only', 'not_found', 'fixed_contact']).optional(), format: z.enum(['json', 'csv']).default('json') }).parse(req.query)
    const rows = await withTx(req.ctx(), async (db) =>
      (
        await db.query(
          `SELECT id, question, asker_role, outcome, helpful, cardinality(passage_ids) AS passages, to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') AS asked_at
             FROM policy_question WHERE ($1::text IS NULL OR outcome = $1) ORDER BY created_at DESC LIMIT 500`,
          [q.outcome ?? null],
        )
      ).rows,
    )
    if (q.format === 'csv') {
      const h = ['asked_at', 'asker_role', 'outcome', 'helpful', 'question'] as const
      reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="policy-questions.csv"')
      return toCsv(h, rows.map((r) => Object.fromEntries(h.map((k) => [k, String(r[k] ?? '')]))))
    }
    const counts = rows.reduce<Record<string, number>>((m, r) => ({ ...m, [r.outcome]: (m[r.outcome] ?? 0) + 1 }), {})
    return { items: rows, counts, not_helpful: rows.filter((r) => r.helpful === false).length }
  })
}
