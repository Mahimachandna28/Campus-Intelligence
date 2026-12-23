import type pg from 'pg'
import { todayIST } from '../modules/admissions/common.js'
import { importStatement, type StatementLine } from '../modules/finance/core.js'

/**
 * Campus Finance for the case study (PRD §3.3, §6.4 D). Two statements of the
 * fees account, imported through the same code as the screen:
 *   - an earlier one, where all 33 enrolled students paid their first
 *     instalment with their application number: matched by rule, receipts
 *     RCT-2026-1096 to RCT-2026-1128;
 *   - this week's, with lines nobody recognizes, including ₹28,600 by UPI from
 *     "SANJAY K VERMA" with no reference. Riya's receipt will be RCT-2026-1129.
 * Runs once: skipped when the fees account exists.
 */
export async function seedFinance(db: pg.PoolClient, orgId: string) {
  const as = (actor: string) => db.query(`SELECT set_config('app.organization_id', $1, true), set_config('app.actor_id', $2, true), set_config('app.request_id', 'seed', true)`, [orgId, actor])
  const user = async (email: string) => (await db.query('SELECT id FROM app_user WHERE organization_id = $1 AND email = $2', [orgId, email])).rows[0].id as string
  if ((await db.query(`SELECT 1 FROM bank_account WHERE organization_id = $1`, [orgId])).rowCount) return false

  const farida = await user('farida@malwainstitute.example')
  await as(farida)
  const acct = (await db.query(`INSERT INTO bank_account (name, bank, account_last4) VALUES ('Fees account', 'State Bank of India', '4471') RETURNING id`)).rows[0].id
  const today = todayIST()
  const day = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

  // Earlier statement: the enrolled students' first instalments.
  const paid = (
    await db.query(
      `SELECT a.application_no, a.guardian->>'full_name' AS guardian, i.amount_paise
         FROM student st JOIN application a ON a.id = st.application_id
         JOIN fee_plan f ON f.application_id = a.id AND f.status = 'active'
         JOIN fee_plan_instalment i ON i.fee_plan_id = f.id AND i.seq = 1
        ORDER BY st.student_no`,
    )
  ).rows
  const first: StatementLine[] = paid.map((p, k) => ({
    line: k + 2,
    value_date: day(-12 - (k % 4)),
    // "NEFT-R SHARMA-APP-2026-0117 FEE": an initial, the surname and the application number.
    narration: `${['NEFT', 'UPI', 'IMPS'][k % 3]}-${'ABCDEGHKMNPRSV'[k % 14]} ${String(p.guardian).split(' ')[0].toUpperCase()}-${p.application_no} FEE`,
    reference: `N${String(5_118_340_000 + k * 7919)}`,
    debit_paise: 0,
    credit_paise: p.amount_paise,
  }))
  first.push({ line: first.length + 2, value_date: day(-11), narration: 'SBI CHARGES GST', reference: 'CHG-NOV-4471', debit_paise: 35400, credit_paise: 0 })
  // Receipts for these 33 end at RCT-2026-1128 (§6.4 D: Riya's is RCT-2026-1129).
  const year = Number(today.slice(0, 4))
  await db.query(`INSERT INTO number_counter (organization_id, name, value) VALUES ($1, $2, $3)`, [orgId, `receipt:${year}`, 1128 - paid.length])
  const opening = 184_000_000
  const sum = (ls: StatementLine[]) => ls.reduce((s, l) => s + l.credit_paise - l.debit_paise, 0)
  const a = await importStatement(db, { bank_account_id: acct, file_name: 'sbi-4471-earlier.csv', file_sha256: 'seed-earlier', opening_paise: opening, closing_paise: opening + sum(first), lines: first })
  if (a.matched !== paid.length) throw new Error(`seed: expected ${paid.length} automatic matches, got ${a.matched}`)

  // This week's statement: the queue Farida opens on Thursday.
  const week: StatementLine[] = [
    { line: 2, value_date: today, narration: 'UPI-SANJAY K VERMA-COLLEGE FEE', reference: '634412098871', debit_paise: 0, credit_paise: 2_860_000 },
    { line: 3, value_date: day(-1), narration: 'NEFT-SHREE GANESH CATERERS-DEPOSIT REFUND', reference: 'N5120044817', debit_paise: 0, credit_paise: 450_000 },
    { line: 4, value_date: day(-1), narration: 'CASH DEP INDORE MAIN BR', reference: 'CSH-77120', debit_paise: 0, credit_paise: 500_000 },
    { line: 5, value_date: day(-2), narration: 'IMPS-MEENA SOLANKI-SECOND INSTALMENT', reference: 'I6339120055', debit_paise: 0, credit_paise: 1_430_000 },
    { line: 6, value_date: day(-2), narration: 'TO VENDOR-LAB CONSUMABLES', reference: 'CHQ-004512', debit_paise: 1_240_000, credit_paise: 0 },
  ]
  const before = opening + sum(first)
  await importStatement(db, { bank_account_id: acct, file_name: 'sbi-4471-this-week.csv', file_sha256: 'seed-week', opening_paise: before, closing_paise: before + sum(week), lines: week })
  // Receipts were issued the morning after the bank credited the money.
  await db.query(`UPDATE receipt r SET issued_at = (p.value_date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata' + interval '11 hours' FROM payment p WHERE p.id = r.payment_id AND (p.value_date + 1) < current_date`)
  // Lines that nobody has matched have been waiting since the day the bank credited them.
  await db.query(`UPDATE payment SET status_changed_at = value_date::timestamp AT TIME ZONE 'Asia/Kolkata' + interval '10 hours' WHERE status = 'queued'`)
  return true
}
