import { randomInt } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { ownerPool } from '../src/db/pool.js'
import { DEMO_PASSWORD } from '../src/db/seed.js'
import { hashPassword } from '../src/lib/password.js'
import { HOD, REGISTRAR, signIn, testApp } from './helpers.js'

// The seeded case study (PRD §6.7 D): Section B's Database laboratory needs two groups of 2 hours.
let app: FastifyInstance
let head: string
let registrar: string
let arjunUser: string
beforeAll(async () => {
  app = await testApp()
  head = (await signIn(app, HOD)).cookie
  registrar = (await signIn(app, REGISTRAR)).cookie
  arjunUser = (await signIn(app, 'arjun@malwainstitute.example')).cookie
})
afterAll(() => app.close())

const get = (url: string, cookie = head) => app.inject({ method: 'GET', url, headers: { cookie } })
const post = (url: string, payload: object, cookie = head, headers: Record<string, string> = {}) => app.inject({ method: 'POST', url, headers: { cookie, ...headers }, payload })
const key = () => ({ 'idempotency-key': `w-${randomInt(1e9, 9e9)}` })
type Board = { teachers: { id: string; full_name: string; total_h: number; limit_h: number; over_limit: boolean; shared: boolean; other_duties_h: number | null; ended_exceptions: unknown[] }[]; groups: { id: string; code: string; course_code: string; assignment: { id: string; version: number } | null }[]; stats: Record<string, number> }
const board = async (cookie = head) => (await get('/api/v1/workload', cookie)).json() as Board
const who = (b: Board, name: string) => b.teachers.find((t) => t.full_name === name)!
const lab = (b: Board, code: string) => b.groups.find((g) => g.course_code === 'DCA-DBL' && g.code === code)!

/** Puts B1 and B2 back to open after a test. */
async function reopen() {
  await ownerPool.query(
    `UPDATE teaching_assignment x SET status = 'ended', ended_at = now(), ended_reason = 'test cleanup' FROM teaching_group g, course c
      WHERE g.id = x.teaching_group_id AND c.id = g.course_id AND c.code = 'DCA-DBL' AND g.code IN ('B1', 'B2') AND x.status = 'active'`,
  )
}

describe('workload board (CI-S5, PRD §6.7)', () => {
  it('shows each teacher’s load against the limit, and B1 and B2 without a teacher', async () => {
    const b = await board()
    expect([who(b, 'Dr. Neha Kulkarni'), who(b, 'Arjun Rao'), who(b, 'Leena D’Souza')].map((t) => [t.total_h, t.limit_h])).toEqual([
      [16, 18],
      [14, 18],
      [10, 18],
    ])
    expect(b.groups.filter((g) => !g.assignment).map((g) => `${g.course_code} ${g.code}`)).toEqual(['DCA-DBL B1', 'DCA-DBL B2'])
    expect(b.stats).toMatchObject({ open: 2, open_hours: 4, highest: 16, lowest: 10, above_limit: 0 })
    // Sameer Joshi belongs to Commerce: shown, but only his total (§6.7 I).
    expect(who(b, 'Sameer Joshi')).toMatchObject({ shared: true, other_duties_h: null, total_h: 2 })
  })

  it('proposes by the rule (both to Arjun) and one group each (B1 Kulkarni, B2 Arjun)', async () => {
    const { proposals } = (await post('/api/v1/workload/proposals', {})).json()
    const [rule, share] = proposals
    expect(rule.assignments.map((a: { group_code: string; teacher_name: string; load_after: number }) => [a.group_code, a.teacher_name, a.load_after])).toEqual([
      ['B1', 'Arjun Rao', 16],
      ['B2', 'Arjun Rao', 18],
    ])
    expect(share.assignments.map((a: { group_code: string; teacher_name: string; load_after: number }) => [a.group_code, a.teacher_name, a.load_after])).toEqual([
      ['B1', 'Dr. Neha Kulkarni', 18],
      ['B2', 'Arjun Rao', 16],
    ])
    expect([share.highest, share.lowest]).toEqual([18, 10])
  })

  it('T-18: refuses 4 more hours for Dr. Kulkarni (AC1) and Leena for databases (AC2); nothing is half-saved', async () => {
    const b = await board()
    const neha = who(b, 'Dr. Neha Kulkarni').id
    const over = await post('/api/v1/teaching-assignments/batch', { assignments: [{ group_id: lab(b, 'B1').id, teacher_id: neha }, { group_id: lab(b, 'B2').id, teacher_id: neha }] }, head, key())
    expect(over.statusCode).toBe(422)
    expect(over.json().error).toMatchObject({ code: 'LOAD_LIMIT', total_after: 20, limit: 18, message: 'Dr. Neha Kulkarni would have 20 hours. The limit is 18.' })
    expect((await board()).stats.open).toBe(2)
    const leena = await post('/api/v1/teaching-assignments', { group_id: lab(b, 'B1').id, teacher_id: who(b, 'Leena D’Souza').id }, head, key())
    expect([leena.statusCode, leena.json().error.code]).toEqual([422, 'NOT_QUALIFIED'])
  })

  it('assigns B1 and B2, says the new totals, refuses a second teacher, and hands the allocation to the timetable', async () => {
    const b = await board()
    try {
      const one = await post('/api/v1/teaching-assignments', { group_id: lab(b, 'B1').id, teacher_id: who(b, 'Dr. Neha Kulkarni').id }, head, key())
      expect(one.statusCode).toBe(201)
      expect(one.json().message).toBe('Dr. Neha Kulkarni assigned to B1. New total 18 hours')
      const two = await post('/api/v1/teaching-assignments', { group_id: lab(b, 'B2').id, teacher_id: who(b, 'Arjun Rao').id }, head, key())
      expect(two.json().message).toBe('Arjun Rao assigned to B2. New total 16 hours')
      const again = await post('/api/v1/teaching-assignments', { group_id: lab(b, 'B2').id, teacher_id: who(b, 'Dr. Neha Kulkarni').id }, head, key())
      expect([again.statusCode, again.json().error.code]).toEqual([409, 'GROUP_TAKEN'])

      const after = await board()
      expect(after.stats).toMatchObject({ open: 0, highest: 18, lowest: 10 })
      expect((await post('/api/v1/workload/proposals', {})).json().message).toBe('All courses have a teacher')
      const alloc = await post('/api/v1/workload/allocations', {})
      expect(alloc.statusCode).toBe(201)
      expect(alloc.json()).toMatchObject({ open_groups: 0 })
      expect((await ownerPool.query(`SELECT payload FROM outbox_event WHERE type = 'allocation_approved' AND aggregate_id = $1`, [alloc.json().id])).rows[0].payload).toMatchObject({ department: 'Computer Applications', open_groups: 0 })
      const csv = (await get('/api/v1/workload/export.csv')).body
      expect(csv.split(/\r?\n/)[0]).toBe('department,intake,course,course_name,section,group,students,hours,teacher')
      expect(csv).toContain('DCA-DBL,Database laboratory,DCA-B,B2,17,2,Arjun Rao')

      // Ending keeps the record and frees the hours.
      const x = lab(after, 'B2').assignment!
      const end = await app.inject({ method: 'POST', url: `/api/v1/teaching-assignments/${x.id}/end`, headers: { cookie: head, 'if-match': String(x.version) }, payload: { reason: 'Arjun moves to evening batch' } })
      expect(end.json().message).toBe('Arjun Rao no longer teaches B2. New total 14 hours')
    } finally {
      await reopen()
    }
  })

  it('the database allows one main teacher per group, whatever the code does', async () => {
    const b = await board()
    const g = lab(b, 'B1').id
    const org = (await ownerPool.query(`SELECT id FROM organization WHERE slug = 'malwa'`)).rows[0].id
    const ins = `INSERT INTO teaching_assignment (organization_id, teaching_group_id, teacher_id, hours) VALUES ($1, $2, $3, 2)`
    try {
      await ownerPool.query(ins, [org, g, who(b, 'Arjun Rao').id])
      await expect(ownerPool.query(ins, [org, g, who(b, 'Dr. Neha Kulkarni').id])).rejects.toThrow(/teaching_assignment_one_main/)
    } finally {
      await reopen()
    }
  })
})

describe('exceptions above the limit (§6.7 F4, AC3)', () => {
  it('the head asks, the registrar approves, the limit rises until the end date; after it, the teacher is listed above the limit again', async () => {
    const b = await board()
    const neha = who(b, 'Dr. Neha Kulkarni').id
    const ends = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10)
    const e = (await post('/api/v1/load-exceptions', { teacher_id: neha, extra_hours: 2, reason: 'Guest faculty joins in February', ends_on: ends }, head, key())).json()
    expect(e).toMatchObject({ status: 'pending', requested_by: 'Dr. Neha Kulkarni' })
    expect((await app.inject({ method: 'POST', url: `/api/v1/load-exceptions/${e.id}/decision`, headers: { cookie: head, 'if-match': String(e.version) }, payload: { decision: 'approve' } })).statusCode).toBe(403)
    const ok = await app.inject({ method: 'POST', url: `/api/v1/load-exceptions/${e.id}/decision`, headers: { cookie: registrar, 'if-match': String(e.version) }, payload: { decision: 'approve', note: 'Until the guest joins' } })
    expect(ok.json()).toMatchObject({ status: 'approved', decided_by: 'Dr. Alok Trivedi' })
    try {
      expect(who(await board(), 'Dr. Neha Kulkarni').limit_h).toBe(20)
      const both = await post('/api/v1/teaching-assignments/batch', { assignments: [{ group_id: lab(b, 'B1').id, teacher_id: neha, load_exception_id: e.id }, { group_id: lab(b, 'B2').id, teacher_id: neha, load_exception_id: e.id }] }, head, key())
      expect(both.statusCode).toBe(201)
      expect(both.json().message).toBe('2 groups assigned. Dr. Neha Kulkarni: 20 hours')

      // The end date passes (AC3).
      await ownerPool.query(`UPDATE load_exception SET ends_on = current_date - 1 WHERE id = $1`, [e.id])
      const later = who(await board(), 'Dr. Neha Kulkarni')
      expect(later).toMatchObject({ total_h: 20, limit_h: 18, over_limit: true })
      expect(later.ended_exceptions).toHaveLength(1)
      expect((await board()).stats.above_limit).toBe(1)
      const alloc = await post('/api/v1/workload/allocations', {})
      expect([alloc.statusCode, alloc.json().error.code]).toEqual([422, 'ABOVE_LIMIT'])
    } finally {
      await reopen()
    }
  })

  it('nobody approves their own exception', async () => {
    const email = `both${randomInt(1e6, 9e6)}@malwainstitute.example`
    const org = (await ownerPool.query(`SELECT id FROM organization WHERE slug = 'malwa'`)).rows[0].id
    await ownerPool.query(`INSERT INTO app_user (organization_id, email, full_name, roles, department, password_hash, status) VALUES ($1, $2, 'Two Hats', '{head_of_department,registrar}', 'Computer Applications', $3, 'active')`, [org, email, await hashPassword(DEMO_PASSWORD)])
    const both = (await signIn(app, email)).cookie
    const b = await board()
    const e = (await post('/api/v1/load-exceptions', { teacher_id: who(b, 'Arjun Rao').id, extra_hours: 1, reason: 'Testing two people', ends_on: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10) }, both, key())).json()
    const self = await app.inject({ method: 'POST', url: `/api/v1/load-exceptions/${e.id}/decision`, headers: { cookie: both, 'if-match': String(e.version) }, payload: { decision: 'approve' } })
    expect([self.statusCode, self.json().error.code]).toEqual([403, 'SAME_PERSON'])
    expect((await ownerPool.query(`SELECT 1 FROM audit_event WHERE action = 'load_exception.self_approval_refused' AND object_id = $1`, [e.id])).rowCount).toBe(1)
  })
})

describe('who sees what', () => {
  it('a head sees only their department; the registrar may choose; a teacher has their own page', async () => {
    expect((await get('/api/v1/workload?department=Commerce')).statusCode).toBe(403)
    const r = (await get('/api/v1/workload', registrar)).json()
    expect(r).toMatchObject({ department: 'Computer Applications', can_assign: false })
    expect((await post('/api/v1/teaching-assignments', { group_id: r.groups[0].id, teacher_id: r.teachers[0].id }, registrar, key())).statusCode).toBe(403)
    expect((await get('/api/v1/workload', arjunUser)).statusCode).toBe(403)

    const me = (await get('/api/v1/me/workload', arjunUser)).json()
    expect(me).toMatchObject({ full_name: 'Arjun Rao', total_h: 14, limit_h: 18 })
    expect(me.assignments.map((a: { course_code: string; group_code: string }) => `${a.course_code} ${a.group_code}`)).toEqual(['DCA-DBL A', 'DCA-FOC B', 'DCA-OAL A', 'DCA-OAL B'])
    const rep = await post('/api/v1/me/workload/reports', { message: 'I also run the coding club, 2 hours a week' }, arjunUser)
    expect(rep.statusCode).toBe(201)
    const list = (await get('/api/v1/workload/reports')).json().items
    const mine = list.find((x: { id: string }) => x.id === rep.json().id)
    expect(mine).toMatchObject({ teacher_name: 'Arjun Rao', status: 'open' })
    const done = await app.inject({ method: 'POST', url: `/api/v1/workload/reports/${mine.id}/resolve`, headers: { cookie: head, 'if-match': String(mine.version) }, payload: { answer: 'Added as other duties from February' } })
    expect(done.json().status).toBe('resolved')
  })
})
