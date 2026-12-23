import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { ownerPool } from '../src/db/pool.js'
import { deliverEvents } from '../src/worker/worker.js'
import { REGISTRAR, signIn, testApp } from './helpers.js'

// The seeded case study (PRD §6.2 D): version 3 is published; draft version 4
// has Section B's whole lab (34 students) in Lab 2 (30 seats) at Tuesday 10:00,
// when Dr. Kulkarni also teaches Section A.
let app: FastifyInstance
let coordinator: string
let registrar: string
let arjun: string
beforeAll(async () => {
  app = await testApp()
  coordinator = (await signIn(app, 'manoj@malwainstitute.example')).cookie
  registrar = (await signIn(app, REGISTRAR)).cookie
  arjun = (await signIn(app, 'arjun@malwainstitute.example')).cookie
})
afterAll(() => app.close())

const get = (url: string, cookie = coordinator) => app.inject({ method: 'GET', url, headers: { cookie } })
const send = (method: 'POST' | 'PATCH', url: string, payload: object, cookie = coordinator, headers: Record<string, string> = {}) =>
  app.inject({ method, url, headers: { cookie, ...headers }, payload })

type Conflict = { id: string; code: string; message: string; students?: number; capacity?: number }
type View = {
  id: string
  number: number
  status: string
  version: number
  conflicts: Conflict[]
  unplaced: { label: string; missing_h: number }[]
  meetings: { id: string; group_id: string; day: number; first: number; room_id: string; teacher_id: string }[]
  groups: { id: string; course: string; code: string; section: string }[]
  rooms: { id: string; name: string }[]
  changed_meetings: number
}
const openVersion = async () => {
  const { open_id } = (await get('/api/v1/timetables')).json()
  return (await get(`/api/v1/timetables/${open_id}`)).json() as View
}
const mine = async (cookie = arjun) => (await get('/api/v1/me/timetable', cookie)).json() as { published: { number: number }[]; meetings: { course_code: string; group: string; day: number; starts: string; room: string; version: number }[] }

describe('timetable studio (CI-S4, PRD §6.2)', () => {
  it('T-08, AC1: shows one ROOM_CAPACITY conflict with 34 and 30, and the teacher clash', async () => {
    const v = await openVersion()
    expect(v).toMatchObject({ number: 4, status: 'draft' })
    expect(v.conflicts.map((c) => c.code).sort()).toEqual(['ROOM_CAPACITY', 'TEACHER_CLASH'])
    expect(v.conflicts.find((c) => c.code === 'ROOM_CAPACITY')).toMatchObject({ students: 34, capacity: 30, message: '34 students in Lab 2, which has 30 seats' })
    expect(v.conflicts.find((c) => c.code === 'TEACHER_CLASH')!.message).toBe('Dr. Neha Kulkarni has DCA-A and DCA-B on Tuesday 10:00')
    expect(v.unplaced.map((u) => u.label)).toEqual(['DCA-DBL B1', 'DCA-DBL B2'])
  })

  it('refuses a move that breaks a hard rule, with the reason; a stale save gets 409', async () => {
    const v = await openVersion()
    const com = v.meetings.find((m) => v.groups.find((g) => g.id === m.group_id)?.course === 'DCA-COM' && v.groups.find((g) => g.id === m.group_id)?.section === 'DCA-B')!
    // Tuesday 10:00 is Section B's lab: the section cannot be in two places.
    const res = await send('PATCH', `/api/v1/timetables/${v.id}/meetings/${com.id}`, { day: 2, first: 2 }, coordinator, { 'if-match': String(v.version) })
    expect(res.statusCode).toBe(422)
    expect(res.json().error.code).toBe('GROUP_CLASH')
    const locked = await send('PATCH', `/api/v1/timetables/${v.id}/meetings/${com.id}`, { locked: true }, coordinator, { 'if-match': String(v.version) })
    expect(locked.json().message).toMatch(/locked$/)
    const stale = await send('PATCH', `/api/v1/timetables/${v.id}/meetings/${com.id}`, { locked: false }, coordinator, { 'if-match': String(v.version) })
    expect(stale.statusCode).toBe(409)
    expect(stale.json().error.details?.changed ?? stale.json().error.changed).toBeTruthy()
    const back = await send('PATCH', `/api/v1/timetables/${v.id}/meetings/${com.id}`, { locked: false }, coordinator, { 'if-match': String(v.version + 1) })
    expect(back.statusCode).toBe(200)
  })

  it('T-09, AC2: repair gives 0 hard conflicts, two groups of 17 and 2 changed meetings', async () => {
    const v = await openVersion()
    const proposal = (await send('POST', `/api/v1/timetables/${v.id}/repair-proposals`, { conflict_ids: v.conflicts.map((c) => c.id) })).json()
    expect(proposal).toMatchObject({ ok: true, hard_before: 2, hard_after: 0, changed_meetings: 2 })
    const split = proposal.changes.filter((c: { kind: string }) => c.kind === 'split')
    expect(split.map((c: { group: { code: string; students: number }; after: { when: string; room: string; teacher: string } }) => [c.group.code, c.group.students, c.after.when, c.after.room, c.after.teacher])).toEqual([
      ['B1', 17, 'Tuesday 14:00', 'Lab 2', 'Dr. Neha Kulkarni'],
      ['B2', 17, 'Wednesday 10:00', 'Lab 2', 'Arjun Rao'],
    ])
    // Nothing is saved until the coordinator applies it.
    expect((await openVersion()).conflicts).toHaveLength(2)
    const applied = await send('POST', `/api/v1/timetables/${v.id}/repairs`, { conflict_ids: v.conflicts.map((c) => c.id) }, coordinator, { 'if-match': String(v.version) })
    expect(applied.statusCode).toBe(200)
    expect(applied.json().message).toBe(`Hard conflicts after repair: 0. Meetings changed: 2 of ${v.meetings.length + 1}`)
    const after = await openVersion()
    expect(after.conflicts).toEqual([])
    expect(after.unplaced).toEqual([])
  })

  it('AC4: while version 4 waits for approval, a teacher still sees published version 3', async () => {
    const v = await openVersion()
    const sub = await send('POST', `/api/v1/timetables/${v.id}/submit`, {}, coordinator, { 'if-match': String(v.version) })
    expect(sub.statusCode).toBe(200)
    expect(sub.json().message).toBe('Version 4 submitted. 0 hard conflicts, 2 meetings changed')
    const before = await mine()
    expect(before.published.map((p) => p.number)).toEqual([3])
    expect(before.meetings.some((m) => m.course_code === 'DCA-DBL' && m.group === 'B2')).toBe(false)
    // The coordinator cannot publish; only the registrar can (§9.4).
    const fresh = (await get(`/api/v1/timetables/${v.id}`)).json() as View
    expect((await send('POST', `/api/v1/timetables/${v.id}/decision`, { decision: 'approve' }, coordinator, { 'if-match': String(fresh.version) })).statusCode).toBe(403)
    const queue = (await get('/api/v1/timetable-approvals', registrar)).json()
    expect(queue.items[0]).toMatchObject({ number: 4, changed: 2 })
    const ok = await send('POST', `/api/v1/timetables/${v.id}/decision`, { decision: 'approve' }, registrar, { 'if-match': String(fresh.version) })
    expect(ok.statusCode).toBe(200)
    expect(ok.json().message).toBe('Version 4 published. 2 meetings changed for DCA-B')
    const now = await mine()
    expect(now.published.map((p) => p.number)).toEqual([4])
    expect(now.meetings.find((m) => m.course_code === 'DCA-DBL' && m.group === 'B2')).toMatchObject({ day: 3, starts: '10:00', room: 'Lab 2' })
    const events = (await ownerPool.query(`SELECT payload FROM outbox_event WHERE type = 'timetable_published' ORDER BY id DESC LIMIT 1`)).rows[0].payload
    expect(events.sections.map((s: { code: string }) => s.code)).toEqual(['DCA-B'])
  })

  it('the database refuses double booking and any change to a published meeting', async () => {
    const v = (await ownerPool.query(`SELECT id FROM timetable_version WHERE status = 'published'`)).rows[0]
    const m = (await ownerPool.query(`SELECT * FROM meeting WHERE version_id = $1 LIMIT 1`, [v.id])).rows[0]
    await expect(
      ownerPool.query(
        `INSERT INTO meeting (organization_id, version_id, teaching_group_id, section_id, course_id, teacher_id, room_id, day, first_period, length, frozen) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 1, true)`,
        [m.organization_id, v.id, m.teaching_group_id, m.section_id, m.course_id, m.teacher_id, m.room_id, m.day, m.first_period],
      ),
    ).rejects.toThrow(/meeting_(teacher|room|group)_once/)
    await expect(ownerPool.query(`UPDATE meeting SET day = 5 WHERE id = $1`, [m.id])).rejects.toThrow(/submitted or published/)
  })

  it('a section that grows after publishing gets a conflict on the live version and a new draft', async () => {
    // Section A's Fundamentals of Computers group suddenly has 70 students; Classroom 102 has 60 seats.
    const g = (await ownerPool.query(`SELECT g.id, g.section_id FROM teaching_group g JOIN course c ON c.id = g.course_id WHERE c.code = 'DCA-FOC' AND g.code = 'A'`)).rows[0]
    await ownerPool.query(`UPDATE teaching_group SET students = 70 WHERE id = $1`, [g.id])
    const org = (await ownerPool.query(`SELECT organization_id FROM teaching_group WHERE id = $1`, [g.id])).rows[0].organization_id
    await ownerPool.query(`INSERT INTO outbox_event (organization_id, type, aggregate_type, payload) VALUES ($1, 'student_enrolled', 'student', $2)`, [org, JSON.stringify({ section_id: g.section_id })])
    while ((await deliverEvents(100)) > 0);
    const live = (await ownerPool.query(`SELECT checked FROM timetable_version WHERE status = 'published'`)).rows[0].checked
    expect(live.hard.map((c: Conflict) => c.message)).toContain('70 students in Classroom 102, which has 60 seats')
    const v = await openVersion()
    expect(v).toMatchObject({ number: 5, status: 'draft' })
    expect((await ownerPool.query(`SELECT 1 FROM outbox_event WHERE type = 'timetable_conflict'`)).rowCount).toBe(1)
    await ownerPool.query(`UPDATE teaching_group SET students = 5 WHERE id = $1`, [g.id])
  })

  it('T-11, AC3: with laboratory demand 34 and supply 30, generate stops before the algorithm', async () => {
    await ownerPool.query(`UPDATE room SET status = 'out_of_service' WHERE code = 'LAB-1'`)
    await ownerPool.query(`UPDATE course SET hours_per_week = 14 WHERE code = 'DCA-OAL'`)
    try {
      const v = await openVersion()
      const res = await send('POST', `/api/v1/timetables/${v.id}/generate`, {}, coordinator, { 'if-match': String(v.version) })
      expect(res.statusCode).toBe(422)
      expect(res.json().error.code).toBe('INFEASIBLE')
      expect(res.json().error.message).toBe('Laboratory hours needed: 34. Available: 30')
    } finally {
      await ownerPool.query(`UPDATE room SET status = 'active' WHERE code = 'LAB-1'`)
      await ownerPool.query(`UPDATE course SET hours_per_week = 4 WHERE code = 'DCA-OAL'`)
    }
  })

  it('generates a full draft with progress, then the checker finds no hard conflict', async () => {
    const v = await openVersion()
    const res = await send('POST', `/api/v1/timetables/${v.id}/generate`, {}, coordinator, { 'if-match': String(v.version) })
    expect(res.statusCode).toBe(202)
    expect(res.json().message).toMatch(/^Placing meetings: 0 of \d+$/)
    let g = (await get(`/api/v1/timetables/${v.id}/generation`)).json()
    for (let i = 0; i < 200 && g.running; i++) {
      await new Promise((r) => setTimeout(r, 50))
      g = (await get(`/api/v1/timetables/${v.id}/generation`)).json()
    }
    expect(g.error).toBeNull()
    expect(g.result).toMatchObject({ stopped: 'done', hard_conflicts: 0, unplaced: [] })
    const after = (await get(`/api/v1/timetables/${v.id}`)).json() as View
    expect(after.conflicts).toEqual([])
    // Generation keeps the published cells where it can (changes cost 5 each).
    expect(after.changed_meetings).toBeLessThan(after.meetings.length / 2)
    const cmp = (await get(`/api/v1/timetables/${v.id}/compare?with=${(await ownerPool.query(`SELECT id FROM timetable_version WHERE status = 'published'`)).rows[0].id}`)).json()
    expect(cmp.unchanged).toBeGreaterThan(0)
  })

  it('exports a calendar file of the published week', async () => {
    const v = (await ownerPool.query(`SELECT id FROM timetable_version WHERE status = 'published'`)).rows[0]
    const res = await get(`/api/v1/timetables/${v.id}/export.ics`, arjun)
    expect(res.headers['content-type']).toMatch(/text\/calendar/)
    expect(res.body).toContain('BEGIN:VEVENT')
    expect(res.body).toContain('SUMMARY:Database laboratory (DCA-B B2)')
  })
})
