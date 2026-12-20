export type Status = 'draft' | 'submitted' | 'in_review' | 'eligible' | 'not_eligible' | 'offered' | 'accepted' | 'enrolled' | 'rejected' | 'withdrawn' | 'expired'

export type Card = {
  id: string
  application_no: string
  full_name: string
  programme: string
  intake: string
  status: Status
  owner_id: string | null
  owner_name: string | null
  waiting_days: number
  documents: { required: number; verified: number; returned: number }
  next_action: string
  version: number
}

export type ChecklistItem = { kind: string; label: string; status: 'missing' | 'uploaded' | 'verified' | 'returned' | 'replaced'; return_reason: string | null; document_id: string | null }

export type Doc = {
  id: string
  kind: string
  label: string
  status: 'uploaded' | 'verified' | 'returned'
  mime: string
  size_bytes: number
  original_name: string | null
  suggested: Record<string, unknown> | null
  fields: Record<string, unknown> | null
  return_reason: string | null
  verified_at: string | null
  version: number
  uploaded_at: string
  url: string
}

export type RuleResult = { kind: string; required: number; actual: number | null; passed: boolean | null; source: string; explanation: string }

export type Application = {
  id: string
  application_no: string
  full_name: string
  date_of_birth: string
  mobile: string
  address: { line1: string; city: string; state: string; pin_code: string }
  guardian: { full_name: string; relation: string; mobile: string } | null
  class_12_percent: number | null
  identity_last4: string | null
  programme: string
  programme_id: string
  intake: string
  intake_id: string
  status: Status
  owner_id: string | null
  waiting_days: number
  eligibility: { outcome: 'eligible' | 'rule_failed' | 'incomplete'; checked_at: string; results: RuleResult[]; rules_found: number } | null
  recommended_by: string | null
  recommended_at: string | null
  decision_reason: string | null
  checklist: ChecklistItem[]
  documents: Doc[]
  seat_hold: { expires_at: string; status: string; section: string } | null
  fee_plan: {
    total_paise: number
    scholarship_paise: number
    payable_paise: number
    scholarship_code: string | null
    instalments: { seq: number; due: string; amount_paise: number; paid_paise: number }[]
  } | null
  student_no: string | null
  next_action: string
  version: number
  name_differs?: boolean
}

export type Seats = { id: string; code: string; capacity: number; enrolled: number; held: number; free: number }

/** The five board columns (PRD §6.1 J) and the statuses each holds. */
export const COLUMNS: { id: string; title: string; hue: string; statuses: Status[] }[] = [
  { id: 'new', title: 'New', hue: '#8EC5FF', statuses: ['draft', 'submitted'] },
  { id: 'documents', title: 'Documents', hue: '#FFB020', statuses: ['in_review'] },
  { id: 'review', title: 'Review', hue: '#B79CFF', statuses: ['eligible', 'not_eligible'] },
  { id: 'offered', title: 'Offered', hue: '#3DDBD9', statuses: ['offered', 'accepted'] },
  { id: 'enrolled', title: 'Enrolled', hue: '#7EE081', statuses: ['enrolled'] },
]

export const STATUS_LABEL: Record<Status, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  in_review: 'In review',
  eligible: 'Eligible',
  not_eligible: 'Not eligible',
  offered: 'Offered',
  accepted: 'Accepted',
  enrolled: 'Enrolled',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
  expired: 'Expired',
}

export const PATH: Status[] = ['draft', 'submitted', 'in_review', 'eligible', 'offered', 'accepted', 'enrolled']

export const INR = (paise: number) => `₹${Math.round(paise / 100).toLocaleString('en-IN')}`
export const shortDate = (d: string) => new Date(d.length === 10 ? `${d}T00:00:00+05:30` : d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })
