import { describe, expect, it } from 'vitest'
import { decide, earliestFirst, nameSimilarity, payerName, rank, type Candidate } from '../src/modules/finance/match.js'

const rs = (n: number) => n * 100
const plan = (id: string, due = '2026-12-12'): Candidate['instalments'] => [
  { id: `${id}-1`, seq: 1, due, outstanding_paise: rs(28600) },
  { id: `${id}-2`, seq: 2, due: '2027-04-01', outstanding_paise: rs(14300) },
  { id: `${id}-3`, seq: 3, due: '2027-07-01', outstanding_paise: rs(14300) },
]
// PRD §3.3: three applicants expected to pay exactly ₹28,600 this week.
const riya: Candidate = { application_id: 'riya', application_no: 'APP-2026-0187', student_no: null, name: 'Riya Verma', guardian_name: 'Sanjay Kumar Verma', instalments: plan('r') }
const rahul: Candidate = { application_id: 'rahul', application_no: 'APP-2026-0171', student_no: null, name: 'Rahul Verma', guardian_name: 'Suresh Verma', instalments: plan('h') }
const kavita: Candidate = { application_id: 'kavita', application_no: 'APP-2026-0190', student_no: null, name: 'Kavita Jain', guardian_name: 'Mahesh Jain', instalments: plan('k') }
const line = { amount_paise: rs(28600), value_date: '2026-12-10', narration: 'UPI-SANJAY K VERMA-COLLEGE FEE' }

describe('payment matching (PRD §6.4)', () => {
  it('reads the payer name out of the narration', () => {
    expect(payerName('UPI-SANJAY K VERMA-COLLEGE FEE')).toBe('SANJAY K VERMA')
    expect(payerName('NEFT/APP-2026-0187/MR SANJAY VERMA')).toBe('SANJAY VERMA')
  })

  it('compares names the way §6.4 G expects', () => {
    expect(nameSimilarity('SANJAY K VERMA', 'Sanjay Kumar Verma')).toBeCloseTo(0.9)
    expect(nameSimilarity('SANJAY K VERMA', 'Suresh Verma')).toBeCloseTo(0.45)
    expect(nameSimilarity('SANJAY K VERMA', 'Kavita Jain')).toBe(0)
    expect(nameSimilarity('', 'Riya Verma')).toBe(0)
  })

  it('T-05, AC2: Riya first with 68, then Rahul 59 and Kavita 50, and nothing matched automatically', () => {
    const r = rank(line, [kavita, rahul, riya])
    expect(r.map((c) => [c.name, c.score, c.reasons])).toEqual([
      ['Riya Verma', 68, { amount: 40, reference: 0, name: 18, date: 10 }],
      ['Rahul Verma', 59, { amount: 40, reference: 0, name: 9, date: 10 }],
      ['Kavita Jain', 50, { amount: 40, reference: 0, name: 0, date: 10 }],
    ])
    expect(r[0].instalment_id).toBe('r-1')
    expect(r[0].explain.name).toContain('guardian Sanjay Kumar Verma')
    expect(decide(r).automatic).toBeNull()
  })

  it('AC3: the application number in the text gives 90 or more and an automatic match, "reference found"', () => {
    const r = rank({ ...line, narration: 'UPI-SANJAY K VERMA-APP-2026-0187 FEE' }, [kavita, rahul, riya])
    expect(r[0].application_no).toBe('APP-2026-0187')
    expect(r[0].score).toBeGreaterThanOrEqual(90)
    expect(decide(r)).toMatchObject({ automatic: { application_no: 'APP-2026-0187' }, why: 'reference found' })
  })

  it('finds a reference written without hyphens', () => {
    const r = rank({ ...line, narration: 'IMPS APP20260187 VERMA' }, [riya])
    expect(r[0].reasons.reference).toBe(30)
  })

  it('does not match automatically when a second candidate is close', () => {
    const twin = { ...riya, application_id: 'twin', application_no: 'APP-2026-0188' }
    const r = rank({ ...line, narration: 'UPI-SANJAY KUMAR VERMA APP-2026-0187 APP-2026-0188' }, [riya, twin])
    expect(decide(r).automatic).toBeNull()
  })

  it('gives 15 for the total due and 0 for the date when far from it', () => {
    const r = rank({ amount_paise: rs(57200), value_date: '2026-11-01', narration: 'NEFT RAHUL' }, [rahul])
    expect(r[0].reasons.amount).toBe(15)
    expect(r[0].reasons.date).toBe(0)
  })

  it('skips anyone with nothing left to pay', () => {
    expect(rank(line, [{ ...riya, instalments: riya.instalments.map((i) => ({ ...i, outstanding_paise: 0 })) }])).toEqual([])
  })

  it('splits earliest due first and keeps the rest as credit', () => {
    expect(earliestFirst(rs(30000), plan('x'))).toEqual({ parts: [{ instalment_id: 'x-1', amount_paise: rs(28600) }, { instalment_id: 'x-2', amount_paise: rs(1400) }], credit_paise: 0 })
    expect(earliestFirst(rs(60000), plan('x')).credit_paise).toBe(rs(2800))
  })
})
