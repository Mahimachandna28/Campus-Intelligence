/**
 * TimeTable engine (PRD §6.2). Pure functions over a snapshot, so the checker,
 * the generator and the repair can be tested without a database, and a
 * constraint solver can replace the generator later behind the same shape.
 *
 * A meeting is one block of a teaching group: `length` consecutive periods on
 * one day. Periods are numbered per day from 1; two periods are consecutive
 * when one ends as the next starts (lunch breaks a block).
 */

export type Slot = { day: number; period: number; starts: string; ends: string }
export type Room = { id: string; code: string; name: string; type: string; capacity: number; equipment: string[]; active: boolean }
export type Teacher = {
  id: string
  name: string
  active: boolean
  limit_h: number
  other_h: number
  qualified: string[]
  /** Unavailable times: day and clock range. */
  unavailable: { day: number; from: string; to: string }[]
}
export type Group = {
  id: string
  section_id: string
  section: string
  course_id: string
  course: string
  course_name: string
  code: string
  students: number
  whole: boolean
  active: boolean
  hours: number
  block: number
  room_type: string
  equipment: string[]
  /** Main teacher from Faculty workload, if assigned. */
  teacher_id: string | null
}
export type Meeting = {
  id: string
  group_id: string
  teacher_id: string | null
  room_id: string | null
  day: number
  first: number
  length: number
  locked?: boolean
}
export type Snapshot = { slots: Slot[]; rooms: Room[]; teachers: Teacher[]; groups: Group[] }

export type Conflict = {
  id: string
  code:
    | 'TEACHER_CLASH'
    | 'ROOM_CLASH'
    | 'GROUP_CLASH'
    | 'ROOM_CAPACITY'
    | 'ROOM_TYPE'
    | 'ROOM_INACTIVE'
    | 'NOT_QUALIFIED'
    | 'TEACHER_UNAVAILABLE'
    | 'TEACHER_INACTIVE'
    | 'LOAD_LIMIT'
    | 'NO_TEACHER'
    | 'NO_ROOM'
    | 'BAD_SLOT'
    | 'GROUP_RETIRED'
  message: string
  meeting_ids: string[]
  day?: number
  period?: number
  students?: number
  capacity?: number
}
export type Unplaced = { group_id: string; label: string; missing_h: number; reason?: string }

export const DAY = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

/** Fast lookups shared by the checker, the generator and the repair. */
export class Index {
  readonly rooms: Map<string, Room>
  readonly teachers: Map<string, Teacher>
  readonly groups: Map<string, Group>
  readonly slots: Map<string, Slot>
  readonly days: number[]
  readonly periods: Map<number, number[]>
  constructor(readonly s: Snapshot) {
    this.rooms = new Map(s.rooms.map((r) => [r.id, r]))
    this.teachers = new Map(s.teachers.map((t) => [t.id, t]))
    this.groups = new Map(s.groups.map((g) => [g.id, g]))
    this.slots = new Map(s.slots.map((x) => [`${x.day}.${x.period}`, x]))
    this.days = [...new Set(s.slots.map((x) => x.day))].sort((a, b) => a - b)
    this.periods = new Map(this.days.map((d) => [d, s.slots.filter((x) => x.day === d).map((x) => x.period).sort((a, b) => a - b)]))
  }
  slot(day: number, period: number) {
    return this.slots.get(`${day}.${period}`)
  }
  /** Starting periods where a block of `length` fits without crossing a break. */
  starts(day: number, length: number): number[] {
    return (this.periods.get(day) ?? []).filter((p) => this.fits(day, p, length))
  }
  fits(day: number, first: number, length: number) {
    for (let i = 0; i < length; i++) {
      const a = this.slot(day, first + i)
      if (!a) return false
      if (i > 0 && this.slot(day, first + i - 1)!.ends !== a.starts) return false
    }
    return true
  }
  time(day: number, first: number) {
    return `${DAY[day]} ${this.slot(day, first)?.starts ?? `period ${first}`}`
  }
  label(g: Group) {
    return `${g.course} ${g.code}`
  }
  /** Do two groups share students? A whole section shares with its own lab groups. */
  share(a: Group, b: Group) {
    if (a.id === b.id) return true
    if (a.section_id !== b.section_id) return false
    return a.whole || b.whole
  }
  roomFits(g: Group, r: Room) {
    return r.active && r.type === g.room_type && g.equipment.every((e) => r.equipment.includes(e)) && r.capacity >= g.students
  }
  available(t: Teacher, day: number, first: number, length: number) {
    const from = this.slot(day, first)?.starts ?? '00:00'
    const to = this.slot(day, first + length - 1)?.ends ?? '23:59'
    return !t.unavailable.some((u) => u.day === day && u.from < to && from < u.to)
  }
}

const overlap = (a: Meeting, b: Meeting) => a.day === b.day && a.first < b.first + b.length && b.first < a.first + a.length

/** Hours each teacher has in these meetings. */
export function teacherHours(ms: Meeting[]) {
  const h = new Map<string, number>()
  for (const m of ms) if (m.teacher_id) h.set(m.teacher_id, (h.get(m.teacher_id) ?? 0) + m.length)
  return h
}

/**
 * The separate checker for the hard rules (§6.2 G). Every draft, generated or
 * edited by hand, goes through it; the generator's own bookkeeping is never trusted.
 */
export function check(ix: Index, ms: Meeting[]): Conflict[] {
  const out: Conflict[] = []
  const add = (c: Omit<Conflict, 'id'>) => out.push({ ...c, id: `${c.code}:${[...c.meeting_ids].sort().join('+')}` })
  for (const m of ms) {
    const g = ix.groups.get(m.group_id)
    if (!g) continue
    const at = ix.time(m.day, m.first)
    if (!ix.fits(m.day, m.first, m.length)) add({ code: 'BAD_SLOT', message: `${ix.label(g)} on ${at} does not fit in consecutive periods`, meeting_ids: [m.id], day: m.day, period: m.first })
    const r = m.room_id ? ix.rooms.get(m.room_id) : undefined
    if (!r) add({ code: 'NO_ROOM', message: `${ix.label(g)} on ${at} has no room`, meeting_ids: [m.id], day: m.day, period: m.first })
    else {
      if (r.capacity < g.students)
        add({ code: 'ROOM_CAPACITY', message: `${g.students} students in ${r.name}, which has ${r.capacity} seats`, meeting_ids: [m.id], day: m.day, period: m.first, students: g.students, capacity: r.capacity })
      if (r.type !== g.room_type || !g.equipment.every((e) => r.equipment.includes(e)))
        add({ code: 'ROOM_TYPE', message: `${ix.label(g)} needs a ${g.room_type}${g.equipment.length ? ` with ${g.equipment.join(', ')}` : ''}; ${r.name} is not one`, meeting_ids: [m.id], day: m.day, period: m.first })
      if (!r.active) add({ code: 'ROOM_INACTIVE', message: `${r.name} is out of service`, meeting_ids: [m.id], day: m.day, period: m.first })
    }
    const t = m.teacher_id ? ix.teachers.get(m.teacher_id) : undefined
    if (!t) add({ code: 'NO_TEACHER', message: `${ix.label(g)} on ${at} has no teacher`, meeting_ids: [m.id], day: m.day, period: m.first })
    else {
      if (!t.qualified.includes(g.course_id)) add({ code: 'NOT_QUALIFIED', message: `${t.name} is not qualified for ${g.course_name}`, meeting_ids: [m.id], day: m.day, period: m.first })
      if (!t.active) add({ code: 'TEACHER_INACTIVE', message: `${t.name} is not active`, meeting_ids: [m.id], day: m.day, period: m.first })
      if (!ix.available(t, m.day, m.first, m.length)) add({ code: 'TEACHER_UNAVAILABLE', message: `${t.name} is not available on ${at}`, meeting_ids: [m.id], day: m.day, period: m.first })
    }
  }
  // Pairs: one teacher, one room and one group of students in one place at a time.
  for (let i = 0; i < ms.length; i++) {
    for (let j = i + 1; j < ms.length; j++) {
      const a = ms[i]
      const b = ms[j]
      if (!overlap(a, b)) continue
      const ga = ix.groups.get(a.group_id)
      const gb = ix.groups.get(b.group_id)
      if (!ga || !gb) continue
      const at = ix.time(a.day, Math.max(a.first, b.first))
      const where = { meeting_ids: [a.id, b.id], day: a.day, period: Math.max(a.first, b.first) }
      if (a.teacher_id && a.teacher_id === b.teacher_id) {
        const t = ix.teachers.get(a.teacher_id)
        add({ code: 'TEACHER_CLASH', message: `${t?.name ?? 'A teacher'} has ${ga.section} and ${gb.section} on ${at}`, ...where })
      }
      if (a.room_id && a.room_id === b.room_id) add({ code: 'ROOM_CLASH', message: `${ix.rooms.get(a.room_id)?.name} is used twice on ${at}`, ...where })
      if (ix.share(ga, gb)) add({ code: 'GROUP_CLASH', message: `${ga.section} has ${ix.label(ga)} and ${ix.label(gb)} on ${at}`, ...where })
    }
  }
  // Hour limits over the whole week.
  for (const [tid, h] of teacherHours(ms)) {
    const t = ix.teachers.get(tid)
    if (t && h + t.other_h > t.limit_h)
      add({ code: 'LOAD_LIMIT', message: `${t.name} would have ${h + t.other_h} hours. The limit is ${t.limit_h}.`, meeting_ids: ms.filter((m) => m.teacher_id === tid).map((m) => m.id) })
  }
  return out
}

/** Groups whose weekly hours are not all placed. */
export function unplaced(ix: Index, ms: Meeting[]): Unplaced[] {
  const placed = new Map<string, number>()
  for (const m of ms) placed.set(m.group_id, (placed.get(m.group_id) ?? 0) + m.length)
  return ix.s.groups
    .filter((g) => g.active && (placed.get(g.id) ?? 0) < g.hours)
    .map((g) => ({ group_id: g.id, label: ix.label(g), missing_h: g.hours - (placed.get(g.id) ?? 0) }))
}

const key = (m: Pick<Meeting, 'group_id' | 'day' | 'first' | 'room_id'>) => `${m.group_id}|${m.day}|${m.first}|${m.room_id}`

/** Meetings of `ms` that are not exactly in the published version (same group, time and room). */
export function changed(ms: Meeting[], published: Meeting[] | null) {
  if (!published) return []
  const pool = new Map<string, number>()
  for (const p of published) pool.set(key(p), (pool.get(key(p)) ?? 0) + 1)
  const out: Meeting[] = []
  for (const m of ms) {
    const n = pool.get(key(m)) ?? 0
    if (n > 0) pool.set(key(m), n - 1)
    else out.push(m)
  }
  return out
}

/**
 * Soft rules (§6.2 G): 5 × changed meetings + 3 × teacher runs longer than
 * 3 hours + 2 × free gaps in a student's day + 1 × preferences not met. The
 * one preference stored today: a course meets at most once a day.
 */
export function penalty(ix: Index, ms: Meeting[], published: Meeting[] | null) {
  const changes = changed(ms, published).length
  let longRuns = 0
  let gaps = 0
  let prefs = 0
  for (const d of ix.days) {
    const day = ms.filter((m) => m.day === d)
    for (const t of new Set(day.map((m) => m.teacher_id).filter(Boolean))) {
      const ps = new Set(day.filter((m) => m.teacher_id === t).flatMap((m) => Array.from({ length: m.length }, (_, i) => m.first + i)))
      let run = 0
      for (const p of ix.periods.get(d) ?? []) {
        const prev = ix.slot(d, p - 1)
        const joined = prev && prev.ends === ix.slot(d, p)!.starts
        run = ps.has(p) ? (joined ? run + 1 : 1) : 0
        if (run === 4) longRuns++
      }
    }
    for (const sec of new Set(day.map((m) => ix.groups.get(m.group_id)?.section_id))) {
      const ps = day.filter((m) => ix.groups.get(m.group_id)?.section_id === sec).flatMap((m) => Array.from({ length: m.length }, (_, i) => m.first + i))
      if (!ps.length) continue
      const lo = Math.min(...ps)
      const hi = Math.max(...ps)
      gaps += (ix.periods.get(d) ?? []).filter((p) => p > lo && p < hi && !ps.includes(p)).length
    }
    const seen = new Map<string, number>()
    for (const m of day) seen.set(m.group_id, (seen.get(m.group_id) ?? 0) + 1)
    for (const n of seen.values()) prefs += n - 1
  }
  return { total: 5 * changes + 3 * longRuns + 2 * gaps + prefs, changes, long_runs: longRuns, gaps, preferences: prefs }
}

/** Causes that no algorithm can get past (§6.2 I), found before generating. */
export type Cause = { code: string; message: string; needed?: number; available?: number; options: string[] }

export function feasibility(ix: Index): Cause[] {
  const causes: Cause[] = []
  const active = ix.s.groups.filter((g) => g.active)
  const slots = ix.s.slots.length
  const label: Record<string, string> = { laboratory: 'Laboratory', classroom: 'Classroom', hall: 'Hall', auditorium: 'Auditorium' }
  for (const type of new Set(active.map((g) => g.room_type))) {
    const needed = active.filter((g) => g.room_type === type).reduce((s, g) => s + g.hours, 0)
    const available = ix.s.rooms.filter((r) => r.active && r.type === type).length * slots
    if (needed > available)
      causes.push({
        code: 'ROOM_HOURS',
        message: `${label[type] ?? type} hours needed: ${needed}. Available: ${available}`,
        needed,
        available,
        options: ['Split a group across more days', `Add a ${type}`, 'Reduce a group'],
      })
  }
  for (const g of active) {
    const fits = ix.s.rooms.filter((r) => ix.roomFits(g, r))
    if (!fits.length) {
      const biggest = Math.max(0, ...ix.s.rooms.filter((r) => r.active && r.type === g.room_type).map((r) => r.capacity))
      causes.push({ code: 'NO_ROOM_FITS', message: `${ix.label(g)} has ${g.students} students; the largest ${g.room_type} has ${biggest} seats`, needed: g.students, available: biggest, options: ['Split the group', `Add a larger ${g.room_type}`] })
    }
    const teachers = g.teacher_id ? [ix.teachers.get(g.teacher_id)].filter(Boolean) : ix.s.teachers.filter((t) => t.active && t.qualified.includes(g.course_id))
    if (!teachers.length) causes.push({ code: 'NOBODY_QUALIFIED', message: `Nobody is qualified for ${g.course_name}`, options: ['Approve a qualification', 'Assign a teacher in Faculty'] })
    if (g.block > 0 && g.hours % g.block !== 0) causes.push({ code: 'BLOCKS', message: `${ix.label(g)} needs ${g.hours} hours in blocks of ${g.block}`, options: ['Change the course hours'] })
  }
  const bySection = new Map<string, { label: string; hours: number }>()
  for (const g of active.filter((x) => x.whole)) {
    const s = bySection.get(g.section_id) ?? { label: g.section, hours: 0 }
    s.hours += g.hours
    bySection.set(g.section_id, s)
  }
  for (const s of bySection.values())
    if (s.hours > slots) causes.push({ code: 'SECTION_HOURS', message: `${s.label} needs ${s.hours} hours; the week has ${slots}`, needed: s.hours, available: slots, options: ['Reduce course hours', 'Add slots'] })
  return causes
}

type Need = { group: Group; length: number; teachers: Teacher[]; rooms: Room[] }

/** Meetings still to place, hardest first: fewest rooms, then fewest teachers, then the largest group. */
export function needs(ix: Index, fixed: Meeting[]): Need[] {
  const out: Need[] = []
  const placed = new Map<string, number>()
  for (const m of fixed) placed.set(m.group_id, (placed.get(m.group_id) ?? 0) + m.length)
  for (const g of ix.s.groups.filter((x) => x.active)) {
    const rooms = ix.s.rooms.filter((r) => ix.roomFits(g, r))
    const assigned = g.teacher_id ? ix.teachers.get(g.teacher_id) : undefined
    const teachers = assigned ? [assigned] : ix.s.teachers.filter((t) => t.active && t.qualified.includes(g.course_id))
    let left = g.hours - (placed.get(g.id) ?? 0)
    while (left > 0) {
      const length = Math.min(g.block || 1, left)
      out.push({ group: g, length, teachers, rooms })
      left -= length
    }
  }
  return out.sort((a, b) => a.rooms.length - b.rooms.length || a.teachers.length - b.teachers.length || b.group.students - a.group.students || b.length - a.length || a.group.id.localeCompare(b.group.id))
}

type Cell = Omit<Meeting, 'id'>

/** Cells where a meeting may go without breaking a hard rule, given what is placed. */
export function cells(ix: Index, need: Need, placed: Meeting[], hours: Map<string, number>): Cell[] {
  const out: Cell[] = []
  for (const day of ix.days) {
    for (const first of ix.starts(day, need.length)) {
      const probe = { day, first, length: need.length } as Meeting
      const busy = placed.filter((m) => overlap(m, probe))
      if (busy.some((m) => ix.share(ix.groups.get(m.group_id)!, need.group))) continue
      const teachers = need.teachers.filter(
        (t) => t.active && t.qualified.includes(need.group.course_id) && ix.available(t, day, first, need.length) && !busy.some((m) => m.teacher_id === t.id) && (hours.get(t.id) ?? 0) + need.length + t.other_h <= t.limit_h,
      )
      if (!teachers.length) continue
      const rooms = need.rooms.filter((r) => !busy.some((m) => m.room_id === r.id))
      if (!rooms.length) continue
      // Most hours left first, the PRD's rule for teachers; the smallest room that fits.
      const t = [...teachers].sort((a, b) => a.limit_h - a.other_h - (hours.get(a.id) ?? 0) - (b.limit_h - b.other_h - (hours.get(b.id) ?? 0)) || a.name.localeCompare(b.name)).reverse()[0]
      const r = [...rooms].sort((a, b) => a.capacity - b.capacity || a.code.localeCompare(b.code))[0]
      out.push({ group_id: need.group.id, teacher_id: t.id, room_id: r.id, day, first, length: need.length })
    }
  }
  return out
}

/** Is one exact cell (time, room and teacher) allowed for this meeting, given what is placed? */
export function valid(ix: Index, need: Need, placed: Meeting[], hours: Map<string, number>, c: Cell) {
  if (!ix.fits(c.day, c.first, c.length)) return false
  const busy = placed.filter((m) => overlap(m, c as Meeting))
  if (busy.some((m) => ix.share(ix.groups.get(m.group_id)!, need.group) || m.room_id === c.room_id || m.teacher_id === c.teacher_id)) return false
  const t = c.teacher_id ? ix.teachers.get(c.teacher_id) : undefined
  const r = c.room_id ? ix.rooms.get(c.room_id) : undefined
  if (!t || !r || !need.teachers.includes(t) || !ix.roomFits(need.group, r)) return false
  return t.active && t.qualified.includes(need.group.course_id) && ix.available(t, c.day, c.first, c.length) && (hours.get(t.id) ?? 0) + c.length + t.other_h <= t.limit_h
}

export type Progress = { placed: number; total: number; steps: number }
export type GenerateResult = { meetings: Meeting[]; unplaced: Unplaced[]; steps: number; stopped: 'done' | 'steps' | 'time' | 'cancelled' }

/**
 * The first algorithm the PRD suggests: place the hardest meeting in its
 * lowest-penalty cell; when a meeting has no cell, take back the last one
 * placed and try its next cell, up to a fixed number of steps. Stops after
 * the time limit and keeps the best draft found (most meetings placed).
 */
export async function generate(
  ix: Index,
  opts: { locked?: Meeting[]; published?: Meeting[] | null; maxSteps?: number; deadlineMs?: number; onProgress?: (p: Progress) => void | Promise<void>; cancelled?: () => boolean; newId: () => string },
): Promise<GenerateResult> {
  const locked = opts.locked ?? []
  const list = needs(ix, locked)
  const maxSteps = opts.maxSteps ?? 50_000
  const deadline = Date.now() + (opts.deadlineMs ?? 60_000)
  const placed: Meeting[] = [...locked]
  const hours = teacherHours(placed)
  const published = opts.published ?? null
  // Published cells per group, so an unchanged meeting keeps its place (weight 5).
  const before = new Map<string, Meeting[]>()
  for (const p of published ?? []) before.set(p.group_id, [...(before.get(p.group_id) ?? []), p])

  const ranked = (need: Need): Cell[] => {
    // The published cells of this group come first, as they were: no change costs nothing.
    const kept = (before.get(need.group.id) ?? [])
      .filter((p) => p.length === need.length && !placed.some((x) => x.group_id === p.group_id && x.day === p.day && x.first === p.first))
      .map((p) => ({ group_id: p.group_id, day: p.day, first: p.first, length: p.length, room_id: p.room_id, teacher_id: need.teachers.some((t) => t.id === p.teacher_id) ? p.teacher_id : (need.teachers[0]?.id ?? null) }))
      .filter((c) => valid(ix, need, placed, hours, c))
    const cs = [...kept, ...cells(ix, need, placed, hours).filter((c) => !kept.some((k) => k.day === c.day && k.first === c.first))]
    const score = (c: Cell) => {
      const same = (before.get(c.group_id) ?? []).some((p) => p.day === c.day && p.first === c.first && p.room_id === c.room_id && !placed.some((x) => x.group_id === c.group_id && x.day === p.day && x.first === p.first))
      const sameDay = placed.some((m) => m.group_id === c.group_id && m.day === c.day) ? 1 : 0
      const sec = placed.filter((m) => m.day === c.day && ix.groups.get(m.group_id)?.section_id === need.group.section_id).map((m) => m.first)
      const gap = sec.length ? Math.min(...sec.map((f) => Math.abs(f - c.first))) - 1 : 0
      return (same ? 0 : 5) + sameDay + 2 * Math.max(0, gap)
    }
    const rest = cs.slice(kept.length).map((c) => [score(c), c] as const).sort((a, b) => a[0] - b[0] || a[1].day - b[1].day || a[1].first - b[1].first).map(([, c]) => c)
    return [...kept, ...rest]
  }

  const stack: { cells: Cell[]; at: number }[] = []
  let best: Meeting[] = [...placed]
  let steps = 0
  let stopped: GenerateResult['stopped'] = 'done'
  let i = 0
  const skipped = new Set<number>()
  while (i < list.length) {
    if (opts.cancelled?.()) {
      stopped = 'cancelled'
      break
    }
    if (++steps > maxSteps) {
      stopped = 'steps'
      break
    }
    if (Date.now() > deadline) {
      stopped = 'time'
      break
    }
    if (skipped.has(i)) {
      i++
      continue
    }
    const frame = stack[i] ?? { cells: ranked(list[i]), at: 0 }
    stack[i] = frame
    if (frame.at < frame.cells.length) {
      const c = frame.cells[frame.at++]
      const m = { id: opts.newId(), ...c }
      placed.push(m)
      if (m.teacher_id) hours.set(m.teacher_id, (hours.get(m.teacher_id) ?? 0) + m.length)
      if (placed.length > best.length) best = [...placed]
      i++
      if (opts.onProgress && (i % 4 === 0 || i === list.length)) await opts.onProgress({ placed: placed.length - locked.length, total: list.length, steps })
      continue
    }
    // No cell left: take back the previous meeting and try its next cell.
    delete stack[i]
    let j = i - 1
    while (j >= 0 && skipped.has(j)) j--
    if (j < 0 || steps > maxSteps / 2) {
      // Backtracking cannot help this one: leave it unplaced and go on.
      skipped.add(i)
      i++
      continue
    }
    const undo = placed.pop()!
    if (undo.teacher_id) hours.set(undo.teacher_id, (hours.get(undo.teacher_id) ?? 0) - undo.length)
    i = j
  }
  const result = stopped === 'done' && placed.length >= best.length ? placed : best
  const left = unplaced(ix, result)
  return { meetings: result, unplaced: left, steps, stopped }
}

export type RepairChange = { kind: 'moved' | 'split' | 'added' | 'removed'; meeting_id: string; label: string; before?: Cell & { room?: string; teacher?: string; when?: string }; after?: Cell & { room?: string; teacher?: string; when?: string }; group?: { code: string; students: number; new?: boolean } }
export type RepairResult = {
  ok: boolean
  meetings: Meeting[]
  changes: RepairChange[]
  /** Groups the repair creates: a section's lab split into B1 and B2. */
  new_groups: Group[]
  retired_groups: string[]
  hard_before: number
  hard_after: number
  changed_meetings: number
  total_meetings: number
  message: string
}

/**
 * Repair selected conflicts while changing as few meetings as possible (§6.2 F7).
 * A room that is too small splits the group into lab groups that fit; a clash
 * moves the meeting that is already changing, or else the one with fewer
 * students. Everything else stays where it is. The first subgroup keeps the
 * original teacher; the others get the qualified teacher with hours left who
 * is free, the Faculty proposal "one group each".
 */
export function repair(ix: Index, ms: Meeting[], selected: Conflict[], opts: { newId: () => string; published?: Meeting[] | null }): RepairResult {
  const hardBefore = check(ix, ms).length
  const move = new Set<string>()
  const split = new Set<string>()
  for (const c of selected) {
    if (['ROOM_CAPACITY', 'GROUP_RETIRED'].includes(c.code)) {
      split.add(c.meeting_ids[0])
      move.add(c.meeting_ids[0])
      continue
    }
    if (c.meeting_ids.some((id) => move.has(id))) continue
    const pick = [...c.meeting_ids]
      .map((id) => ms.find((m) => m.id === id)!)
      .filter((m) => m && !m.locked)
      .sort((a, b) => (ix.groups.get(a.group_id)?.students ?? 0) - (ix.groups.get(b.group_id)?.students ?? 0))
    // A group that no longer fits its room will move anyway: prefer it.
    const tooBig = pick.find((m) => {
      const g = ix.groups.get(m.group_id)
      const r = m.room_id ? ix.rooms.get(m.room_id) : undefined
      return g && r && (r.capacity < g.students || !g.active)
    })
    const m = tooBig ?? pick[0]
    if (!m) continue
    move.add(m.id)
    if (tooBig) split.add(m.id)
  }
  const keep = ms.filter((m) => !move.has(m.id))
  const changes: RepairChange[] = []
  const newGroups: Group[] = []
  const retired: string[] = []
  const describe = (c: Cell) => ({ ...c, room: c.room_id ? ix.rooms.get(c.room_id)?.name : undefined, teacher: c.teacher_id ? ix.teachers.get(c.teacher_id)?.name : undefined, when: ix.time(c.day, c.first) })
  const placed = [...keep]
  const hours = teacherHours(placed)
  let ok = true

  for (const id of move) {
    const m = ms.find((x) => x.id === id)!
    const g = ix.groups.get(m.group_id)!
    let parts: Group[] = [g]
    if (split.has(id)) {
      // Lab groups that already exist in Faculty (B1, B2), or new ones that fit the room.
      const existing = ix.s.groups.filter((x) => x.active && !x.whole && x.section_id === g.section_id && x.course_id === g.course_id && x.id !== g.id)
      if (existing.length) parts = existing
      else {
        const cap = Math.max(...ix.s.rooms.filter((r) => r.active && r.type === g.room_type).map((r) => r.capacity))
        const n = Math.max(2, Math.ceil(g.students / Math.max(1, cap)))
        const letter = g.code.replace(/[0-9]+$/, '')
        parts = Array.from({ length: n }, (_, k) => ({
          ...g,
          id: opts.newId(),
          code: `${letter}${k + 1}`,
          students: Math.floor(g.students / n) + (k < g.students % n ? 1 : 0),
          whole: false,
          active: true,
          teacher_id: null,
        }))
        newGroups.push(...parts)
        for (const p of parts) ix.groups.set(p.id, p)
      }
      if (g.whole || !g.active) retired.push(g.id)
    }
    parts.forEach((part, k) => {
      const teachers = part.teacher_id
        ? [ix.teachers.get(part.teacher_id)!]
        : k === 0 && m.teacher_id
          ? [ix.teachers.get(m.teacher_id)!, ...ix.s.teachers.filter((t) => t.id !== m.teacher_id && t.qualified.includes(part.course_id))]
          : ix.s.teachers.filter((t) => t.active && t.qualified.includes(part.course_id) && !placed.some((x) => x.group_id !== part.id && parts.some((p) => p.id === x.group_id) && x.teacher_id === t.id))
      const need: Need = { group: part, length: m.length, teachers: teachers.filter(Boolean), rooms: ix.s.rooms.filter((r) => ix.roomFits(part, r)) }
      // Fewest changes: same day first, then later days; earliest time; same room; same teacher.
      const cs = cells(ix, need, placed, hours).flatMap((c) => {
        const t = need.teachers.filter((x) => x.active && ix.available(x, c.day, c.first, c.length) && !placed.some((p) => overlap(p, c as Meeting) && p.teacher_id === x.id) && (hours.get(x.id) ?? 0) + c.length + x.other_h <= x.limit_h)
        const rs = need.rooms.filter((r) => !placed.some((p) => overlap(p, c as Meeting) && p.room_id === r.id))
        return t.flatMap((tt, ti) => rs.map((r) => ({ c: { ...c, teacher_id: tt.id, room_id: r.id }, ti })))
      })
      const dayOrder = (d: number) => (d - m.day + 7) % 7
      cs.sort((a, b) => dayOrder(a.c.day) - dayOrder(b.c.day) || a.c.first - b.c.first || (a.c.room_id === m.room_id ? 0 : 1) - (b.c.room_id === m.room_id ? 0 : 1) || a.ti - b.ti)
      const pickCell = cs[0]?.c
      if (!pickCell) {
        ok = false
        return
      }
      const nm: Meeting = { id: k === 0 && parts.length === 1 ? m.id : opts.newId(), ...pickCell }
      placed.push(nm)
      if (nm.teacher_id) hours.set(nm.teacher_id, (hours.get(nm.teacher_id) ?? 0) + nm.length)
      changes.push({
        kind: parts.length > 1 ? 'split' : 'moved',
        meeting_id: nm.id,
        label: ix.label(part),
        before: describe(m),
        after: describe(nm),
        group: { code: part.code, students: part.students, new: newGroups.includes(part) },
      })
    })
    if (parts.length > 1) changes.push({ kind: 'removed', meeting_id: m.id, label: ix.label(g), before: describe(m) })
  }
  const after = check(ix, placed)
  const pub = opts.published ?? null
  const changedMeetings = pub ? changed(placed, pub).length : changes.filter((c) => c.kind !== 'removed').length
  const hardAfter = after.length
  return {
    ok: ok && hardAfter < hardBefore,
    meetings: placed,
    changes,
    new_groups: newGroups,
    retired_groups: retired,
    hard_before: hardBefore,
    hard_after: hardAfter,
    changed_meetings: changedMeetings,
    total_meetings: placed.length,
    message: ok ? `Hard conflicts after repair: ${hardAfter}. Meetings changed: ${changedMeetings} of ${placed.length}` : 'No cell is free for every group: move a meeting by hand or add a room',
  }
}
