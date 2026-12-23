import { handleJob, on } from '../../worker/registry.js'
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
