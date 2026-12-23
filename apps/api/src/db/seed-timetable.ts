import type pg from 'pg'
import { newDraft, recheck, type VersionRow } from '../modules/timetable/core.js'

/**
 * The timetable case study (PRD §6.2 D). Version 3 of the January 2027 DCA
 * timetable is published: Section B's whole-section Database laboratory meets
 * on Tuesday 10:00 to 12:00 in Lab 2 with Dr. Kulkarni. Since then the
 * section has 34 students and Faculty gave Programming in Python for Section
 * A to Dr. Kulkarni. Version 4, the coordinator's draft, therefore shows two
 * hard conflicts: ROOM_CAPACITY (34 in 30) and TEACHER_CLASH (Section A at
 * the same time), and lab groups B1 and B2 are not placed yet.
 * Runs once: skipped when a timetable exists.
 */
const V3: [section: string, course: string, group: string, teacher: string, day: number, first: number, length: number, room: string][] = [
  ['DCA-A', 'DCA-OAL', 'A', 'Arjun Rao', 1, 1, 2, 'LAB-2'],
  ['DCA-B', 'DCA-COM', 'B', 'Leena D’Souza', 1, 1, 1, 'CR-101'],
  ['DCA-A', 'DCA-COM', 'A', 'Leena D’Souza', 1, 4, 1, 'CR-102'],
  ['DCA-B', 'DCA-FOC', 'B', 'Arjun Rao', 1, 4, 1, 'CR-101'],
  ['DCA-A', 'DCA-FOC', 'A', 'Leena D’Souza', 1, 5, 1, 'CR-102'],
  ['DCA-B', 'DCA-PRG', 'B', 'Dr. Neha Kulkarni', 1, 5, 1, 'CR-101'],
  ['DCA-A', 'DCA-PRG', 'A', 'Arjun Rao', 1, 6, 1, 'CR-102'],
  ['DCA-A', 'DCA-DBS', 'A', 'Dr. Neha Kulkarni', 2, 1, 1, 'CR-102'],
  ['DCA-B', 'DCA-COM', 'B', 'Leena D’Souza', 2, 1, 1, 'CR-101'],
  ['DCA-A', 'DCA-PRG', 'A', 'Arjun Rao', 2, 2, 1, 'CR-102'],
  ['DCA-B', 'DCA-DBL', 'B', 'Dr. Neha Kulkarni', 2, 2, 2, 'LAB-2'],
  ['DCA-A', 'DCA-DBL', 'A', 'Arjun Rao', 2, 3, 2, 'LAB-1'],
  ['DCA-B', 'DCA-DBS', 'B', 'Dr. Neha Kulkarni', 2, 4, 1, 'CR-101'],
  ['DCA-A', 'DCA-OAL', 'A', 'Arjun Rao', 2, 5, 2, 'LAB-1'],
  ['DCA-B', 'DCA-FOC', 'B', 'Arjun Rao', 3, 1, 1, 'CR-101'],
  ['DCA-A', 'DCA-DBS', 'A', 'Dr. Neha Kulkarni', 3, 2, 1, 'CR-102'],
  ['DCA-A', 'DCA-FOC', 'A', 'Leena D’Souza', 3, 4, 1, 'CR-102'],
  ['DCA-B', 'DCA-PRG', 'B', 'Dr. Neha Kulkarni', 3, 4, 1, 'CR-101'],
  ['DCA-B', 'DCA-COM', 'B', 'Leena D’Souza', 3, 5, 1, 'CR-101'],
  ['DCA-A', 'DCA-PRG', 'A', 'Arjun Rao', 3, 6, 1, 'CR-102'],
  ['DCA-B', 'DCA-DBS', 'B', 'Dr. Neha Kulkarni', 4, 1, 1, 'CR-101'],
  ['DCA-B', 'DCA-FOC', 'B', 'Arjun Rao', 4, 2, 1, 'CR-101'],
  ['DCA-A', 'DCA-COM', 'A', 'Leena D’Souza', 4, 3, 1, 'CR-102'],
  ['DCA-B', 'DCA-PRG', 'B', 'Dr. Neha Kulkarni', 4, 3, 1, 'CR-101'],
  ['DCA-A', 'DCA-PRG', 'A', 'Arjun Rao', 4, 4, 1, 'CR-102'],
  ['DCA-A', 'DCA-FOC', 'A', 'Leena D’Souza', 4, 5, 1, 'CR-102'],
  ['DCA-B', 'DCA-OAL', 'B', 'Arjun Rao', 4, 5, 2, 'LAB-1'],
  ['DCA-A', 'DCA-DBS', 'A', 'Dr. Neha Kulkarni', 5, 1, 1, 'CR-102'],
  ['DCA-B', 'DCA-OAL', 'B', 'Arjun Rao', 5, 1, 2, 'LAB-1'],
  ['DCA-A', 'DCA-COM', 'A', 'Leena D’Souza', 5, 3, 1, 'CR-102'],
  ['DCA-B', 'DCA-FOC', 'B', 'Arjun Rao', 5, 3, 1, 'CR-101'],
  ['DCA-A', 'DCA-FOC', 'A', 'Leena D’Souza', 5, 5, 1, 'CR-102'],
  ['DCA-B', 'DCA-DBS', 'B', 'Dr. Neha Kulkarni', 5, 5, 1, 'CR-101'],
  ['DCA-B', 'DCA-PRG', 'B', 'Dr. Neha Kulkarni', 5, 6, 1, 'CR-101'],
]

export async function seedTimetable(db: pg.PoolClient, orgId: string) {
  if ((await db.query(`SELECT 1 FROM timetable_version WHERE organization_id = $1 LIMIT 1`, [orgId])).rowCount) return false
  const user = async (email: string) => (await db.query(`SELECT id FROM app_user WHERE organization_id = $1 AND email = $2`, [orgId, email])).rows[0].id as string
  const as = (id: string) => db.query(`SELECT set_config('app.organization_id', $1, true), set_config('app.actor_id', $2, true), set_config('app.request_id', 'seed', true)`, [orgId, id])
  const manoj = await user('manoj@malwainstitute.example')
  const registrar = await user('alok@malwainstitute.example')
  await as(manoj)
  const intake = (await db.query(`SELECT i.id FROM intake i JOIN programme p ON p.id = i.programme_id WHERE p.code = 'DCA' AND i.code = '2027-01'`)).rows[0].id as string
  const id = async (sql: string, args: unknown[]) => (await db.query(sql, args)).rows[0]?.id as string
  const ids = new Map<string, string>()
  const lookup = async (kind: string, sql: string, arg: string) => {
    const k = `${kind}:${arg}`
    if (!ids.has(k)) ids.set(k, await id(sql, [arg]))
    return ids.get(k)!
  }

  // Versions 1 and 2 came before; version 3 is live.
  for (const n of [1, 2]) await db.query(`INSERT INTO timetable_version (intake_id, number, status, label, submitted_by, submitted_at, decided_by, decided_at) VALUES ($1, $2, 'superseded', $3, $4, now() - interval '40 days', $5, now() - interval '39 days')`, [intake, n, n === 1 ? 'First draft' : 'Lab 1 maintenance week', manoj, registrar])
  const v3 = (
    await db.query(
      `INSERT INTO timetable_version (intake_id, number, status, label, submitted_by, submitted_at) VALUES ($1, 3, 'submitted', 'Term 1', $2, now() - interval '20 days') RETURNING *`,
      [intake, manoj],
    )
  ).rows[0] as VersionRow
  for (const [section, course, code, teacher, day, first, length, room] of V3) {
    const group = await id(
      `SELECT g.id FROM teaching_group g JOIN section s ON s.id = g.section_id JOIN course c ON c.id = g.course_id WHERE s.code = $1 AND c.code = $2 AND g.code = $3 AND s.intake_id = $4`,
      [section, course, code, intake],
    )
    await db.query(
      `INSERT INTO meeting (version_id, teaching_group_id, section_id, course_id, teacher_id, room_id, day, first_period, length, frozen)
       SELECT $1, g.id, g.section_id, g.course_id, $3, $4, $5, $6, $7, true FROM teaching_group g WHERE g.id = $2`,
      [v3.id, group, await lookup('t', `SELECT id FROM teacher WHERE full_name = $1`, teacher), await lookup('r', `SELECT id FROM room WHERE code = $1`, room), day, first, length],
    )
  }
  await as(registrar)
  await db.query(`UPDATE timetable_version SET status = 'published', decided_by = $2, decided_at = now() - interval '19 days' WHERE id = $1`, [v3.id, registrar])
  await recheck(db, { ...v3, status: 'published' })
  await as(manoj)
  await newDraft(db, intake, 'Term 1, after enrolment')
  return true
}
