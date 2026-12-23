import type pg from 'pg'

/**
 * Faculty workload for the case study (PRD §6.7 D, §3.4). The January 2027
 * DCA intake has a group per section for each term-1 course; Section B's
 * Database laboratory is split into B1 and B2 (17 each), because Lab 2 has 30
 * seats and the section now has 34. Everything is assigned except B1 and B2,
 * so the head sees:
 *   Dr. Neha Kulkarni  16 h (14 teaching + 2 other duties), limit 18
 *   Arjun Rao          14 h, limit 18
 *   Leena D’Souza      10 h, limit 18, not qualified for databases
 * Runs once: skipped when teaching groups exist.
 */
export async function seedWorkload(db: pg.PoolClient, orgId: string) {
  if ((await db.query(`SELECT 1 FROM teaching_group WHERE organization_id = $1 LIMIT 1`, [orgId])).rowCount) return false
  const hod = (await db.query(`SELECT id FROM app_user WHERE organization_id = $1 AND email = 'neha@malwainstitute.example'`, [orgId])).rows[0].id
  await db.query(`SELECT set_config('app.organization_id', $1, true), set_config('app.actor_id', $2, true), set_config('app.request_id', 'seed', true)`, [orgId, hod])

  const sections = (
    await db.query(
      `SELECT s.id, s.code, i.programme_id,
              (SELECT count(*) FROM student st WHERE st.section_id = s.id)::int + (SELECT count(*) FROM seat_hold h WHERE h.section_id = s.id AND h.status = 'active')::int AS expected
         FROM section s JOIN intake i ON i.id = s.intake_id JOIN programme p ON p.id = i.programme_id
        WHERE p.code = 'DCA' AND i.code = '2027-01' ORDER BY s.code`,
    )
  ).rows
  const courses = (await db.query(`SELECT id, code FROM course WHERE term = 1 AND programme_id = $1 AND status = 'active' ORDER BY code`, [sections[0].programme_id])).rows
  const group: Record<string, string> = {}
  for (const s of sections) {
    const letter = s.code.slice(-1)
    const size = letter === 'B' ? 34 : Math.max(1, s.expected)
    for (const c of courses) {
      const parts = letter === 'B' && c.code === 'DCA-DBL' ? [['B1', 17], ['B2', 17]] : [[letter, size]]
      for (const [code, students] of parts) {
        group[`${c.code}/${code}`] = (
          await db.query(`INSERT INTO teaching_group (section_id, course_id, code, students, whole_section) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [s.id, c.id, code, students, code === letter])
        ).rows[0].id
      }
      if (letter === 'B' && c.code === 'DCA-DBL') {
        // Before the split the whole section met for the lab; the published timetable still has it (§6.2 D).
        group['DCA-DBL/B'] = (await db.query(`INSERT INTO teaching_group (section_id, course_id, code, students, status) VALUES ($1, $2, 'B', 34, 'retired') RETURNING id`, [s.id, c.id])).rows[0].id
      }
    }
  }
  const teacher = async (name: string) => (await db.query(`SELECT id FROM teacher WHERE full_name = $1`, [name])).rows[0].id
  const plan: Record<string, string[]> = {
    'Dr. Neha Kulkarni': ['DCA-DBS/A', 'DCA-DBS/B', 'DCA-PRG/A', 'DCA-PRG/B'],
    'Arjun Rao': ['DCA-OAL/A', 'DCA-OAL/B', 'DCA-DBL/A', 'DCA-FOC/B'],
    'Leena D’Souza': ['DCA-FOC/A', 'DCA-COM/A', 'DCA-COM/B'],
  }
  for (const [name, keys] of Object.entries(plan)) {
    const t = await teacher(name)
    for (const k of keys) {
      await db.query(`INSERT INTO teaching_assignment (teaching_group_id, teacher_id, hours) SELECT $1, $2, c.hours_per_week FROM teaching_group g JOIN course c ON c.id = g.course_id WHERE g.id = $1`, [group[k], t])
    }
  }
  // Dr. Kulkarni taught the whole-section lab until it was split into B1 and B2.
  await db.query(
    `INSERT INTO teaching_assignment (teaching_group_id, teacher_id, hours, status, ended_at, ended_reason) VALUES ($1, $2, 2, 'ended', now(), 'Split into B1 and B2: Lab 2 has 30 seats')`,
    [group['DCA-DBL/B'], await teacher('Dr. Neha Kulkarni')],
  )
  // Waiting for the registrar: two extra hours for Arjun Rao while a guest teacher is found.
  await db.query(
    `INSERT INTO load_exception (teacher_id, extra_hours, reason, ends_on) VALUES ($1, 2, 'Covers the Database laboratory until the guest teacher joins in February', '2027-02-28')`,
    [await teacher('Arjun Rao')],
  )
  return true
}
