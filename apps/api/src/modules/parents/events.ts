import { handleJob, on } from '../../worker/registry.js'
import { runTask } from '../../ai/gateway.js'
import { sortReply } from '../../ai/prompts.js'
import { deliverBatch } from './core.js'

handleJob('notice.deliver', async (db, job) => deliverBatch(db, job.payload.notice_id as string))

// A published timetable becomes a draft notice for the affected sections only (§6.2 F9, §6.3 D).
on('timetable_published', async (db, e) => {
  const sections = (e.payload.sections as { id: string; code: string }[] | undefined) ?? []
  if (!sections.length || !e.payload.previous) return
  const tpl = (await db.query(`SELECT 1 FROM notice_template WHERE code = 'TT-CHANGE-02' AND status = 'approved'`)).rowCount
  if (!tpl) return
  await db.query(
    `INSERT INTO notice (topic, template_code, template_version, title, audience, vars, source) VALUES ('timetable', 'TT-CHANGE-02', 1, $1, $2, $3, 'timetable_published')`,
    [
      `Timetable version ${e.payload.number} changes ${sections.map((s) => s.code).join(', ')}`,
      JSON.stringify({ section_ids: sections.map((s) => s.id), application_ids: [] }),
      JSON.stringify({ version: String(e.payload.number) }),
    ],
  )
})

/**
 * Reply Sorter (PRD §13.1): an action the PRD allows without a person,
 * because staff can move the message back with one click. Only the message
 * text is sent, never the guardian's name or contact. Without a model, the
 * office chosen by the rule stays.
 */
handleJob('conversation.sort', async (db, job) => {
  const c = (
    await db.query(
      `SELECT c.id, c.office, c.sorted_by, (SELECT m.body FROM conversation_message m WHERE m.conversation_id = c.id AND m.from_guardian ORDER BY m.created_at LIMIT 1) AS body
         FROM conversation c WHERE c.id = $1`,
      [job.payload.conversation_id],
    )
  ).rows[0]
  if (!c || c.sorted_by !== 'rule' || !c.body) return { skipped: true }
  const r = await runTask(db, sortReply, [{ type: 'text', text: c.body }], { object: { type: 'conversation', id: c.id } })
  if (r.mode === 'manual') return { kept: c.office }
  await db.query(`UPDATE conversation SET office = $2, office_reason = $3, sorted_by = 'ai', version = version + 1 WHERE id = $1 AND sorted_by = 'rule'`, [c.id, r.output.office, r.output.reason.slice(0, 200)])
  return { office: r.output.office }
})
