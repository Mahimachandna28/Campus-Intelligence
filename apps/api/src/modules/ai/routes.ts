import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { aiEnabled, runTask, spentToday } from '../../ai/gateway.js'
import { readMarksheet, type MarksheetOutput } from '../../ai/prompts.js'
import { config } from '../../config.js'
import { withTx } from '../../db/tx.js'
import { audit } from '../../lib/audit.js'
import { conflict, unprocessable } from '../../lib/errors.js'
import { getFile } from '../../lib/storage.js'
import { loadApp } from '../admissions/common.js'

const normalise = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '')

/** Business checks after the schema check (PRD §13.3): values must be possible. */
export function checkMarksheet(o: MarksheetOutput, today = new Date()): string[] {
  const p: string[] = []
  if (!o.readable) p.push('not a readable class 12 mark sheet')
  if (o.percent !== null && (o.percent < 0 || o.percent > 100)) p.push(`percentage ${o.percent} is outside 0–100`)
  if (o.total_obtained !== null && o.total_maximum !== null && (o.total_maximum <= 0 || o.total_obtained > o.total_maximum)) p.push('marks obtained are more than the maximum')
  if (o.issued_on !== null) {
    const d = new Date(`${o.issued_on}T00:00:00Z`)
    if (Number.isNaN(d.getTime()) || d > today || d.getUTCFullYear() < 1980) p.push(`issue date ${o.issued_on} is not possible`)
  }
  if (o.readable && !o.name_on_document?.trim()) p.push('no name found')
  return p
}

export async function aiRoutes(app: FastifyInstance) {
  /**
   * Document Reader (PRD §13.1): suggests the fields of one mark sheet. The
   * suggestion is saved beside the document; nothing reaches the application
   * until an officer verifies the values against the image.
   */
  app.post('/api/v1/ai/applications/:no/documents/:id/read', { config: { access: 'document.verify' } }, async (req) => {
    const { no, id } = z.object({ no: z.string().max(30), id: z.string().uuid() }).parse(req.params)
    return withTx(req.ctx(), async (db) => {
      const a = await loadApp(db, no)
      const d = (await db.query(`SELECT id, kind, status, mime, file_key, version FROM application_document WHERE id = $1 AND application_id = $2 FOR UPDATE`, [id, a.id])).rows[0]
      if (!d) throw unprocessable('NOT_FOUND', 'No such document on this application.', [])
      if (d.kind !== 'class_12_marksheet') throw unprocessable('NOT_SUPPORTED', 'The reader only reads class 12 mark sheets for now.', [{ name: 'kind', problem: 'not supported' }])
      if (d.status === 'verified') throw conflict('ALREADY_VERIFIED', 'This document is already verified.')
      if (!aiEnabled()) return { mode: 'manual', reason: 'Reading by AI is off here. Type the values from the document.', version: d.version }
      const file = await getFile(d.file_key).catch(() => null)
      if (!file) return { mode: 'manual', reason: 'The file could not be opened. Type the values from the document.', version: d.version }
      const data = file.toString('base64')
      const block = d.mime === 'application/pdf' ? ({ type: 'pdf', data } as const) : ({ type: 'image', mime: d.mime, data } as const)
      const r = await runTask(db, readMarksheet, [block, { type: 'text', text: 'Read this mark sheet.' }], { object: { type: 'application_document', id }, check: (o) => checkMarksheet(o) })
      if (r.mode === 'manual') return { mode: 'manual', reason: r.reason, version: d.version }
      const o = r.output
      // A percentage that is not printed is worked out here, by a rule, never by the model.
      const percent = o.percent ?? (o.total_obtained !== null && o.total_maximum ? Math.round((o.total_obtained / o.total_maximum) * 10000) / 100 : null)
      const suggested = {
        ...(o.name_on_document ? { name_on_document: o.name_on_document } : {}),
        ...(percent !== null ? { percent } : {}),
        ...(o.issued_on ? { issued_on: o.issued_on } : {}),
        _ai: { call_id: r.call_id, task: readMarksheet.name, prompt_version: readMarksheet.version, board: o.board, boxes: o.boxes, unsure: o.unsure, percent_from_totals: o.percent === null && percent !== null },
      }
      const v = (await db.query(`UPDATE application_document SET suggested = $2, version = version + 1 WHERE id = $1 RETURNING version`, [id, JSON.stringify(suggested)])).rows[0].version
      await audit(db, 'document.ai_read', { type: 'application_document', id }, { after: { call_id: r.call_id } })
      return { mode: 'ai', suggested, version: v, name_matches: o.name_on_document ? normalise(o.name_on_document) === normalise(a.full_name) : null }
    })
  })

  /** AI use for administrators: spend against the daily limit, and how often people accept what it suggests. */
  app.get('/api/v1/ai/usage', { config: { access: 'audit.read' } }, async (req) =>
    withTx(req.ctx(), async (db) => {
      const tasks = (
        await db.query(
          `SELECT task, max(prompt_version) AS prompt_version, count(*)::int AS calls, count(*) FILTER (WHERE status = 'ok')::int AS ok,
                  count(*) FILTER (WHERE status <> 'ok')::int AS manual, count(*) FILTER (WHERE review = 'accepted')::int AS accepted,
                  count(*) FILTER (WHERE review = 'edited')::int AS edited, count(*) FILTER (WHERE review = 'rejected')::int AS rejected,
                  round(sum(cost_paise), 2)::float AS cost_paise, round(avg(latency_ms))::int AS avg_ms
             FROM ai_call WHERE created_at > now() - interval '30 days' GROUP BY task ORDER BY task`,
        )
      ).rows
      const recent = (
        await db.query(
          `SELECT c.id, c.task, c.prompt_version, c.model, c.status, c.problems, c.input_tokens, c.output_tokens, round(c.cost_paise, 2)::float AS cost_paise, c.latency_ms, c.review, c.created_at, u.full_name AS reviewer
             FROM ai_call c LEFT JOIN app_user u ON u.id = c.reviewed_by ORDER BY c.created_at DESC LIMIT 25`,
        )
      ).rows
      return { enabled: aiEnabled(), model: config.AI_PROVIDER === 'demo' ? 'demo (sample readings, no model)' : config.AI_MODEL, limit_paise: config.AI_DAILY_LIMIT_PAISE, spent_today_paise: Math.round((await spentToday(db)) * 100) / 100, tasks, recent }
    }),
  )
}
