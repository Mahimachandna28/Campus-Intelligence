// Who can do what (PRD §4). The API checks these on every call; hiding a
// button in the web app is only a convenience.

export const ROLES = [
  'admissions_officer',
  'registrar',
  'accounts_officer',
  'finance_head',
  'timetable_coordinator',
  'head_of_department',
  'teacher',
  'campus_administrator',
  'placement_officer',
  'student',
  'guardian',
  'system_administrator',
] as const
export type Role = (typeof ROLES)[number]

const P = {
  'overview.read': ['registrar', 'admissions_officer', 'accounts_officer', 'finance_head', 'timetable_coordinator', 'head_of_department'],
  'application.read': ['admissions_officer', 'registrar'],
  'application.write': ['admissions_officer'],
  'document.read': ['admissions_officer', 'registrar'],
  'document.verify': ['admissions_officer'],
  'offer.approve': ['registrar'],
  'fee_plan.read': ['accounts_officer', 'finance_head', 'registrar'],
  'payment.import': ['accounts_officer'],
  'payment.match': ['accounts_officer'],
  // Finance (PRD §6.4): the finance head can see the queue; only accounts officers match.
  'payment.read': ['accounts_officer', 'finance_head'],
  // Refunds, waivers and reversals: accounts ask, the finance head decides.
  'finance.propose': ['accounts_officer'],
  'finance.approve': ['finance_head'],
  'report.collection': ['finance_head', 'registrar', 'accounts_officer'],
  'timetable.read': ['timetable_coordinator', 'registrar', 'head_of_department', 'teacher', 'student'],
  'timetable.draft': ['timetable_coordinator'],
  'timetable.approve': ['registrar'],
  'workload.assign': ['head_of_department'],
  // The board: heads see their department; the registrar and coordinator see all (PRD §6.7 C).
  'workload.read': ['head_of_department', 'registrar', 'timetable_coordinator'],
  'workload.exception.approve': ['registrar'],
  // A teacher's own page, to check their data and report an error.
  'workload.self': ['teacher'],
  'booking.request': ['registrar', 'admissions_officer', 'accounts_officer', 'timetable_coordinator', 'head_of_department', 'teacher', 'campus_administrator', 'placement_officer', 'student'],
  'booking.approve': ['campus_administrator'],
  // Campus Admin (PRD §6.5): staff and students report problems; the administrator assigns and records the work.
  'service.request': ['registrar', 'admissions_officer', 'accounts_officer', 'finance_head', 'timetable_coordinator', 'head_of_department', 'teacher', 'campus_administrator', 'placement_officer', 'student'],
  'service.manage': ['campus_administrator'],
  'placement.manage': ['placement_officer'],
  // A student's own placement profile, consent and matches (§6.8 F5).
  'placement.self': ['student'],
  // New employers are approved before their openings are published (§6.8 F2).
  'employer.approve': ['registrar'],
  'policy.ask': ['registrar', 'admissions_officer', 'accounts_officer', 'finance_head', 'timetable_coordinator', 'head_of_department', 'teacher', 'campus_administrator', 'placement_officer', 'student', 'guardian'],
  'policy.approve': ['registrar'],
  'guardian_contact.read': ['admissions_officer', 'accounts_officer', 'registrar'],
  'guardian.portal': ['guardian'],
  // ParentConnect (PRD §6.3): offices send notices; the registrar approves large or urgent ones.
  'notice.send': ['admissions_officer', 'accounts_officer', 'registrar', 'timetable_coordinator'],
  'notice.approve': ['registrar'],
  'guardian.manage': ['admissions_officer', 'registrar'],
  // Master data (PRD §5.1): programmes, sections, rooms, teachers, courses, slots.
  'masters.read': ['registrar', 'admissions_officer', 'accounts_officer', 'finance_head', 'timetable_coordinator', 'head_of_department', 'campus_administrator', 'system_administrator'],
  'masters.manage': ['system_administrator', 'registrar'],
  // The head of department approves who may teach which course (PRD §6.7 E).
  'qualification.approve': ['head_of_department'],
  // Fee structures: accounts prepare, the finance head approves (two people).
  'fee_structure.manage': ['accounts_officer'],
  'fee_structure.approve': ['finance_head'],
  // Eligibility and scholarship rules are approved settings with a source and date.
  'rules.approve': ['registrar'],
  'user.manage': ['system_administrator'],
  'audit.read': ['system_administrator', 'registrar'],
  'export.run': ['registrar', 'finance_head', 'head_of_department'],
} as const satisfies Record<string, readonly Role[]>

export type Permission = keyof typeof P

/** Route access: a permission, any signed-in user, or no sign-in at all. */
export type Access = Permission | 'authenticated' | 'public'

export function can(roles: readonly string[], permission: Permission): boolean {
  return (P[permission] as readonly string[]).some((r) => roles.includes(r))
}

export function permissionsFor(roles: readonly string[]): Permission[] {
  return (Object.keys(P) as Permission[]).filter((p) => can(roles, p))
}
