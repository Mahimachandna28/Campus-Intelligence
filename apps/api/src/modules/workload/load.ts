/**
 * Teaching load and allocation proposals (PRD §6.7 G). Pure: no database, so
 * the rules can be tested on the case-study numbers alone.
 *
 *   Total load = Σ teaching hours + other duties
 *   Remaining  = weekly limit − total load
 *   Proposal   : for each open group, the qualified teacher with the largest
 *                remaining hours; if equal, prefer the one who already teaches
 *                this section.
 *
 * The page shows load, not performance: nothing here ranks teachers.
 */

export type LoadTeacher = {
  id: string
  full_name: string
  status: string
  weekly_limit_h: number
  other_duties_h: number
  /** Approved, unexpired exceptions: hours allowed above the limit. */
  exception_h: number
  /** Active assignments (all departments). */
  assignments: { group_id: string; section_id: string; course_id: string; hours: number }[]
  qualified_course_ids: string[]
}

export type OpenGroup = { id: string; code: string; section_id: string; section: string; course_id: string; course_code: string; course_name: string; hours: number }

export const teaching = (t: LoadTeacher) => t.assignments.reduce((s, a) => s + a.hours, 0)
export const total = (t: LoadTeacher) => teaching(t) + t.other_duties_h
export const limit = (t: LoadTeacher) => t.weekly_limit_h + t.exception_h
export const remaining = (t: LoadTeacher) => limit(t) - total(t)

/** Why a teacher cannot take a group, in words; null when they can. */
export function blocker(t: LoadTeacher, g: Pick<OpenGroup, 'course_id' | 'hours' | 'course_name'>): { code: 'NOT_QUALIFIED' | 'LOAD_LIMIT' | 'TEACHER_INACTIVE'; message: string; total_after?: number; limit?: number } | null {
  if (t.status !== 'active') return { code: 'TEACHER_INACTIVE', message: `${t.full_name} is ${t.status.replace('_', ' ')}.` }
  if (!t.qualified_course_ids.includes(g.course_id)) return { code: 'NOT_QUALIFIED', message: `${t.full_name} is not qualified for ${g.course_name}.` }
  const after = total(t) + g.hours
  if (after > limit(t)) return { code: 'LOAD_LIMIT', message: `${t.full_name} would have ${after} hours. The limit is ${limit(t)}.`, total_after: after, limit: limit(t) }
  return null
}

export type ProposalMode = 'rule' | 'share'
export type Proposal = {
  mode: ProposalMode
  assignments: { group_id: string; teacher_id: string; teacher_name: string; hours: number; load_after: number; why: string }[]
  unassigned: { group_id: string; code: 'NOBODY_QUALIFIED' | 'NO_HOURS_LEFT'; message: string }[]
  /** Highest and lowest total load among the teachers shown, after the proposal. */
  highest: number | null
  lowest: number | null
}

const clone = (ts: LoadTeacher[]) => ts.map((t) => ({ ...t, assignments: [...t.assignments] }))

/**
 * Two ways to fill the open groups.
 *  - rule: the PRD rule, largest remaining hours first.
 *  - share: groups of the same course and section go to different teachers
 *    (so they can run in parallel), each to the teacher it fits most tightly,
 *    keeping larger free capacity for later groups.
 * Neither is saved: the head chooses, then assigns.
 */
export function propose(groups: OpenGroup[], teachers: LoadTeacher[], mode: ProposalMode, shown: string[] = teachers.map((t) => t.id)): Proposal {
  const ts = clone(teachers)
  const out: Proposal = { mode, assignments: [], unassigned: [], highest: null, lowest: null }
  const ordered = [...groups].sort((a, b) => a.course_code.localeCompare(b.course_code) || a.section.localeCompare(b.section) || a.code.localeCompare(b.code))
  for (const g of ordered) {
    const qualified = ts.filter((t) => t.status === 'active' && t.qualified_course_ids.includes(g.course_id))
    if (!qualified.length) {
      out.unassigned.push({ group_id: g.id, code: 'NOBODY_QUALIFIED', message: `Nobody is qualified for ${g.course_name}` })
      continue
    }
    const fit = qualified.filter((t) => !blocker(t, g))
    if (!fit.length) {
      out.unassigned.push({ group_id: g.id, code: 'NO_HOURS_LEFT', message: `Every qualified teacher would go above the limit with ${g.code}.` })
      continue
    }
    const sameCourse = (t: LoadTeacher) => t.assignments.some((a) => a.course_id === g.course_id && a.section_id === g.section_id)
    const sameSection = (t: LoadTeacher) => t.assignments.some((a) => a.section_id === g.section_id)
    let pick: LoadTeacher
    let why: string
    if (mode === 'rule') {
      pick = [...fit].sort((a, b) => remaining(b) - remaining(a) || Number(sameCourse(b)) - Number(sameCourse(a)) || Number(sameSection(b)) - Number(sameSection(a)) || a.full_name.localeCompare(b.full_name))[0]
      why = `Most hours left (${remaining(pick)})`
    } else {
      const fresh = fit.filter((t) => !sameCourse(t))
      const pool = fresh.length ? fresh : fit
      pick = [...pool].sort((a, b) => remaining(a) - remaining(b) || Number(sameSection(b)) - Number(sameSection(a)) || a.full_name.localeCompare(b.full_name))[0]
      why = fresh.length ? `Not yet teaching ${g.course_code} in ${g.section}; fits within ${remaining(pick)} hours left` : `Only teacher with hours left`
    }
    pick.assignments.push({ group_id: g.id, section_id: g.section_id, course_id: g.course_id, hours: g.hours })
    out.assignments.push({ group_id: g.id, teacher_id: pick.id, teacher_name: pick.full_name, hours: g.hours, load_after: total(pick), why })
  }
  const loads = ts.filter((t) => shown.includes(t.id) && t.status === 'active').map(total)
  if (loads.length) {
    out.highest = Math.max(...loads)
    out.lowest = Math.min(...loads)
  }
  return out
}
