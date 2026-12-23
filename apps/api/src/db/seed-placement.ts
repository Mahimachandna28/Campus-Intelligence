import type pg from 'pg'
import { hashPassword } from '../lib/password.js'
import { istDate } from '../modules/campus/core.js'
import { computeMatches } from '../modules/placement/core.js'

/**
 * Placement for the case study (PRD §6.8 D). Junior Database Assistant, Indore,
 * 6 positions. Section B's students have skills; 28 agreed to placement use, 5
 * did not and appear in no list. STU-27-0001 is example D: SQL verified 3/4,
 * spreadsheet verified 4/4, Python stated 2/4, no customer communication: 65%.
 * That student gets a sign-in to see their own match. Runs once.
 */
export async function seedPlacement(db: pg.PoolClient, orgId: string, password: string) {
  if ((await db.query(`SELECT 1 FROM employer WHERE organization_id = $1 LIMIT 1`, [orgId])).rowCount) return null
  const user = async (email: string) => (await db.query(`SELECT id FROM app_user WHERE organization_id = $1 AND email = $2`, [orgId, email])).rows[0].id as string
  const as = (id: string) => db.query(`SELECT set_config('app.organization_id', $1, true), set_config('app.actor_id', $2, true), set_config('app.request_id', 'seed', true)`, [orgId, id])
  const vikram = await user('vikram@malwainstitute.example')
  const alok = await user('alok@malwainstitute.example')
  await as(vikram)

  for (const [term, skill] of [
    ['sql', 'SQL basics'],
    ['mysql', 'SQL basics'],
    ['sql basics', 'SQL basics'],
    ['ms excel', 'Spreadsheet'],
    ['excel', 'Spreadsheet'],
    ['google sheets', 'Spreadsheet'],
    ['spreadsheet', 'Spreadsheet'],
    ['python', 'Python'],
    ['communication', 'Customer communication'],
    ['customer communication', 'Customer communication'],
  ]) {
    await db.query(`INSERT INTO skill_term (term, skill) VALUES ($1, $2)`, [term, skill])
  }

  const ids = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows
  const ok = (await db.query(`INSERT INTO employer (name, city, contact_name, contact_email, status, approved_by) VALUES ('Indore Data Services Pvt Ltd', 'Indore', 'Meera Joshi', 'hr@indoredata.example', 'approved', $1) RETURNING id`, [alok])).rows[0].id
  await db.query(`INSERT INTO employer (name, city, contact_name, contact_email) VALUES ('Narmada Retail Systems', 'Dewas', 'Rohit Sen', 'jobs@narmadaretail.example')`)
  const dca = (await db.query(`SELECT id FROM programme WHERE code = 'DCA'`)).rows[0].id
  const last = new Date(Date.now() + 28 * 86_400_000)
  const opening = (
    await db.query(
      `INSERT INTO job_opening (employer_id, title, place, positions, last_date, pay_min_paise, pay_max_paise, description, programme_ids, status, published_at)
       VALUES ($1, 'Junior Database Assistant', 'Indore', 6, $2, 24000000, 30000000, 'Keep customer records in the company database, prepare monthly reports in spreadsheets, and answer data requests from the sales team.', $3, 'published', now()) RETURNING id`,
      [ok, istDate(last), [dca]],
    )
  ).rows[0].id
  for (const [skill, weight, must, min] of [
    ['SQL basics', 4, true, 2],
    ['Spreadsheet', 3, true, 2],
    ['Python', 2, false, 1],
    ['Customer communication', 1, false, 1],
  ] as const) {
    await db.query(`INSERT INTO job_skill (opening_id, skill, weight, must, min_level) VALUES ($1, $2, $3, $4, $5)`, [opening, skill, weight, must, min])
  }
  // A draft for an employer still waiting for approval.
  const pending = (await db.query(`SELECT id FROM employer WHERE name = 'Narmada Retail Systems'`)).rows[0].id
  const draft = (
    await db.query(
      `INSERT INTO job_opening (employer_id, title, place, positions, last_date, pay_min_paise, pay_max_paise, programme_ids) VALUES ($1, 'Billing Executive', 'Dewas', 3, $2, 18000000, 22000000, $3) RETURNING id`,
      [pending, istDate(new Date(Date.now() + 40 * 86_400_000)), [dca]],
    )
  ).rows[0].id
  for (const [skill, weight, must] of [['Spreadsheet', 4, true], ['Customer communication', 3, true], ['Tally accounting', 2, false]] as const) {
    await db.query(`INSERT INTO job_skill (opening_id, skill, weight, must, min_level) VALUES ($1, $2, $3, $4, 2)`, [draft, skill, weight, must])
  }

  // Skills for Section B. Student 1 is example D; the others vary by a fixed pattern.
  const students = await ids(`SELECT id, student_no, full_name FROM student WHERE student_no LIKE 'STU-27-%' ORDER BY student_no`)
  const genders = ['female', 'male']
  for (const [i, st] of students.entries()) {
    const n = i + 1
    const skills: [string, number, 'verified' | 'self'][] =
      n === 1
        ? [['SQL basics', 3, 'verified'], ['Spreadsheet', 4, 'verified'], ['Python', 2, 'self']]
        : [
            ['SQL basics', n % 5, n % 3 === 0 ? 'self' : 'verified'],
            ['Spreadsheet', (n * 3) % 5, n % 4 === 0 ? 'self' : 'verified'],
            ['Python', (n * 7) % 5, n % 2 ? 'self' : 'verified'],
            ['Customer communication', (n * 2) % 5, 'self'],
          ]
    for (const [skill, level, evidence] of skills) {
      if (level === 0) continue
      await db.query(`INSERT INTO student_skill (student_id, skill, level, evidence, evidence_note) VALUES ($1, $2, $3, $4, $5)`, [st.id, skill, level, evidence, evidence === 'verified' ? 'Term 1 practical' : null])
    }
    await db.query(`INSERT INTO placement_profile (student_id, gender) VALUES ($1, $2)`, [st.id, n % 7 === 0 ? null : genders[n % 2]])
    // Students 29 to 33 have not agreed: they are in no list and no count (AC2).
    if (n <= 28) await db.query(`INSERT INTO placement_consent (student_id, given_at, valid_until) VALUES ($1, now() - interval '12 days', '2027-06-30')`, [st.id])
  }
  await computeMatches(db, opening)

  // Twelve applied; four shortlisted with reasons.
  const ranked = await ids(`SELECT m.student_id, m.score FROM placement_match m WHERE m.opening_id = $1 AND m.active ORDER BY m.must_ok DESC, m.score DESC`, [opening])
  // Student 1 has not applied yet, so their sign-in shows the Apply button.
  for (const [i, r] of ranked.filter((x) => x.student_id !== students[0].id).slice(0, 12).entries()) {
    await db.query(`INSERT INTO job_application (opening_id, student_id, status, created_at) VALUES ($1, $2, $3, now() - interval '3 days')`, [opening, r.student_id, i < 4 ? 'shortlisted' : 'applied'])
    if (i < 4) await db.query(`INSERT INTO shortlist_decision (opening_id, student_id, action, reason) VALUES ($1, $2, 'add', $3)`, [opening, r.student_id, 'Both required skills verified at level 3 or above'])
  }

  // A sign-in for student 1, to see their own match.
  const s1 = students[0]
  const email = `${s1.full_name.split(' ')[0].toLowerCase()}@student.example`
  const uid = (
    await db.query(
      `INSERT INTO app_user (organization_id, email, full_name, roles, password_hash, status) VALUES ($1, $2, $3, '{student}', $4, 'active')
       ON CONFLICT (organization_id, email) DO UPDATE SET password_hash = EXCLUDED.password_hash RETURNING id`,
      [orgId, email, s1.full_name, await hashPassword(password)],
    )
  ).rows[0].id
  await db.query(`UPDATE student SET user_id = $2 WHERE id = $1`, [s1.id, uid])
  return { email, student_no: s1.student_no }
}
