// Seed data from the PRD case study (all names illustrative).
// These shapes mirror the API responses planned in PRD §12, so the screens
// can switch to real endpoints later without changing their props.

export type RoleKey =
  | 'registrar'
  | 'admissions_officer'
  | 'accounts_officer'
  | 'timetable_coordinator'
  | 'head_of_department'
  | 'guardian'
  | 'system_administrator'

// Demo sign-in cards. Emails match the API seed (apps/api/src/db/seed.ts).
export const DEMO_PASSWORD = 'campus-demo-2026'

export const ROLES: {
  key: RoleKey
  person: string
  title: string
  line: string
  hue: string
  email: string
}[] = [
  { key: 'registrar', person: 'Dr. Alok Trivedi', title: 'Registrar', line: 'Approve offers, timetables and policies', hue: '#FFB020', email: 'alok@malwainstitute.example' },
  { key: 'admissions_officer', person: 'Ritu Saxena', title: 'Admissions', line: 'Enquiries, documents, recommendations', hue: '#3DDBD9', email: 'ritu@malwainstitute.example' },
  { key: 'accounts_officer', person: 'Farida Sheikh', title: 'Accounts', line: 'Statements, matching, receipts', hue: '#7EE081', email: 'farida@malwainstitute.example' },
  { key: 'timetable_coordinator', person: 'Manoj Patel', title: 'Timetable', line: 'Drafts, clashes and repairs', hue: '#B79CFF', email: 'manoj@malwainstitute.example' },
  { key: 'head_of_department', person: 'Dr. Neha Kulkarni', title: 'Head of Dept.', line: 'Fair teaching load', hue: '#FF8A5B', email: 'neha@malwainstitute.example' },
  { key: 'guardian', person: 'Sanjay Kumar Verma', title: 'Guardian', line: 'Notices and fees for Riya', hue: '#FF5D5D', email: 'sanjay@guardian.example' },
  { key: 'system_administrator', person: 'P. Nair', title: 'Administrator', line: 'Users, access and audit history', hue: '#C9CCD6', email: 'admin@malwainstitute.example' },
]

export const MODULES = [
  { id: 'M1', name: 'Admissions Desk', path: 'admissions', hue: '#3DDBD9', blurb: 'From first question to enrolled student. Checklists, seat holds that never double-sell.' },
  { id: 'M2', name: 'TimeTable AI', path: 'timetable', hue: '#B79CFF', blurb: 'Every clash shown before publishing. Repairs that change as little as possible.' },
  { id: 'M3', name: 'ParentConnect', path: 'parents', hue: '#FF5D5D', blurb: 'The right guardian, the agreed topic, the preferred language. Nothing else.' },
  { id: 'M4', name: 'Campus Finance', path: 'finance', hue: '#7EE081', blurb: 'Bank lines matched with reasons. A queue for anything that does not fit.' },
  { id: 'M5', name: 'Campus Admin', path: 'campus', hue: '#FF8A5B', blurb: 'Rooms that refuse overlaps. Requests that reach a technician.' },
  { id: 'M6', name: 'Campus Knowledge', path: 'policies', hue: '#FFD166', blurb: 'Answers from approved policies only, with section and date.' },
  { id: 'M7', name: 'Faculty Intelligence', path: 'faculty', hue: '#8EC5FF', blurb: 'Load visible before allocation. Fair, within limits, never a ranking.' },
  { id: 'M8', name: 'Placement Intelligence', path: 'placement', hue: '#F78FB3', blurb: 'Consenting students, explained skill matches, no hidden filters.' },
] as const

export const PIPELINE = [
  { stage: 'New', count: 61, hue: '#8F93A3' },
  { stage: 'Documents', count: 48, hue: '#3DDBD9' },
  { stage: 'Review', count: 27, hue: '#B79CFF' },
  { stage: 'Offered', count: 4, hue: '#FFB020' },
  { stage: 'Enrolled', count: 74, hue: '#7EE081' },
]

export const STUCK = [
  { id: 'APP-2026-0139', who: 'Deepak M.', office: 'Admissions', owner: 'Ritu Saxena', days: 5, next: 'Transfer certificate returned' },
  { id: 'PAY-90f3', who: '₹28,600 · SANJAY K VERMA', office: 'Accounts', owner: 'Farida Sheikh', days: 2, next: 'Uncertain match · score 68' },
  { id: 'TT-v4', who: 'DCA Section B', office: 'Timetable', owner: 'Manoj Patel', days: 1, next: '2 hard conflicts after enrollment' },
  { id: 'APP-2026-0201', who: 'Kavita Jain', office: 'Admissions', owner: 'Ritu Saxena', days: 4, next: 'Mark sheet name differs' },
  { id: 'WL-DB-B2', who: 'Database lab B2', office: 'Faculty', owner: 'Dr. Neha Kulkarni', days: 3, next: 'No teacher assigned' },
]

export const APPROVALS = [
  { id: 'a1', kind: 'Offer', title: 'Riya Verma · DCA Section B', detail: 'Eligible · 71.4% (min 50%) · 3 seats free', hue: '#3DDBD9' },
  { id: 'a2', kind: 'Timetable', title: 'January 2027 · version 4', detail: '0 hard conflicts · 2 of 64 meetings changed', hue: '#B79CFF' },
  { id: 'a3', kind: 'Policy', title: 'Fee policy · version 5', detail: 'Valid from 1 July 2026 · replaces v4', hue: '#FFD166' },
  { id: 'a4', kind: 'Offer', title: 'Arnav Shukla · DCA Section A', detail: 'Eligible · 64.0% · 1 seat free', hue: '#3DDBD9' },
]

export const EVENT_STREAM = [
  'student_enrolled · STU-27-0034 · DCA-B → 34',
  'payment.allocate · RCT-2026-1129 · ₹28,600',
  'document.verify · APP-2026-0187 · class_12_marksheet',
  'timetable.conflict · ROOM_CAPACITY · Lab 2 · 34 > 30',
  'seat_hold.expire · APP-2026-0164 · seat released',
  'notice.prepare · TT-CHANGE-02 · 29 to send · 5 skipped',
  'allocation_approved · Arjun Rao · B2 · 16 h',
  'first_instalment_paid · APP-2026-0187',
  'document.return · transfer_certificate · "blurred"',
  'statement.import · 214 lines · 37 new · 18 matched',
]

export const PAYMENT_CANDIDATES = [
  { name: 'Riya Verma', guardian: 'Sanjay Kumar Verma', amount: 40, reference: 0, nameScore: 18, date: 10 },
  { name: 'Rahul Verma', guardian: 'Suresh Verma', amount: 40, reference: 0, nameScore: 9, date: 10 },
  { name: 'Kavita Jain', guardian: 'Mahesh Jain', amount: 40, reference: 0, nameScore: 0, date: 10 },
]
