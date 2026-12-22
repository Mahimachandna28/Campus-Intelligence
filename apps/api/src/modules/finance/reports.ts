import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Db } from '../../db/pool.js'
import { withTx } from '../../db/tx.js'
import { toCsv } from '../../lib/csv.js'
import { notFound } from '../../lib/errors.js'
import { todayIST } from '../admissions/common.js'
import { creditBalance } from './core.js'

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD')
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

/** One student's money: the plan, what was paid and how, credit and what is still due (§6.4 H). */
export async function ledger(db: Db, applicationNo: string) {
  const a = (
    await db.query(
      `SELECT a.id, a.application_no, a.full_name, a.status, a.guardian, a.mobile, st.student_no, coalesce(sec.code, hs.code) AS section
         FROM application a LEFT JOIN student st ON st.application_id = a.id LEFT JOIN section sec ON sec.id = st.section_id
         LEFT JOIN LATERAL (SELECT s.code FROM seat_hold h JOIN section s ON s.id = h.section_id WHERE h.application_id = a.id ORDER BY h.created_at DESC LIMIT 1) hs ON true
        WHERE a.application_no = $1`,
      [applicationNo],
    )
  ).rows[0]
  if (!a) throw notFound('No application with this number.')
  const plan = (await db.query(`SELECT id, total_paise, scholarship_paise, scholarship_code, waived_paise, payable_paise, refundable_paise, status FROM fee_plan WHERE application_id = $1 ORDER BY (status = 'active') DESC, created_at DESC LIMIT 1`, [a.id])).rows[0] ?? null
  const instalments = plan
    ? (await db.query(`SELECT id, seq, to_char(due_on, 'YYYY-MM-DD') AS due, amount_paise, paid_paise, amount_paise - paid_paise AS outstanding_paise FROM fee_plan_instalment WHERE fee_plan_id = $1 ORDER BY seq`, [plan.id])).rows
    : []
  const entries = (
    await db.query(
      `SELECT x.id, x.amount_paise, x.how, x.note, x.reverses_id, x.created_at, i.seq, p.id AS payment_id, p.bank_reference, to_char(p.value_date, 'YYYY-MM-DD') AS value_date,
              p.narration, u.full_name AS approved_by, x.score,
              (SELECT r.receipt_no FROM receipt r WHERE r.payment_id = x.payment_id AND r.application_id = x.application_id ORDER BY r.created_at DESC LIMIT 1) AS receipt_no,
              EXISTS (SELECT 1 FROM payment_allocation y WHERE y.reverses_id = x.id) AS reversed
         FROM payment_allocation x JOIN payment p ON p.id = x.payment_id
         LEFT JOIN fee_plan_instalment i ON i.id = x.instalment_id LEFT JOIN app_user u ON u.id = x.approved_by
        WHERE x.application_id = $1 ORDER BY x.created_at, x.id`,
      [a.id],
    )
  ).rows
  const receipts = (await db.query(`SELECT receipt_no, status, amount_paise, issued_at, cancelled_reason FROM receipt WHERE application_id = $1 ORDER BY issued_at`, [a.id])).rows
  const requests = (
    await db.query(
      `SELECT r.id, r.kind, r.status, r.amount_paise, r.reason, r.route, r.reversal_kind, r.created_at, r.decided_at, cu.full_name AS requested_by, du.full_name AS decided_by, i.seq AS instalment_seq
         FROM finance_request r LEFT JOIN fee_plan_instalment i ON i.id = r.instalment_id LEFT JOIN fee_plan f ON f.id = i.fee_plan_id
         LEFT JOIN app_user cu ON cu.id = r.created_by LEFT JOIN app_user du ON du.id = r.decided_by
        WHERE r.application_id = $1 OR f.application_id = $1
           OR r.payment_id IN (SELECT payment_id FROM payment_allocation WHERE application_id = $1)
        ORDER BY r.created_at DESC`,
      [a.id],
    )
  ).rows
  const today = todayIST()
  const paid = instalments.reduce((s: number, i: { paid_paise: number }) => s + i.paid_paise, 0)
  const due = instalments.reduce((s: number, i: { outstanding_paise: number }) => s + i.outstanding_paise, 0)
  const overdue = instalments.filter((i: { due: string; outstanding_paise: number }) => i.outstanding_paise > 0 && i.due < today).reduce((s: number, i: { outstanding_paise: number }) => s + i.outstanding_paise, 0)
  return {
    application: { application_no: a.application_no, full_name: a.full_name, status: a.status, student_no: a.student_no, section: a.section, guardian_name: a.guardian?.full_name ?? null },
    plan,
    instalments,
    entries,
    receipts,
    requests,
    totals: { paid_paise: paid, due_paise: due, overdue_paise: overdue, credit_paise: await creditBalance(db, a.id) },
  }
}

export async function financeReportRoutes(app: FastifyInstance) {
  /** Students with a fee plan, for "Search student" and the ledger. */
  app.get('/api/v1/ledgers', { config: { access: 'fee_plan.read' } }, async (req) => {
    const { q } = z.object({ q: z.string().trim().max(100).optional() }).strict().parse(req.query)
    return withTx(req.ctx(), async (db) => ({
      items: (
        await db.query(
          `SELECT a.application_no, a.full_name, a.status, st.student_no, a.guardian->>'full_name' AS guardian_name, f.payable_paise,
                  sum(i.paid_paise)::bigint AS paid_paise, sum(i.amount_paise - i.paid_paise)::bigint AS due_paise,
                  min(i.due_on) FILTER (WHERE i.paid_paise < i.amount_paise) AS next_due
             FROM fee_plan f JOIN application a ON a.id = f.application_id JOIN fee_plan_instalment i ON i.fee_plan_id = f.id
             LEFT JOIN student st ON st.application_id = a.id
            WHERE f.status = 'active' AND ($1::text IS NULL OR a.full_name ILIKE '%' || $1 || '%' OR a.application_no ILIKE '%' || $1 || '%'
                  OR st.student_no ILIKE '%' || $1 || '%' OR a.guardian->>'full_name' ILIKE '%' || $1 || '%')
            GROUP BY a.id, st.student_no, f.payable_paise
            ORDER BY a.full_name LIMIT 30`,
          [q || null],
        )
      ).rows.map((r) => ({ ...r, next_due: r.next_due ?? null })),
    }))
  })

  app.get('/api/v1/ledgers/:no', { config: { access: 'fee_plan.read' } }, async (req) => {
    const { no } = z.object({ no: z.string().max(30) }).parse(req.params)
    return withTx(req.ctx(), (db) => ledger(db, no))
  })

  /** Due, received and unmatched between two days (§12.6). */
  app.get('/api/v1/reports/collection', { config: { access: 'report.collection' } }, async (req) => {
    const today = todayIST()
    const q = z.object({ from: date.optional(), to: date.optional() }).strict().parse(req.query)
    const from = q.from ?? addDays(today, -29)
    const to = q.to ?? today
    return withTx(req.ctx(), async (db) => {
      const due = (
        await db.query(
          `SELECT count(*)::int AS n, coalesce(sum(i.amount_paise), 0)::bigint AS paise, coalesce(sum(i.paid_paise), 0)::bigint AS paid_paise
             FROM fee_plan_instalment i JOIN fee_plan f ON f.id = i.fee_plan_id WHERE f.status = 'active' AND i.due_on BETWEEN $1 AND $2`,
          [from, to],
        )
      ).rows[0]
      // Net of reversals, by the day the money arrived.
      const days = (
        await db.query(
          `SELECT to_char(p.value_date, 'YYYY-MM-DD') AS day, sum(x.amount_paise)::bigint AS paise
             FROM payment_allocation x JOIN payment p ON p.id = x.payment_id
            WHERE p.value_date BETWEEN $1 AND $2 GROUP BY p.value_date ORDER BY p.value_date`,
          [from, to],
        )
      ).rows
      const received = days.reduce((s, d) => s + d.paise, 0)
      const queue = (
        await db.query(
          `SELECT count(*)::int AS n, coalesce(sum(amount_paise), 0)::bigint AS paise,
                  count(*) FILTER (WHERE age <= 2)::int AS d0_2, count(*) FILTER (WHERE age BETWEEN 3 AND 7)::int AS d3_7,
                  count(*) FILTER (WHERE age BETWEEN 8 AND 30)::int AS d8_30, count(*) FILTER (WHERE age > 30)::int AS d31
             FROM (SELECT amount_paise, (now() AT TIME ZONE 'Asia/Kolkata')::date - value_date AS age FROM payment WHERE status = 'queued') q`,
        )
      ).rows[0]
      const overdue = (
        await db.query(
          `SELECT count(DISTINCT f.application_id)::int AS students, coalesce(sum(i.amount_paise - i.paid_paise), 0)::bigint AS paise
             FROM fee_plan_instalment i JOIN fee_plan f ON f.id = i.fee_plan_id
            WHERE f.status = 'active' AND i.due_on < $1 AND i.paid_paise < i.amount_paise`,
          [today],
        )
      ).rows[0]
      const how = (
        await db.query(
          `SELECT how, count(DISTINCT payment_id)::int AS n FROM payment_allocation x JOIN payment p ON p.id = x.payment_id
            WHERE x.reverses_id IS NULL AND p.value_date BETWEEN $1 AND $2 GROUP BY how`,
          [from, to],
        )
      ).rows
      return {
        from,
        to,
        due: { instalments: due.n, paise: due.paise, paid_paise: due.paid_paise },
        received: { paise: received, by_day: days },
        unmatched: { count: queue.n, paise: queue.paise, by_age: { '0-2': queue.d0_2, '3-7': queue.d3_7, '8-30': queue.d8_30, '31+': queue.d31 } },
        overdue,
        matched_by: Object.fromEntries(how.map((h) => [h.how, h.n])),
      }
    })
  })

  /** A journal file for the accountant (§6.4 H): one line per entry, reversals included. */
  app.get('/api/v1/reports/journal.csv', { config: { access: 'report.collection' } }, async (req, reply) => {
    const today = todayIST()
    const q = z.object({ from: date.optional(), to: date.optional() }).strict().parse(req.query)
    const rows = await withTx(req.ctx(), async (db) =>
      (
        await db.query(
          `SELECT to_char(p.value_date, 'YYYY-MM-DD') AS date, coalesce(r.receipt_no, '') AS voucher, p.bank_reference,
                  'Bank: ' || b.bank || ' ****' || b.account_last4 AS debit_account,
                  CASE WHEN x.instalment_id IS NULL THEN 'Student credit: ' ELSE 'Fees receivable: ' END || a.application_no AS credit_account,
                  to_char(x.amount_paise / 100.0, 'FM9999999990.00') AS amount, x.how AS entry, coalesce(i.seq::text, '') AS instalment
             FROM payment_allocation x JOIN payment p ON p.id = x.payment_id JOIN bank_account b ON b.id = p.bank_account_id
             JOIN application a ON a.id = x.application_id LEFT JOIN fee_plan_instalment i ON i.id = x.instalment_id
             LEFT JOIN LATERAL (SELECT r.receipt_no FROM receipt r WHERE r.payment_id = x.payment_id AND r.application_id = x.application_id
                                   AND r.created_at <= x.created_at ORDER BY r.created_at DESC LIMIT 1) r ON true
            WHERE p.value_date BETWEEN $1 AND $2 ORDER BY p.value_date, x.created_at, x.id`,
          [q.from ?? addDays(today, -29), q.to ?? today],
        )
      ).rows,
    )
    const cols = ['date', 'voucher', 'bank_reference', 'debit_account', 'credit_account', 'amount', 'entry', 'instalment']
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', 'attachment; filename="journal.csv"')
      .send(toCsv(cols, rows.map((r) => Object.fromEntries(cols.map((c) => [c, String(r[c] ?? '')])))))
  })
}
