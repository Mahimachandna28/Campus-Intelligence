export type User = {
  id: string
  email: string
  full_name: string
  roles: string[]
  department: string | null
  status: 'invited' | 'active' | 'disabled'
  valid_until: string | null
  version: number
}

export type AuditEvent = {
  id: string
  occurred_at: string
  action: string
  object_type: string
  object_id: string | null
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  request_id: string
  actor_id: string
  actor_name: string
}

export type Page<T> = { items: T[]; next_cursor: string | null }

export const ROLE_OPTIONS = [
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
]

export const roleLabel = (r: string) => r.replace(/_/g, ' ')

export const STATUS_HUE: Record<User['status'], string> = { active: '#7EE081', invited: '#FFB020', disabled: '#8F93A3' }
