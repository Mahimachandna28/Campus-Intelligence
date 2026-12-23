import { fileURLToPath } from 'node:url'
import { ownerPool } from './pool.js'
import { hashPassword } from '../lib/password.js'
import { seedMasters } from './seed-masters.js'
import { seedAdmissions } from './seed-admissions.js'
import { seedFinance } from './seed-finance.js'
import { seedWorkload } from './seed-workload.js'
import { seedTimetable } from './seed-timetable.js'
import { seedParents } from './seed-parents.js'
import { seedCampus } from './seed-campus.js'
import { seedKnowledge } from './seed-knowledge.js'
import { seedPlacement } from './seed-placement.js'

// Demo data from the PRD case study. Illustrative names; development only.
export const DEMO_PASSWORD = 'campus-demo-2026'

const USERS: [string, string, string[], string?][] = [
  ['ritu@malwainstitute.example', 'Ritu Saxena', ['admissions_officer']],
  ['alok@malwainstitute.example', 'Dr. Alok Trivedi', ['registrar']],
  ['farida@malwainstitute.example', 'Farida Sheikh', ['accounts_officer']],
  ['finance.head@malwainstitute.example', 'Rakesh Jain', ['finance_head']],
  ['manoj@malwainstitute.example', 'Manoj Patel', ['timetable_coordinator']],
  ['neha@malwainstitute.example', 'Dr. Neha Kulkarni', ['head_of_department', 'teacher'], 'Computer Applications'],
  ['arjun@malwainstitute.example', 'Arjun Rao', ['teacher'], 'Computer Applications'],
  ['sunita@malwainstitute.example', 'Sunita Bhide', ['campus_administrator']],
  ['vikram@malwainstitute.example', 'Vikram Chauhan', ['placement_officer']],
  ['riya@student.example', 'Riya Verma', ['student']],
  ['sanjay@guardian.example', 'Sanjay Kumar Verma', ['guardian']],
  ['admin@malwainstitute.example', 'P. Nair', ['system_administrator']],
]

export async function seed() {
  const db = await ownerPool.connect()
  const hash = await hashPassword(DEMO_PASSWORD)
  try {
    await db.query('BEGIN')
    const org = await db.query(
      `INSERT INTO organization (name, slug) VALUES ('Malwa Institute of Technology and Skills', 'malwa')
       ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
    )
    const orgId = org.rows[0].id
    // A system user that background jobs act as.
    await db.query(
      `INSERT INTO app_user (organization_id, email, full_name, roles, status)
       VALUES ($1, 'system@malwainstitute.example', 'System', '{system}', 'disabled')
       ON CONFLICT (organization_id, email) DO NOTHING`,
      [orgId],
    )
    for (const [email, name, roles, dept] of USERS) {
      await db.query(
        `INSERT INTO app_user (organization_id, email, full_name, roles, department, password_hash, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'active')
         ON CONFLICT (organization_id, email) DO UPDATE
           SET full_name = EXCLUDED.full_name, roles = EXCLUDED.roles, department = EXCLUDED.department,
               password_hash = EXCLUDED.password_hash, status = 'active'`,
        [orgId, email, name, roles, dept ?? null, hash],
      )
    }
    const masters = await seedMasters(db, orgId)
    const admissions = await seedAdmissions(db, orgId)
    const finance = await seedFinance(db, orgId)
    const workload = await seedWorkload(db, orgId)
    const timetable = await seedTimetable(db, orgId)
    const parents = await seedParents(db, orgId)
    const campus = await seedCampus(db, orgId)
    const knowledge = await seedKnowledge(db, orgId)
    const placement = await seedPlacement(db, orgId, DEMO_PASSWORD)
    // A second institution, used to prove tenant isolation.
    const other = await db.query(
      `INSERT INTO organization (name, slug) VALUES ('Narmada Skills Academy', 'narmada')
       ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
    )
    await db.query(
      `INSERT INTO app_user (organization_id, email, full_name, roles, status)
       VALUES ($1, 'system@narmada.example', 'System', '{system}', 'disabled')
       ON CONFLICT (organization_id, email) DO NOTHING`,
      [other.rows[0].id],
    )
    await db.query(
      `INSERT INTO app_user (organization_id, email, full_name, roles, password_hash, status)
       VALUES ($1, 'registrar@narmada.example', 'Meera Joshi', '{registrar}', $2, 'active')
       ON CONFLICT (organization_id, email) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
      [other.rows[0].id, hash],
    )
    await db.query('COMMIT')
    console.log(`seeded ${USERS.length} demo users. Password for all: ${DEMO_PASSWORD}`)
    console.log(masters ? 'seeded the DCA January 2027 master data' : 'master data already present')
    console.log(admissions ? 'seeded admissions: APP-2026-0187 and DCA-B with 33 enrolled' : 'admissions already present')
    console.log(parents ? 'seeded guardians: Section B, 28 agreed to timetable messages, 3 not, 2 unverified; Sanjay Verma for Riya' : 'guardians already present')
    console.log(timetable ? 'seeded timetable: version 3 published, version 4 draft with 2 hard conflicts' : 'timetable already present')
    console.log(campus ? `seeded campus: Seminar Hall booked until 14:00 on ${campus}, 5 technicians, 3 requests` : 'campus already present')
    console.log(knowledge ? 'seeded policies: fee policy v4 (ended 30 June 2026) and v5, library, attendance, staff leave (staff only)' : 'policies already present')
    console.log(placement ? `seeded placement: Junior Database Assistant, 28 students agreed; ${placement.student_no} signs in as ${placement.email}` : 'placement already present')
    console.log(finance ? 'seeded finance: 33 receipts up to RCT-2026-1128 and this week\'s queue' : 'finance already present')
  } catch (e) {
    await db.query('ROLLBACK')
    throw e
  } finally {
    db.release()
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  seed()
    .then(() => ownerPool.end())
    .catch((e) => {
      console.error(e)
      process.exit(1)
    })
}
