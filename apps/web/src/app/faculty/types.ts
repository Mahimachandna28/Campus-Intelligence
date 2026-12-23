export type Assignment = { id: string; group_id: string; code: string; section: string; course_code: string; course_name: string; hours: number; version: number }

export type Teacher = {
  id: string
  full_name: string
  department: string
  status: string
  shared: boolean
  weekly_limit_h: number
  other_duties_h: number | null
  other_department_h: number
  teaching_h: number
  total_h: number
  limit_h: number
  remaining_h: number
  over_limit: boolean
  exceptions: { id: string; extra_hours: number; ends_on: string; reason: string }[]
  ended_exceptions: { id: string; extra_hours: number; ends_on: string }[]
  qualified_course_ids: string[]
  assignments: Assignment[]
}

export type Group = {
  id: string
  code: string
  students: number
  section_id: string
  section: string
  course_id: string
  course_code: string
  course_name: string
  hours: number
  room_type: string
  assignment: { id: string; teacher_id: string; teacher_name: string; hours: number; version: number; with_exception: boolean } | null
  qualified: string[]
}

export type Board = {
  department: string
  departments: string[]
  intake: { id: string; code: string; programme: string; programme_name: string } | null
  intakes: { id: string; code: string; programme: string; programme_name: string }[]
  can_assign: boolean
  teachers: Teacher[]
  groups: Group[]
  stats: { groups: number; open: number; open_hours: number; highest: number | null; lowest: number | null; above_limit: number }
}

export type ProposalRow = { group_id: string; group_code: string; section: string; course_code: string; course_name: string; teacher_id: string; teacher_name: string; hours: number; load_after: number; why: string }
export type Proposal = {
  mode: 'rule' | 'share'
  label: string
  assignments: ProposalRow[]
  unassigned: { group_id: string; group_code: string; course_name: string; code: string; message: string; options: string[] }[]
  highest: number | null
  lowest: number | null
}

export type LoadException = { id: string; teacher_id: string; teacher_name: string; department: string; extra_hours: number; ends_on: string; reason: string; status: 'pending' | 'approved' | 'rejected'; decision_note: string | null; version: number; created_at: string; requested_by: string; requested_by_id: string; decided_by: string | null; weekly_limit_h: number }

/** Bar scale: hours shown across the full width of a load bar. */
export const SCALE_H = 24
