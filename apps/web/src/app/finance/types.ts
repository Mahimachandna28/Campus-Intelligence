export type Reasons = { amount: number; reference: number; name: number; date: number }

export type Payment = {
  id: string
  bank_reference: string
  value_date: string
  amount_paise: number
  narration: string | null
  payer_name: string | null
  status: 'queued' | 'receipted' | 'not_fee' | 'returned'
  best_score: number | null
  best_name: string | null
  best_application_no: string | null
  age_days: number
  not_fee_reason: string | null
  notes: { text: string; by: string; at: string }[]
  receipts: string[] | null
  version: number
}

export type OpenInstalment = { id: string; seq: number; due: string; outstanding_paise: number }

export type Candidate = {
  application_id: string
  application_no: string
  student_no: string | null
  name: string
  guardian_name: string | null
  status: string
  section: string | null
  score: number
  reasons: Reasons
  explain: Record<keyof Reasons, string>
  name_similarity: number
  instalment_id: string | null
  instalments: OpenInstalment[]
  contact: { mobile: string; guardian_mobile: string | null } | null
}

export type Candidates = { payment: Pick<Payment, 'id' | 'amount_paise' | 'value_date' | 'narration' | 'payer_name' | 'bank_reference'>; formula: string; automatic_from: number; clear_lead: number; candidates: Candidate[] }

export type Allocated = { status: string; receipts: { receipt_no: string; application_no: string; full_name: string; amount_paise: number }[]; credit_paise: number; events: string[] }

export type FinanceRequest = {
  id: string
  kind: 'refund' | 'waiver' | 'reversal'
  status: 'pending' | 'approved' | 'rejected'
  amount_paise: number | null
  reason: string
  route: string | null
  reversal_kind: 'wrong_match' | 'returned' | null
  decision_note: string | null
  decided_at: string | null
  version: number
  created_at: string
  application_no: string | null
  full_name: string | null
  requested_by: string
  requested_by_id: string
  decided_by: string | null
  payment_paise: number | null
  bank_reference: string | null
  value_date: string | null
  narration: string | null
  instalment_seq: number | null
  instalment_paise: number | null
  instalment_paid_paise: number | null
}

/** The four signals of match-1.2 and their weights (PRD §6.4 E). */
export const SIGNALS: { key: keyof Reasons; label: string; max: number; hue: string }[] = [
  { key: 'amount', label: 'Amount', max: 40, hue: '#7EE081' },
  { key: 'reference', label: 'Reference', max: 30, hue: '#3DDBD9' },
  { key: 'name', label: 'Name', max: 20, hue: '#FFB020' },
  { key: 'date', label: 'Date', max: 10, hue: '#B79CFF' },
]

export const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
