import type pg from 'pg'

/**
 * Master data for the case study (PRD §3, §5.1): DCA January 2027 with
 * sections A and B, Lab 1 and Lab 2, the Seminar Hall and Auditorium, the
 * Computer Applications teachers, six term-1 courses including the 2-hour
 * Database laboratory, a 5 × 6 week of slots, the approved fee structure and
 * the eligibility and scholarship rules.
 *
 * Runs inside the seed transaction as the owner. Skips everything if the DCA
 * programme already exists, so running the seed twice changes nothing.
 */
export async function seedMasters(db: pg.PoolClient, orgId: string) {
  const user = async (email: string) => (await db.query('SELECT id FROM app_user WHERE organization_id = $1 AND email = $2', [orgId, email])).rows[0].id as string
  const as = (actor: string) => db.query(`SELECT set_config('app.organization_id', $1, true), set_config('app.actor_id', $2, true)`, [orgId, actor])

  const registrar = await user('alok@malwainstitute.example')
  await as(registrar)
  const exists = await db.query(`SELECT 1 FROM programme WHERE organization_id = $1 AND code = 'DCA'`, [orgId])
  if (exists.rowCount) return false

  const one = async (sql: string, args: unknown[]) => (await db.query(sql, args)).rows[0].id as string

  // Programme, intake, sections.
  const dca = await one(
    `INSERT INTO programme (code, name, department, duration_months, min_age) VALUES ('DCA', 'Diploma in Computer Applications', 'Computer Applications', 12, 17) RETURNING id`, [])
  await db.query(
    `INSERT INTO programme (code, name, department, duration_months, min_age) VALUES
       ('BCA', 'Bachelor of Computer Applications', 'Computer Applications', 36, 17),
       ('CTT', 'Certificate in Tally and Taxation', 'Commerce', 6, 16)`)
  const intake = await one(
    `INSERT INTO intake (programme_id, code, starts_on, applications_open_on, applications_close_on, status)
     VALUES ($1, '2027-01', '2027-01-04', '2026-10-01', '2026-12-31', 'open') RETURNING id`, [dca])
  await db.query(`INSERT INTO section (intake_id, code, capacity) VALUES ($1, 'DCA-A', 60), ($1, 'DCA-B', 40)`, [intake])

  // Rooms. Lab 1 has 40 seats; Lab 2 has 30: the reason Section B's lab must split at 34 (PRD §3.4).
  await db.query(
    `INSERT INTO room (code, name, type, capacity, equipment, building) VALUES
       ('LAB-1', 'Lab 1', 'laboratory', 40, '{computers,projector}', 'Main block'),
       ('LAB-2', 'Lab 2', 'laboratory', 30, '{computers}', 'Main block'),
       ('CR-101', 'Classroom 101', 'classroom', 60, '{projector}', 'Main block'),
       ('CR-102', 'Classroom 102', 'classroom', 60, '{projector}', 'Main block'),
       ('CR-201', 'Classroom 201', 'classroom', 45, '{}', 'Annexe'),
       ('SEM-HALL', 'Seminar Hall', 'hall', 120, '{projector,sound system}', 'Main block'),
       ('AUD', 'Auditorium', 'auditorium', 200, '{projector,sound system,stage}', 'Auditorium block'),
       ('ADMIN-1', 'Admissions office', 'office', 8, '{}', 'Main block')`)

  // Term 1 courses: 20 hours a week per section.
  const courses: Record<string, string> = {}
  for (const [code, name, hours, block, type, equip] of [
    ['DCA-FOC', 'Fundamentals of Computers', 4, 1, 'classroom', '{}'],
    ['DCA-OAL', 'Office Automation laboratory', 4, 2, 'laboratory', '{computers}'],
    ['DCA-PRG', 'Programming in Python', 4, 1, 'classroom', '{projector}'],
    ['DCA-DBS', 'Database Concepts', 3, 1, 'classroom', '{}'],
    ['DCA-DBL', 'Database laboratory', 2, 2, 'laboratory', '{computers}'],
    ['DCA-COM', 'Communication Skills', 3, 1, 'classroom', '{}'],
  ] as const) {
    courses[code] = await one(
      `INSERT INTO course (programme_id, code, name, term, hours_per_week, block_hours, room_type, equipment)
       VALUES ($1, $2, $3, 1, $4, $5, $6, $7) RETURNING id`, [dca, code, name, hours, block, type, equip])
  }

  // Teachers and what they may teach (PRD §6.7 D). Leena is not qualified for databases.
  const hod = await user('neha@malwainstitute.example')
  const teachers: Record<string, string> = {}
  for (const [key, email, name, limit, other, dept] of [
    ['kulkarni', 'neha@malwainstitute.example', 'Dr. Neha Kulkarni', 18, 2, 'Computer Applications'],
    ['arjun', 'arjun@malwainstitute.example', 'Arjun Rao', 18, 0, 'Computer Applications'],
    ['leena', null, 'Leena D’Souza', 18, 0, 'Computer Applications'],
    // Sameer belongs to Commerce and may teach two DCA courses: a shared teacher (§6.7 I).
    ['sameer', null, 'Sameer Joshi', 16, 2, 'Commerce'],
  ] as const) {
    teachers[key] = await one(
      `INSERT INTO teacher (user_id, full_name, department, weekly_limit_h, other_duties_h) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [email ? await user(email) : null, name, dept, limit, other])
  }
  await as(hod)
  for (const [t, cs] of Object.entries({
    kulkarni: ['DCA-DBS', 'DCA-DBL', 'DCA-PRG'],
    arjun: ['DCA-DBL', 'DCA-PRG', 'DCA-OAL', 'DCA-FOC'],
    leena: ['DCA-FOC', 'DCA-OAL', 'DCA-COM'],
    sameer: ['DCA-COM', 'DCA-FOC'],
  })) {
    for (const c of cs) {
      await db.query(`INSERT INTO teacher_qualification (teacher_id, course_id, approved_by, approved_at) VALUES ($1, $2, $3, now())`, [teachers[t], courses[c], hod])
    }
  }
  // Arjun is not available on Friday afternoon (PRD §6.2 E).
  await db.query(`INSERT INTO teacher_unavailability (teacher_id, day, from_time, to_time, reason_category) VALUES ($1, 5, '13:00', '17:00', 'other_duty')`, [teachers.arjun])
  await as(registrar)

  // Five days × six slots, lunch from 13:00 to 14:00 (PRD §5.1).
  const times = [['09:00', '10:00'], ['10:00', '11:00'], ['11:00', '12:00'], ['12:00', '13:00'], ['14:00', '15:00'], ['15:00', '16:00']]
  for (let day = 1; day <= 5; day++) {
    for (const [i, [s, e]] of times.entries()) {
      await db.query(`INSERT INTO time_slot (day, starts_at, ends_at, label) VALUES ($1, $2, $3, $4)`, [day, s, e, `Period ${i + 1}`])
    }
  }

  // Eligibility and scholarship rules: prepared by admissions, approved by the registrar.
  const ritu = await user('ritu@malwainstitute.example')
  await as(ritu)
  await db.query(
    `INSERT INTO eligibility_rule (programme_id, kind, value, source, valid_from, status, approved_by, approved_at) VALUES
       ($1, 'min_class_12_percent', 50, 'Devi Ahilya University ordinance 14, clause 3 (2026)', '2026-07-01', 'approved', $2, now()),
       ($1, 'min_age', 17, 'DCA prospectus 2027, page 4', '2026-07-01', 'approved', $2, now())`, [dca, registrar])
  await db.query(
    `INSERT INTO scholarship_rule (code, name, percent, applies_to_head, source, valid_from, status, approved_by, approved_at)
     VALUES ('MERIT-10', 'Merit scholarship', 10, 'tuition', 'Scholarship policy approved by the governing body, 14 August 2026', '2026-07-01', 'approved', $1, now())`, [registrar])

  // The fee structure (PRD §3.2): prepared by Farida, approved by Rakesh Jain.
  const farida = await user('farida@malwainstitute.example')
  await as(farida)
  const fs = await one(
    `INSERT INTO fee_structure (programme_id, intake_id, name, source) VALUES ($1, $2, 'DCA January 2027', 'Fee committee minutes, 2 November 2026') RETURNING id`, [dca, intake])
  for (const [i, [code, name, rupees, refundable]] of ([
    ['tuition', 'Tuition', 48000, false],
    ['laboratory', 'Laboratory', 9000, false],
    ['examination', 'Examination', 3000, false],
    ['library_deposit', 'Library deposit', 2000, true],
  ] as const).entries()) {
    await db.query(`INSERT INTO fee_head (fee_structure_id, code, name, amount_paise, refundable, position) VALUES ($1, $2, $3, $4, $5, $6)`, [fs, code, name, rupees * 100, refundable, i])
  }
  await db.query(
    `INSERT INTO instalment_rule (fee_structure_id, seq, percent, due_kind, due_on) VALUES
       ($1, 1, 50, 'at_admission', NULL), ($1, 2, 25, 'on_date', '2027-04-01'), ($1, 3, 25, 'on_date', '2027-07-01')`, [fs])
  const head = await user('finance.head@malwainstitute.example')
  await as(head)
  await db.query(`UPDATE fee_structure SET status = 'approved', approved_by = $2, approved_at = now() WHERE id = $1`, [fs, head])
  return true
}
