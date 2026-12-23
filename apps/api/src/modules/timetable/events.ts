import { on } from '../../worker/registry.js'
import { newDraft, sectionGrew } from './core.js'

// A section grew: check room capacity for that section only (PRD §6.2 K).
on('student_enrolled', async (db, e) => {
  const sectionId = e.payload.section_id as string | undefined
  if (sectionId) await sectionGrew(db, sectionId)
})

// Faculty approved an allocation: the next draft takes its teachers (§6.7 H).
on('allocation_approved', async (db, e) => {
  const intakeId = e.payload.intake_id as string | undefined
  if (!intakeId) return
  const draft = (await db.query(`SELECT 1 FROM timetable_version WHERE intake_id = $1 AND status = 'draft'`, [intakeId])).rowCount
  const any = (await db.query(`SELECT 1 FROM timetable_version WHERE intake_id = $1`, [intakeId])).rowCount
  if (any && !draft) await newDraft(db, intakeId, 'New teacher allocation from Faculty')
})
