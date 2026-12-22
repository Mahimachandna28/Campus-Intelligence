/**
 * Payment matching (PRD §6.4 G), a pure function: the same payment and the
 * same open instalments always give the same points. Its version is stored
 * with every result, so a later change of weights can be told apart.
 *
 *   Amount     40  equal to an open instalment (15 if equal to the total due)
 *   Reference  30  application number or student number found in the text
 *   Name       20  similarity of payer and student or guardian name × 20
 *   Date       10  within 7 days of the due date
 *
 * Matched without a person only at 90 points or more, with no second
 * candidate within 15 points. Everything else waits for a person.
 */
export const FORMULA = 'match-1.2'
export const AUTOMATIC_FROM = 90
export const CLEAR_LEAD = 15

export type OpenInstalment = { id: string; seq: number; due: string; outstanding_paise: number }
export type Candidate = {
  application_id: string
  application_no: string
  student_no: string | null
  name: string
  guardian_name: string | null
  instalments: OpenInstalment[]
}
export type PaymentFacts = { amount_paise: number; value_date: string; narration: string | null }
export type Reasons = { amount: number; reference: number; name: number; date: number }
export type Scored = Candidate & {
  score: number
  reasons: Reasons
  /** Each signal in words, for the queue. */
  explain: Record<keyof Reasons, string>
  name_similarity: number
  /** The instalment the amount points to, if any. */
  instalment_id: string | null
}

// Words in a narration that are not part of the payer's name.
const NOISE = new Set([
  'UPI', 'NEFT', 'IMPS', 'RTGS', 'CHQ', 'CHEQUE', 'CLG', 'CASH', 'DEP', 'DEPOSIT', 'TRF', 'TRANSFER', 'BY', 'FROM', 'TO', 'INB', 'MB', 'BIL', 'ONL', 'CR', 'DR',
  'COLLEGE', 'FEE', 'FEES', 'ADMISSION', 'TUITION', 'INSTALMENT', 'INSTALLMENT', 'PAYMENT', 'PAY', 'FOR', 'OF', 'THE', 'AND', 'MR', 'MRS', 'MS', 'SHRI', 'SMT', 'DR',
  'INST', 'ND', 'ST', 'RD', 'TH', 'FIRST', 'SECOND', 'THIRD', 'PART',
  'SBI', 'HDFC', 'ICICI', 'AXIS', 'PNB', 'BOB', 'KOTAK', 'BANK', 'LTD', 'PVT',
])

const words = (s: string) => s.toUpperCase().split(/[^A-Z]+/).filter(Boolean)

/** The payer's name as it appears in the narration: "UPI-SANJAY K VERMA-COLLEGE FEE" → "SANJAY K VERMA". */
export function payerName(narration: string | null) {
  if (!narration) return ''
  const refs = /(APP|STU)[\s-]*\d{2,4}[\s-]*\d{4}/gi
  return words(narration.replace(refs, ' '))
    .filter((w) => !NOISE.has(w))
    .join(' ')
}

/**
 * How alike two names are, from 0 to 1. Each word of one name is paired with
 * its best partner in the other: the same word counts 1, an initial for the
 * word ("K" for "KUMAR") 0.7, the same first letter 0.125. Initials and first
 * letters count only when at least one whole word is the same, so "K" alone
 * does not make Kavita Jain a match. The score is the sum over both names
 * divided by their number of words (a Dice coefficient).
 *
 * "SANJAY K VERMA" and "Sanjay Kumar Verma": (1 + 0.7 + 1) × 2 / 6 = 0.90
 * "SANJAY K VERMA" and "Suresh Verma":       (0.125 + 1) × 2 / 5 = 0.45
 */
export function nameSimilarity(a: string, b: string) {
  const x = words(a)
  const y = words(b)
  if (!x.length || !y.length) return 0
  const exact = x.some((w) => w.length > 1 && y.includes(w))
  const pair = (w: string, v: string) => {
    if (w === v) return w.length > 1 || v.length > 1 ? 1 : 0
    if (!exact) return 0
    if ((w.length === 1 && v.startsWith(w)) || (v.length === 1 && w.startsWith(v))) return 0.7
    return w[0] === v[0] ? 0.125 : 0
  }
  const best = (from: string[], to: string[]) => from.reduce((s, w) => s + Math.max(...to.map((v) => pair(w, v))), 0)
  return Math.min(1, (best(x, y) + best(y, x)) / (x.length + y.length))
}

const compact = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '')
const days = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000
const rupees = (p: number) => `₹${Math.round(p / 100).toLocaleString('en-IN')}`

export function scoreCandidate(p: PaymentFacts, c: Candidate): Scored {
  const open = [...c.instalments].filter((i) => i.outstanding_paise > 0).sort((a, b) => a.due.localeCompare(b.due) || a.seq - b.seq)
  const totalDue = open.reduce((s, i) => s + i.outstanding_paise, 0)

  const exact = open.find((i) => i.outstanding_paise === p.amount_paise)
  const amount = exact ? 40 : open.length > 1 && totalDue === p.amount_paise ? 15 : 0

  const text = compact(p.narration ?? '')
  const refFound = [c.application_no, c.student_no].filter((r): r is string => !!r).find((r) => text.includes(compact(r)))
  const reference = refFound ? 30 : 0

  const payer = payerName(p.narration)
  const sims = [nameSimilarity(payer, c.name), c.guardian_name ? nameSimilarity(payer, c.guardian_name) : 0]
  const similarity = Math.max(...sims)
  const name = Math.round(similarity * 20)
  const whoseName = sims[1] > sims[0] ? `guardian ${c.guardian_name}` : c.name

  const target = exact ?? open[0]
  const date = target && days(p.value_date, target.due) <= 7 ? 10 : 0

  return {
    ...c,
    score: amount + reference + name + date,
    reasons: { amount, reference, name, date },
    explain: {
      amount: exact ? `Equal to instalment ${exact.seq} (${rupees(exact.outstanding_paise)})` : amount ? `Equal to everything due (${rupees(totalDue)})` : `Not equal to an open instalment`,
      reference: refFound ? `${refFound} found in the text` : 'No application or student number in the text',
      name: payer ? `"${payer}" is ${Math.round(similarity * 100)}% like ${whoseName}` : 'No payer name in the text',
      date: target ? (date ? `Within 7 days of the due date ${target.due}` : `More than 7 days from the due date ${target.due}`) : 'Nothing due',
    },
    name_similarity: Math.round(similarity * 100) / 100,
    instalment_id: exact?.id ?? null,
  }
}

/** All candidates, best first; ties by application number so the order is stable. */
export function rank(p: PaymentFacts, candidates: Candidate[]) {
  return candidates
    .filter((c) => c.instalments.some((i) => i.outstanding_paise > 0))
    .map((c) => scoreCandidate(p, c))
    .sort((a, b) => b.score - a.score || a.application_no.localeCompare(b.application_no))
}

/** The rule for matching without a person (§6.4 F7). */
export function decide(ranked: Scored[]): { automatic: Scored | null; why: string } {
  const [first, second] = ranked
  if (!first) return { automatic: null, why: 'No open instalment fits.' }
  if (first.score < AUTOMATIC_FROM) return { automatic: null, why: `Best score ${first.score} is below ${AUTOMATIC_FROM}.` }
  if (second && first.score - second.score < CLEAR_LEAD) return { automatic: null, why: `${second.application_no} is within ${CLEAR_LEAD} points.` }
  return { automatic: first, why: first.reasons.reference ? 'reference found' : `score ${first.score}` }
}

/**
 * Splits an amount over open instalments, earliest due first (§6.4 G). What is
 * left after everything due becomes the student's credit.
 */
export function earliestFirst(amount: number, open: OpenInstalment[]) {
  const parts: { instalment_id: string; amount_paise: number }[] = []
  let left = amount
  for (const i of [...open].sort((a, b) => a.due.localeCompare(b.due) || a.seq - b.seq)) {
    if (left <= 0) break
    const take = Math.min(left, i.outstanding_paise)
    if (take > 0) parts.push({ instalment_id: i.id, amount_paise: take })
    left -= take
  }
  return { parts, credit_paise: left }
}
