import type pg from 'pg'

/**
 * ParentConnect for the case study (PRD §6.3 D). Section B has 33 enrolled
 * students; Riya Verma becomes the 34th when her fee is matched. Their guardians:
 *   28 verified and agreed to timetable messages (21 Hindi, 7 English),
 *   3 verified but have not agreed to timetable messages,
 *   2 links not verified yet,
 * plus Sanjay Kumar Verma, Riya's father, verified, Hindi, with a portal account:
 * so a timetable notice for Section B shows 29 to send and 5 not sent.
 * Runs once: skipped when guardians exist.
 */
export async function seedParents(db: pg.PoolClient, orgId: string) {
  if ((await db.query(`SELECT 1 FROM guardian WHERE organization_id = $1 LIMIT 1`, [orgId])).rowCount) return false
  const user = async (email: string) => (await db.query(`SELECT id FROM app_user WHERE organization_id = $1 AND email = $2`, [orgId, email])).rows[0].id as string
  const ritu = await user('ritu@malwainstitute.example')
  const registrar = await user('alok@malwainstitute.example')
  await db.query(`SELECT set_config('app.organization_id', $1, true), set_config('app.actor_id', $2, true), set_config('app.request_id', 'seed', true)`, [orgId, ritu])

  // Approved texts with the least information needed (§6.3 G): no amounts, "please sign in".
  const T: [string, string, string, string, string][] = [
    ['TT-CHANGE-02', 'en', 'timetable', 'Timetable change for {student}', 'Dear guardian, the timetable of {student} ({section}) has changed in version {version}. Please sign in to see the new week.'],
    ['TT-CHANGE-02', 'hi', 'timetable', '{student} की समय-सारणी में बदलाव', 'आदरणीय अभिभावक, {student} ({section}) की समय-सारणी संस्करण {version} में बदल गई है। नया सप्ताह देखने के लिए कृपया साइन इन करें।'],
    ['FEE-DUE-01', 'en', 'fees', 'A fee instalment is due', 'Dear guardian, a fee instalment for {student} is due. Please sign in.'],
    ['FEE-DUE-01', 'hi', 'fees', 'शुल्क की किस्त देय है', 'आदरणीय अभिभावक, {student} की शुल्क की एक किस्त देय है। कृपया साइन इन करें।'],
    ['GEN-NOTICE-01', 'en', 'general', '{title}', 'Dear guardian, {message} Please sign in for details.'],
    ['GEN-NOTICE-01', 'hi', 'general', '{title}', 'आदरणीय अभिभावक, {message} विवरण के लिए कृपया साइन इन करें।'],
  ]
  for (const [code, lang, topic, subject, body] of T) {
    await db.query(`INSERT INTO notice_template (code, language, topic, subject, body, status, approved_by) VALUES ($1, $2, $3, $4, $5, 'approved', $6)`, [code, lang, topic, subject, body, registrar])
  }

  const link = async (applicationId: string, g: { name: string; email: string; mobile: string | null; lang: string; relation: string; userId?: string }, verified: boolean, topics: string[]) => {
    const gid = (
      await db.query(`INSERT INTO guardian (user_id, full_name, email, mobile, email_verified, language) VALUES ($1, $2, $3, $4, true, $5) RETURNING id`, [g.userId ?? null, g.name, g.email, g.mobile, g.lang])
    ).rows[0].id
    const lid = (
      await db.query(
        `INSERT INTO guardian_link (application_id, guardian_id, relation, status, verified_by, verified_at, adult_share) VALUES ($1, $2, $3, $4, $5, $6, true) RETURNING id`,
        [applicationId, gid, ['father', 'mother', 'guardian'].includes(g.relation) ? g.relation : 'guardian', verified ? 'verified' : 'unverified', verified ? ritu : null, verified ? new Date() : null],
      )
    ).rows[0].id
    for (const t of ['timetable', 'fees', 'general']) await db.query(`INSERT INTO guardian_consent (link_id, topic, granted, source) VALUES ($1, $2, $3, 'admission_form')`, [lid, t, topics.includes(t)])
  }

  const students = (
    await db.query(
      `SELECT a.id, a.guardian, st.full_name FROM student st JOIN application a ON a.id = st.application_id JOIN section s ON s.id = st.section_id
        WHERE s.code = 'DCA-B' AND st.status = 'active' ORDER BY st.full_name`,
    )
  ).rows
  for (const [i, s] of students.entries()) {
    const g = s.guardian ?? {}
    const FIRST = ['Ramesh', 'Sunita', 'Mahesh', 'Geeta', 'Anil', 'Meena', 'Rajesh', 'Asha', 'Vinod', 'Usha', 'Prakash']
    const name = g.full_name && !/family$/.test(g.full_name) ? g.full_name : `${FIRST[i % FIRST.length]} ${s.full_name.split(' ').slice(-1)[0]}`
    const email = `${s.full_name.toLowerCase().replace(/[^a-z]+/g, '.')}.family@example.in`
    const agreed = i < 28
    await link(s.id, { name, email, mobile: g.mobile ?? null, lang: i < 28 && i % 4 === 3 ? 'en' : 'hi', relation: g.relation ?? 'guardian' }, i < 31, agreed ? ['timetable', 'fees', 'general'] : ['fees'])
  }
  // Riya Verma's father: the guardian who signs in to the portal (CI-S6).
  const riya = (await db.query(`SELECT id FROM application WHERE application_no = 'APP-2026-0187'`)).rows[0]
  if (riya) await link(riya.id, { name: 'Sanjay Kumar Verma', email: 'sanjay@guardian.example', mobile: '+919826000187', lang: 'hi', relation: 'father', userId: await user('sanjay@guardian.example') }, true, ['timetable', 'fees', 'general'])
  return true
}
