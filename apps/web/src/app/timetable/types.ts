export type Slot = { day: number; period: number; starts: string; ends: string }
export type Conflict = { id: string; code: string; message: string; meeting_ids: string[]; day?: number; period?: number; students?: number; capacity?: number }
export type Meeting = { id: string; group_id: string; teacher_id: string | null; room_id: string | null; day: number; first: number; length: number; locked: boolean; changed?: boolean; conflicts?: string[] }
export type Group = { id: string; section_id: string; section: string; course: string; course_name: string; code: string; students: number; whole: boolean; active: boolean; hours: number; room_type: string; teacher_id: string | null }
export type VersionSummary = { id: string; number: number; status: string; label: string | null; hard_conflicts: number | null; penalty: number | null }
export type View = {
  id: string
  number: number
  status: 'draft' | 'submitted' | 'published' | 'superseded' | 'rejected'
  label: string | null
  version: number
  published: { id: string; number: number } | null
  intake: { id: string; code: string; programme: string }
  versions: VersionSummary[]
  slots: Slot[]
  rooms: { id: string; code: string; name: string; type: string; capacity: number; active: boolean }[]
  teachers: { id: string; name: string; limit_h: number; other_h: number; hours: number }[]
  sections: { id: string; code: string }[]
  groups: Group[]
  meetings: Meeting[]
  conflicts: Conflict[]
  unplaced: { group_id: string; label: string; missing_h: number }[]
  penalty: { total: number; changes: number; long_runs: number; gaps: number; preferences: number }
  changed_meetings: number
}
export type Lens = { kind: 'section' | 'teacher' | 'room'; id: string }
export type Change = { kind: 'moved' | 'split' | 'added' | 'removed'; meeting_id: string; label: string; before?: { when: string; room?: string; teacher?: string }; after?: { when: string; room?: string; teacher?: string }; group?: { code: string; students: number; new?: boolean } }
export type RepairProposal = { ok: boolean; message: string; changes: Change[]; new_groups: { code: string; students: number }[]; hard_before: number; hard_after: number; changed_meetings: number; total_meetings: number; version: number }

export const DAY = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const HUES = ['#3DDBD9', '#B79CFF', '#FFB020', '#7EE081', '#8EC5FF', '#F78FB3', '#FF8A5B', '#FFD166']
const cache = new Map<string, string>()
/** One colour per course, stable across views. */
export function hueOf(course: string) {
  if (!cache.has(course)) cache.set(course, HUES[[...course].reduce((s, c) => s + c.charCodeAt(0), 0) % HUES.length])
  return cache.get(course)!
}
