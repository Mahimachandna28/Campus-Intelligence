import type { Db } from '../../db/pool.js'
import { audit } from '../../lib/audit.js'
import { ApiError, conflict, notFound, unprocessable } from '../../lib/errors.js'
import { publish } from '../../lib/outbox.js'
import { todayIST } from '../admissions/common.js'
import { FORMULA, decide, earliestFirst, payerName, rank, type Candidate, type PaymentFacts, type Scored } from './match.js'

export const rupees = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
export const toPaise = (r: number) => Math.round(r * 100)

export type PaymentRow = {
  id: string
  bank_account_id: string
  bank_reference: string
  value_date: string
  amount_paise: number
  narration: string | null
  status: 'queued' | 'receipted' | 'not_fee' | 'returned'
  version: number
  [k: string]: unknown
}

export const PAYMENT_COLUMNS = `p.id, p.bank_account_id, p.bank_reference, p.statement_id, to_char(p.value_date, 'YYYY-MM-DD') AS value_date, p.amount_paise,
  p.narration, p.payer_name, p.status, p.status_changed_at, p.best_score, p.best_application_id, p.formula, p.not_fee_reason, p.notes, p.version, p.created_at`

export async function loadPayment(db: Db, id: string, lock = false): Promise<PaymentRow> {
  const row = (await db.query(`SELECT ${PAYMENT_COLUMNS} FROM payment p WHERE p.id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id])).rows[0]
  if (!row) throw notFound('No such payment.')
  return row
}

/** Everyone with something still to pay on an active fee plan (offered, accepted or enrolled). */
export async function loadCandidates(db: Db): Promise<(Candidate & { status: string; mobile: string; guardian_mobile: string | null; section: string | null })[]> {
  const { rows } = await db.query(
    `SELECT a.id AS application_id, a.application_no, st.student_no, a.full_name AS name, a.guardian->>'full_name' AS guardian_name,
            a.status, a.mobile, a.guardian->>'mobile' AS guardian_mobile, coalesce(sec.code, hs.code) AS section,
            json_agg(json_build_object('id', i.id, 'seq', i.seq, 'due', to_char(i.due_on, 'YYYY-MM-DD'), 'outstanding_paise', i.amount_paise - i.paid_paise) ORDER BY i.seq) AS instalments
       FROM fee_plan p
       JOIN application a ON a.id = p.application_id
       JOIN fee_plan_instalment i ON i.fee_plan_id = p.id
       LEFT JOIN student st ON st.application_id = a.id
       LEFT JOIN section sec ON sec.id = st.section_id
       LEFT JOIN LATERAL (SELECT s.code FROM seat_hold h JOIN section s ON s.id = h.section_id WHERE h.application_id = a.id ORDER BY h.created_at DESC LIMIT 1) hs ON true
      WHERE p.status = 'active' AND a.status IN ('offered', 'accepted', 'enrolled')
      GROUP BY a.id, st.student_no, sec.code, hs.code`,
  )
  return rows.map((r) => ({ ...r, instalments: r.instalments.map((i: { outstanding_paise: string | number }) => ({ ...i, outstanding_paise: Number(i.outstanding_paise) })) }))
}

export type Part = { instalment_id: string | null; application_id: string; amount_paise: number }
type Meta = { how: 'rule' | 'person'; note?: string | null; scored?: Scored[] }

/**
 * Connects a payment to instalments (§6.4 F8–F9), in one transaction:
 * allocations, instalment balances, receipts, payment state and events.
 * What is left of the payment after the parts becomes credit for the first
 * student named. Nothing is updated in place except running balances.
 */
export async function allocate(db: Db, paymentId: string, requested: Part[], meta: Meta) {
  const pay = await loadPayment(db, paymentId, true)
  if (pay.status !== 'queued') throw conflict('ALREADY_MATCHED', `This payment is already ${pay.status.replace('_', ' ')}.`, { status: pay.status })
  if (!requested.length) throw unprocessable('INVALID', 'Say where the money goes.', [{ name: 'allocations', problem: 'at least one part' }])
  const sum = requested.reduce((s, p) => s + p.amount_paise, 0)
  if (sum > pay.amount_paise) {
    throw new ApiError(422, 'OVER_ALLOCATED', `The parts add up to ${rupees(sum)}, more than the payment of ${rupees(pay.amount_paise)}.`, [], { allocated_paise: sum, payment_paise: pay.amount_paise })
  }
  const seen = new Set<string>()
  const firstPaidBefore = new Map<string, boolean>()
  const parts: (Part & { seq: number | null })[] = []
  for (const p of requested) {
    if (p.amount_paise <= 0) throw unprocessable('INVALID', 'Each part must be more than zero.', [{ name: 'allocations', problem: 'amount above 0' }])
    if (!p.instalment_id) {
      parts.push({ ...p, seq: null })
      continue
    }
    if (seen.has(p.instalment_id)) throw unprocessable('INVALID', 'The same instalment appears twice.', [{ name: 'allocations', problem: 'one part per instalment' }])
    seen.add(p.instalment_id)
    const i = (
      await db.query(
        `SELECT i.id, i.seq, i.amount_paise, i.paid_paise, f.application_id, f.status AS plan_status
           FROM fee_plan_instalment i JOIN fee_plan f ON f.id = i.fee_plan_id WHERE i.id = $1 FOR UPDATE OF i`,
        [p.instalment_id],
      )
    ).rows[0]
    if (!i) throw unprocessable('INVALID', 'No such instalment.', [{ name: 'allocations', problem: 'unknown instalment' }])
    if (i.plan_status !== 'active') throw conflict('PLAN_CANCELLED', 'This fee plan was cancelled.')
    const due = Number(i.amount_paise) - Number(i.paid_paise)
    if (due === 0) throw conflict('INSTALMENT_PAID', `Instalment ${i.seq} is already paid.`)
    if (p.amount_paise > due) throw unprocessable('OVER_DUE', `Instalment ${i.seq} has ${rupees(due)} due, less than ${rupees(p.amount_paise)}.`, [{ name: 'allocations', problem: 'more than the amount due' }])
    if (!firstPaidBefore.has(i.application_id)) {
      const first = (await db.query(`SELECT i.amount_paise, i.paid_paise FROM fee_plan_instalment i JOIN fee_plan f ON f.id = i.fee_plan_id WHERE f.application_id = $1 AND f.status = 'active' AND i.seq = 1`, [i.application_id])).rows[0]
      firstPaidBefore.set(i.application_id, !!first && Number(first.paid_paise) >= Number(first.amount_paise))
    }
    parts.push({ ...p, application_id: i.application_id, seq: i.seq })
  }
  const credit = pay.amount_paise - sum
  if (credit > 0) parts.push({ instalment_id: null, application_id: parts[0].application_id, amount_paise: credit, seq: null })

  const scoreOf = (appId: string) => meta.scored?.find((s) => s.application_id === appId)
  for (const p of parts) {
    const s = scoreOf(p.application_id)
    await db.query(
      `INSERT INTO payment_allocation (payment_id, application_id, instalment_id, amount_paise, how, score, reasons, formula, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [pay.id, p.application_id, p.instalment_id, p.amount_paise, meta.how, s?.score ?? null, s ? JSON.stringify(s.reasons) : null, s ? FORMULA : null, meta.note ?? null],
    )
    if (p.instalment_id) await db.query(`UPDATE fee_plan_instalment SET paid_paise = paid_paise + $2, version = version + 1 WHERE id = $1`, [p.instalment_id, p.amount_paise])
  }
  await db.query(`UPDATE payment SET status = 'receipted', status_changed_at = now(), version = version + 1 WHERE id = $1`, [pay.id])

  // One receipt per student in this payment.
  const byApp = new Map<string, number>()
  for (const p of parts) byApp.set(p.application_id, (byApp.get(p.application_id) ?? 0) + p.amount_paise)
  const year = Number(todayIST().slice(0, 4))
  const receipts = []
  const events = new Set<string>(['payment_receipted'])
  for (const [appId, amount] of byApp) {
    const n = (await db.query(`SELECT next_number($1) AS n`, [`receipt:${year}`])).rows[0].n
    const no = `RCT-${year}-${String(n).padStart(4, '0')}`
    await db.query(`INSERT INTO receipt (receipt_no, year, payment_id, application_id, amount_paise) VALUES ($1, $2, $3, $4, $5)`, [no, year, pay.id, appId, amount])
    const a = (await db.query(`SELECT application_no, full_name FROM application WHERE id = $1`, [appId])).rows[0]
    receipts.push({ receipt_no: no, application_no: a.application_no, name: a.full_name, amount_paise: amount })
    // Admissions waits for this event to enrol (§6.4 H).
    if (firstPaidBefore.get(appId) === false) {
      const first = (await db.query(`SELECT i.amount_paise, i.paid_paise FROM fee_plan_instalment i JOIN fee_plan f ON f.id = i.fee_plan_id WHERE f.application_id = $1 AND f.status = 'active' AND i.seq = 1`, [appId])).rows[0]
      if (Number(first.paid_paise) >= Number(first.amount_paise)) {
        await publish(db, 'first_instalment_paid', { type: 'application', id: appId }, { application_no: a.application_no, receipt_no: no })
        events.add('first_instalment_paid')
      }
    }
  }
  await audit(db, 'payment.allocate', { type: 'payment', id: pay.id }, {
    before: { status: 'queued' },
    after: { status: 'receipted', how: meta.how, parts: parts.map((p) => ({ application_id: p.application_id, instalment_id: p.instalment_id, amount_paise: p.amount_paise })), receipts: receipts.map((r) => r.receipt_no), note: meta.note ?? null },
  })
  await publish(db, 'payment_receipted', { type: 'payment', id: pay.id }, { receipts: receipts.map((r) => r.receipt_no) })
  return { status: 'receipted' as const, receipts, credit_paise: credit, events: [...events] }
}

/** Scores one payment and matches it when the rule allows (§6.4 F5–F7). */
export async function scoreAndMaybeMatch(db: Db, p: PaymentRow, candidates: Candidate[]) {
  const facts: PaymentFacts = { amount_paise: p.amount_paise, value_date: p.value_date, narration: p.narration }
  const ranked = rank(facts, candidates)
  const verdict = decide(ranked)
  await db.query(`UPDATE payment SET best_score = $2, best_application_id = $3, formula = $4, version = version + 1 WHERE id = $1`, [p.id, ranked[0]?.score ?? null, ranked[0]?.application_id ?? null, FORMULA])
  if (!verdict.automatic) return { matched: false as const, ranked, why: verdict.why }
  const c = verdict.automatic
  const open = c.instalments.filter((i) => i.outstanding_paise > 0)
  const { parts } = earliestFirst(p.amount_paise, open)
  const out = await allocate(db, p.id, parts.map((x) => ({ ...x, application_id: c.application_id })), { how: 'rule', note: `Matched by rule ${FORMULA}: ${verdict.why}.`, scored: ranked })
  // Keep the in-memory list right for the next line of the same file.
  for (const x of parts) {
    const i = c.instalments.find((y) => y.id === x.instalment_id)
    if (i) i.outstanding_paise -= x.amount_paise
  }
  return { matched: true as const, ranked, why: verdict.why, result: out }
}

export type StatementLine = { line: number; value_date: string; narration: string; reference: string; debit_paise: number; credit_paise: number }

/**
 * Imports a statement (§6.4 F3–F7, I): all or nothing. The totals must agree;
 * a line seen before (same bank reference) is skipped; new credits are scored
 * and matched where the rule allows.
 */
export async function importStatement(
  db: Db,
  input: { bank_account_id: string; file_name: string | null; file_sha256: string; opening_paise: number; closing_paise: number; lines: StatementLine[] },
) {
  const acct = (await db.query(`SELECT id, status FROM bank_account WHERE id = $1`, [input.bank_account_id])).rows[0]
  if (!acct) throw unprocessable('INVALID', 'Choose one of the institute’s bank accounts.', [{ name: 'bank_account_id', problem: 'unknown account' }])
  if (acct.status !== 'active') throw conflict('ACCOUNT_CLOSED', 'This bank account is closed.')

  const credits = input.lines.reduce((s, l) => s + l.credit_paise, 0)
  const debits = input.lines.reduce((s, l) => s + l.debit_paise, 0)
  const difference = input.opening_paise + credits - debits - input.closing_paise
  if (difference !== 0) {
    throw new ApiError(422, 'TOTAL_MISMATCH', `Statement total differs by ${rupees(Math.abs(difference))}. Nothing was imported.`, [], {
      difference_paise: difference,
      opening_paise: input.opening_paise,
      credits_paise: credits,
      debits_paise: debits,
      closing_paise: input.closing_paise,
    })
  }

  const st = (
    await db.query(
      `INSERT INTO bank_statement (bank_account_id, file_name, file_sha256, opening_paise, closing_paise, credits_paise, debits_paise, lines, new_lines, known_lines, debit_lines, matched, queued, formula)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, 0, 0, 0, 0, $9) RETURNING id`,
      [acct.id, input.file_name, input.file_sha256, input.opening_paise, input.closing_paise, credits, debits, input.lines.length, FORMULA],
    )
  ).rows[0].id

  const fresh: PaymentRow[] = []
  let known = 0
  let debitLines = 0
  for (const l of input.lines) {
    if (l.credit_paise === 0) {
      debitLines++
      continue
    }
    const ins = await db.query(
      `INSERT INTO payment (bank_account_id, bank_reference, statement_id, value_date, amount_paise, narration, payer_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (organization_id, bank_account_id, bank_reference) DO NOTHING RETURNING id`,
      [acct.id, l.reference, st, l.value_date, l.credit_paise, l.narration || null, payerName(l.narration) || null],
    )
    if (!ins.rowCount) known++
    else fresh.push(await loadPayment(db, ins.rows[0].id))
  }

  const candidates = await loadCandidates(db)
  let matched = 0
  const auto: { bank_reference: string; receipt_no: string; application_no: string; why: string }[] = []
  for (const p of fresh) {
    const r = await scoreAndMaybeMatch(db, p, candidates)
    if (r.matched) {
      matched++
      for (const rc of r.result.receipts) auto.push({ bank_reference: p.bank_reference, receipt_no: rc.receipt_no, application_no: rc.application_no, why: r.why })
    }
  }
  const queued = fresh.length - matched
  // Lines already waiting are scored again: plans change between imports (an
  // offer is made, an instalment is paid). Only the shown best changes; a
  // person decides these, so no automatic match, and the version stays.
  const freshIds = new Set(fresh.map((p) => p.id))
  const waiting = (await db.query(`SELECT ${PAYMENT_COLUMNS} FROM payment p WHERE p.status = 'queued'`)).rows.filter((p) => !freshIds.has(p.id))
  for (const p of waiting) {
    const top = rank({ amount_paise: p.amount_paise, value_date: p.value_date, narration: p.narration }, candidates)[0]
    if ((top?.score ?? null) !== p.best_score || (top?.application_id ?? null) !== p.best_application_id) {
      await db.query(`UPDATE payment SET best_score = $2, best_application_id = $3, formula = $4 WHERE id = $1`, [p.id, top?.score ?? null, top?.application_id ?? null, FORMULA])
    }
  }
  await db.query(`UPDATE bank_statement SET new_lines = $2, known_lines = $3, debit_lines = $4, matched = $5, queued = $6 WHERE id = $1`, [st, fresh.length, known, debitLines, matched, queued])
  await audit(db, 'statement.import', { type: 'bank_statement', id: st }, { after: { file_sha256: input.file_sha256, lines: input.lines.length, new: fresh.length, already_known: known, matched, in_queue: queued } })
  if (queued) await publish(db, 'payments_queued', { type: 'bank_statement', id: st }, { in_queue: queued })
  return { statement_id: st, lines: input.lines.length, credits: input.lines.length - debitLines, debits: debitLines, new: fresh.length, already_known: known, matched, in_queue: queued, automatic: auto, formula: FORMULA }
}

/** Live credit: money kept for a student beyond what was due, less approved refunds. */
export async function creditBalance(db: Db, applicationId: string) {
  const r = (
    await db.query(
      `SELECT (SELECT coalesce(sum(amount_paise), 0) FROM payment_allocation WHERE application_id = $1 AND instalment_id IS NULL)
            - (SELECT coalesce(sum(amount_paise), 0) FROM finance_request WHERE application_id = $1 AND kind = 'refund' AND status = 'approved') AS credit`,
      [applicationId],
    )
  ).rows[0]
  return Number(r.credit)
}

/**
 * Undoes every live allocation of a payment with reversal entries (§6.4 G, I).
 * Instalments reopen and receipts are cancelled; nothing is removed.
 */
export async function reversePayment(db: Db, paymentId: string, kind: 'wrong_match' | 'returned', reason: string) {
  const pay = await loadPayment(db, paymentId, true)
  if (pay.status === 'returned') throw conflict('ALREADY_RETURNED', 'This payment is already returned.')
  const live = (
    await db.query(
      `SELECT a.id, a.application_id, a.instalment_id, a.amount_paise FROM payment_allocation a
        WHERE a.payment_id = $1 AND a.reverses_id IS NULL AND NOT EXISTS (SELECT 1 FROM payment_allocation r WHERE r.reverses_id = a.id)`,
      [pay.id],
    )
  ).rows
  if (kind === 'wrong_match' && !live.length) throw conflict('NOTHING_TO_REVERSE', 'This payment is not matched to anyone.')
  for (const a of live) {
    if (!a.instalment_id) {
      const credit = await creditBalance(db, a.application_id)
      if (credit < Number(a.amount_paise)) throw conflict('CREDIT_REFUNDED', 'Part of this payment was kept as credit and has since been refunded.')
    }
    await db.query(`INSERT INTO payment_allocation (payment_id, application_id, instalment_id, amount_paise, reverses_id, how, note) VALUES ($1, $2, $3, $4, $5, 'reversal', $6)`, [
      pay.id,
      a.application_id,
      a.instalment_id,
      -Number(a.amount_paise),
      a.id,
      reason,
    ])
    if (a.instalment_id) await db.query(`UPDATE fee_plan_instalment SET paid_paise = paid_paise - $2, version = version + 1 WHERE id = $1`, [a.instalment_id, a.amount_paise])
  }
  const cancelled = (await db.query(`UPDATE receipt SET status = 'cancelled', cancelled_reason = $2, version = version + 1 WHERE payment_id = $1 AND status = 'issued' RETURNING receipt_no`, [pay.id, reason])).rows.map((r) => r.receipt_no)
  const to = kind === 'returned' ? 'returned' : 'queued'
  await db.query(`UPDATE payment SET status = $2, status_changed_at = now(), version = version + 1 WHERE id = $1`, [pay.id, to])
  await audit(db, 'payment.reverse', { type: 'payment', id: pay.id }, { before: { status: pay.status }, after: { status: to, kind, reason, cancelled_receipts: cancelled } })
  // The officer is told; the student is not, automatically (§6.4 I).
  await publish(db, 'payment_reversed', { type: 'payment', id: pay.id }, { kind, cancelled_receipts: cancelled, application_ids: [...new Set(live.map((l) => l.application_id))] })
  return { status: to, cancelled_receipts: cancelled, reversed_entries: live.length }
}
