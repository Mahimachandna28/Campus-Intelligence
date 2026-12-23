import { describe, expect, it } from 'vitest'
import { FeePlanError, feePlan, type FeeHead, type InstalmentRule } from '../src/modules/fees/plan.js'

const rs = (n: number) => n * 100

// PRD §3.2: the DCA fee structure.
const HEADS: FeeHead[] = [
  { code: 'tuition', name: 'Tuition', amount_paise: rs(48000), refundable: false },
  { code: 'laboratory', name: 'Laboratory', amount_paise: rs(9000), refundable: false },
  { code: 'examination', name: 'Examination', amount_paise: rs(3000), refundable: false },
  { code: 'library_deposit', name: 'Library deposit', amount_paise: rs(2000), refundable: true },
]
const SCHEDULE: InstalmentRule[] = [
  { seq: 1, percent: 50, due_kind: 'at_admission', due_on: null },
  { seq: 2, percent: 25, due_kind: 'on_date', due_on: '2027-04-01' },
  { seq: 3, percent: 25, due_kind: 'on_date', due_on: '2027-07-01' },
]
const MERIT = { code: 'MERIT-10', name: 'Merit scholarship', percent: 10, applies_to_head: 'tuition' }

describe('fee plan (PRD §6.4 G, test T-02)', () => {
  it('T-02: Riya: 62,000 − 4,800 = 57,200 in 28,600, 14,300 and 14,300', () => {
    const p = feePlan({ heads: HEADS, instalments: SCHEDULE, scholarships: [MERIT], admissionDate: '2026-12-12' })
    expect(p.total_paise).toBe(rs(62000))
    expect(p.scholarship_paise).toBe(rs(4800))
    expect(p.payable_paise).toBe(rs(57200))
    expect(p.refundable_paise).toBe(rs(2000))
    expect(p.instalments).toEqual([
      { seq: 1, percent: 50, due: '2026-12-12', amount_paise: rs(28600) },
      { seq: 2, percent: 25, due: '2027-04-01', amount_paise: rs(14300) },
      { seq: 3, percent: 25, due: '2027-07-01', amount_paise: rs(14300) },
    ])
  })

  it('rounds to whole rupees and the last instalment takes the difference', () => {
    const p = feePlan({
      heads: [{ code: 'tuition', name: 'Tuition', amount_paise: rs(10001), refundable: false }],
      instalments: [
        { seq: 1, percent: 33.33, due_kind: 'at_admission', due_on: null },
        { seq: 2, percent: 33.33, due_kind: 'on_date', due_on: '2027-04-01' },
        { seq: 3, percent: 33.34, due_kind: 'on_date', due_on: '2027-07-01' },
      ],
      admissionDate: '2027-01-04',
    })
    const amounts = p.instalments.map((i) => i.amount_paise)
    expect(amounts.every((a) => a % 100 === 0)).toBe(true)
    expect(amounts.reduce((a, b) => a + b, 0)).toBe(rs(10001))
    expect(amounts).toEqual([rs(3333), rs(3333), rs(3335)])
  })

  it('the sum of instalments always equals the payable total', () => {
    for (let amount = 1; amount < 5000; amount += 37) {
      const p = feePlan({
        heads: [{ code: 'tuition', name: 'Tuition', amount_paise: rs(amount), refundable: false }],
        instalments: SCHEDULE,
        scholarships: [{ ...MERIT, percent: 7.5 }],
        admissionDate: '2026-12-12',
      })
      expect(p.instalments.reduce((s, i) => s + i.amount_paise, 0)).toBe(p.payable_paise)
    }
  })

  it('refuses a schedule that is not 100%, a scholarship on a missing head, and dates out of order', () => {
    const bad = (over: Partial<Parameters<typeof feePlan>[0]>) => () =>
      feePlan({ heads: HEADS, instalments: SCHEDULE, admissionDate: '2026-12-12', ...over })
    expect(bad({ instalments: SCHEDULE.slice(0, 2) })).toThrow(FeePlanError)
    expect(bad({ scholarships: [{ ...MERIT, applies_to_head: 'hostel' }] })).toThrow('hostel')
    expect(bad({ admissionDate: '2027-05-01' })).toThrow('due before')
    expect(bad({ heads: [] })).toThrow('at least one fee head')
  })
})
