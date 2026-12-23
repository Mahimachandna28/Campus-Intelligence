import type pg from 'pg'
import { splitPassages } from '../modules/knowledge/core.js'

const FEE_V4 = `## 1 Scope
This policy covers tuition, examination and other fees of all diploma and certificate programmes.

## 4.1 Withdrawal before the course starts
A student who withdraws before the first day of classes gets back the tuition paid, less a processing charge of ₹1,500.

## 4.2 Refund after the course starts
Refunds depend on the date the written request reaches the Accounts office:
| Written request received | Tuition refunded |
| Within 15 days of the start | 75% |
| 16 to 30 days after the start | 40% |
| More than 30 days after the start | No tuition refund |`

const FEE_V5 = `## 1 Scope
This policy covers tuition, examination and other fees of all diploma and certificate programmes of the Malwa Institute.

## 2.1 Instalments
The annual fee may be paid in three instalments: half at admission, a quarter before the second term and a quarter before the third term. A scholarship reduces the instalments in the same proportion.

## 3.1 Late payment
An instalment not paid within 15 days of its due date carries a late fee of ₹500. The registrar may waive it for a written reason.

## 4.1 Withdrawal before the course starts
A student who leaves before the first day of classes gets back the tuition paid, less a processing charge of ₹1,000.

## 4.2 Refund after the course starts
A student who leaves the course after it starts may ask for a tuition refund in writing. Refunds depend on the date the written request reaches the Accounts office:
| Written request received | Tuition refunded |
| Within 15 days of the start | 80% |
| 16 to 30 days after the start | 50% |
| More than 30 days after the start | No tuition refund |
The Accounts office calculates the amount and the finance head approves it. Examination fees already paid to the board are not refunded.`

const LIBRARY = `## 2.1 Borrowing
A student may borrow up to 3 books at a time, for 14 days. A book can be renewed once if nobody has reserved it.

## 2.2 Late return
A book returned after its due date carries a charge of ₹5 a day, up to the price of the book.

## 3.2 Library deposit
The library deposit of ₹2,000 is refunded when a student completes the course or leaves the institute, after the library confirms that no book is outstanding. Ask for it on the No Dues form; the Accounts office pays it within 30 days of the form.`

const ATTENDANCE = `## 2.1 Minimum attendance
A student must attend at least 75% of the classes of each course to sit its examination.

## 2.3 Absence through illness
A student absent through illness gives a medical certificate to the class teacher within 7 days of returning. Certified absence counts towards the 75% for up to 10 days in a term.

## 3.1 Guardians informed
When attendance in a course falls below 80%, guardians who agreed to attendance messages are told.`

const STAFF_LEAVE = `## 2.1 Earned leave
Teaching and office staff earn 30 days of earned leave in a year. Up to 15 unused days carry over to the next year.

## 2.2 Casual leave
Staff have 8 days of casual leave a year, for short personal needs. Casual leave does not carry over.

## 3.1 Applying
Staff apply for leave through their head of department at least 3 working days before, except in an emergency.`

/**
 * Campus Knowledge for the case study (PRD §6.6 D, AC1–AC2): fee policy v4
 * ended on 30 June 2026 and v5 started on 1 July 2026; a staff-only leave
 * policy that students must never see. Runs once.
 */
export async function seedKnowledge(db: pg.PoolClient, orgId: string) {
  if ((await db.query(`SELECT 1 FROM policy_document WHERE organization_id = $1 LIMIT 1`, [orgId])).rowCount) return false
  const alok = (await db.query(`SELECT id FROM app_user WHERE organization_id = $1 AND email = 'alok@malwainstitute.example'`, [orgId])).rows[0].id
  await db.query(`SELECT set_config('app.organization_id', $1, true), set_config('app.actor_id', $2, true), set_config('app.request_id', 'seed', true)`, [orgId, alok])
  const ALL = ['student', 'guardian', 'staff']
  const docs: [string, string, string, string, [number, string, string, string | null, string[]][]][] = [
    ['FEE-POLICY', 'Fee policy', 'Accounts office', 'accounts@malwainstitute.example · 0731-400-1020', [
      [4, FEE_V4, '2025-07-01', '2026-06-30', ALL],
      [5, FEE_V5, '2026-07-01', null, ALL],
    ]],
    ['LIBRARY-RULES', 'Library rules', 'Library', 'library@malwainstitute.example · 0731-400-1060', [[2, LIBRARY, '2025-07-01', null, ['student', 'staff']]]],
    ['ATTENDANCE', 'Attendance rules', 'Registrar office', 'registrar@malwainstitute.example · 0731-400-1000', [[3, ATTENDANCE, '2026-01-01', null, ALL]]],
    ['STAFF-LEAVE', 'Staff leave policy', 'Registrar office', 'registrar@malwainstitute.example · 0731-400-1000', [[1, STAFF_LEAVE, '2026-04-01', null, ['staff']]]],
  ]
  for (const [code, title, office, contact, versions] of docs) {
    const doc = (await db.query(`INSERT INTO policy_document (code, title, owner_office, contact) VALUES ($1, $2, $3, $4) RETURNING id`, [code, title, office, contact])).rows[0].id
    for (const [number, text, from, to, audience] of versions) {
      const v = (
        await db.query(
          `INSERT INTO policy_version (document_id, number, status, audience, valid_from, valid_to, source_name, approved_by, approved_at) VALUES ($1, $2, 'approved', $3, $4, $5, $6, $7, now()) RETURNING id`,
          [doc, number, audience, from, to, `${title} v${number}.pdf`, alok],
        )
      ).rows[0].id
      for (const [i, p] of splitPassages(text).entries()) {
        await db.query(`INSERT INTO policy_passage (version_id, seq, section, heading, body, audience) VALUES ($1, $2, $3, $4, $5, $6)`, [v, i + 1, p.section, p.heading, p.body, audience])
      }
    }
  }
  return true
}
