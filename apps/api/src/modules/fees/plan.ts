/**
 * The fee plan (PRD §6.4 G). Deterministic code, never AI (PRD §13):
 *
 *   Payable     = Σ fee heads − scholarship
 *               = 62,000 − (10% × 48,000) = 57,200
 *   Instalments = 50%, 25%, 25% = 28,600 + 14,300 + 14,300
 *   Rounding: whole rupees. The last instalment takes any difference.
 *
 * All amounts are integer paise, so no floating-point error reaches money.
 */
export type FeeHead = { code: string; name: string; amount_paise: number; refundable: boolean }
export type InstalmentRule = { seq: number; percent: number; due_kind: 'at_admission' | 'on_date'; due_on: string | null }
export type Scholarship = { code: string; name: string; percent: number; applies_to_head: string }

export type FeePlan = {
  currency: 'INR'
  heads: (FeeHead & { scholarship_paise: number })[]
  total_paise: number
  scholarship_paise: number
  payable_paise: number
  /** The refundable part of the payable total: a deposit is held, not earned. */
  refundable_paise: number
  instalments: { seq: number; percent: number; due: string; amount_paise: number }[]
}

export class FeePlanError extends Error {}

const RUPEE = 100
/** Round paise to whole rupees, halves up. */
const toRupee = (paise: number) => Math.round(paise / RUPEE) * RUPEE

export function feePlan(input: {
  heads: FeeHead[]
  instalments: InstalmentRule[]
  scholarships?: Scholarship[]
  /** The date the offer is accepted: the due date of an "at admission" instalment. */
  admissionDate: string
}): FeePlan {
  const { heads, instalments, scholarships = [], admissionDate } = input
  if (!heads.length) throw new FeePlanError('A fee structure needs at least one fee head.')
  if (!instalments.length) throw new FeePlanError('A fee structure needs at least one instalment.')
  for (const h of heads) {
    if (!Number.isInteger(h.amount_paise) || h.amount_paise <= 0) throw new FeePlanError(`Fee head ${h.code} must be a positive amount in paise.`)
  }
  // Percentages are compared in hundredths so 33.33 + 33.33 + 33.34 is exactly 100.
  const percentSum = instalments.reduce((s, i) => s + Math.round(i.percent * 100), 0)
  if (percentSum !== 10000) throw new FeePlanError(`Instalments add up to ${percentSum / 100}%, not 100%.`)

  const withScholarship = heads.map((h) => {
    const pct = scholarships.filter((s) => s.applies_to_head === h.code).reduce((s, x) => s + x.percent, 0)
    if (pct > 100) throw new FeePlanError(`Scholarships on ${h.code} exceed 100%.`)
    return { ...h, scholarship_paise: toRupee((h.amount_paise * pct) / 100) }
  })
  for (const s of scholarships) {
    if (!heads.some((h) => h.code === s.applies_to_head)) throw new FeePlanError(`Scholarship ${s.code} applies to ${s.applies_to_head}, which this structure does not have.`)
  }

  const total = heads.reduce((s, h) => s + h.amount_paise, 0)
  const scholarship = withScholarship.reduce((s, h) => s + h.scholarship_paise, 0)
  const payable = total - scholarship
  const refundable = withScholarship.filter((h) => h.refundable).reduce((s, h) => s + h.amount_paise - h.scholarship_paise, 0)

  const ordered = [...instalments].sort((a, b) => a.seq - b.seq)
  let allocated = 0
  const plan = ordered.map((rule, i) => {
    const last = i === ordered.length - 1
    const amount = last ? payable - allocated : toRupee((payable * rule.percent) / 100)
    allocated += amount
    const due = rule.due_kind === 'at_admission' ? admissionDate : rule.due_on
    if (!due) throw new FeePlanError(`Instalment ${rule.seq} has no due date.`)
    return { seq: rule.seq, percent: rule.percent, due, amount_paise: amount }
  })
  for (let i = 1; i < plan.length; i++) {
    if (plan[i].due < plan[i - 1].due) throw new FeePlanError(`Instalment ${plan[i].seq} is due before instalment ${plan[i - 1].seq}.`)
  }

  return {
    currency: 'INR',
    heads: withScholarship,
    total_paise: total,
    scholarship_paise: scholarship,
    payable_paise: payable,
    refundable_paise: refundable,
    instalments: plan,
  }
}
