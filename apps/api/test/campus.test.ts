import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { ownerPool } from '../src/db/pool.js'
import { withTx } from '../src/db/tx.js'
import { setNow } from '../src/lib/clock.js'
import { addWorking, priorityFor } from '../src/modules/campus/core.js'
import { markBookingsAtRisk } from '../src/modules/campus/routes.js'
import { signIn, testApp } from './helpers.js'

// Campus Admin (PRD §6.5). Bookings use dates in 2027 so they stay in the future.
let app: FastifyInstance
let sunita: string
let vikram: string
let arjun: string
let riya: string
const room: Record<string, string> = {}
beforeAll(async () => {
  app = await testApp()
  sunita = (await signIn(app, 'sunita@malwainstitute.example')).cookie
  vikram = (await signIn(app, 'vikram@malwainstitute.example')).cookie
  arjun = (await signIn(app, 'arjun@malwainstitute.example')).cookie
  riya = (await signIn(app, 'riya@student.example')).cookie
  for (const r of (await ownerPool.query(`SELECT code, id FROM room`)).rows) room[r.code] = r.id
})
afterAll(() => app.close())
afterEach(() => setNow(null))

const get = (url: string, cookie: string) => app.inject({ method: 'GET', url, headers: { cookie } })
const post = (url: string, payload: object, cookie: string, version?: number) =>
  app.inject({ method: 'POST', url, headers: { cookie, ...(version ? { 'if-match': String(version) } : {}) }, payload })
const at = (date: string, t: string) => `${date}T${t}:00+05:30`
const booking = (code: string, date: string, from: string, to: string, attendees: number, purpose = 'Department meeting') => ({ room_id: room[code], starts_at: at(date, from), ends_at: at(date, to), attendees, purpose })

describe('room bookings', () => {
  it('AC1: refuses a booking inside the cleaning time and offers the same hall at 14:15 or the Auditorium at 14:00', async () => {
    const day = '2027-02-15'
    const elec = await post('/api/v1/campus/bookings', booking('SEM-HALL', day, '11:00', '14:00', 100, 'Electronics: industry talk'), sunita)
    expect(elec.statusCode).toBe(201)
    const res = await post('/api/v1/campus/bookings', booking('SEM-HALL', day, '14:00', '17:00', 90, 'Employer talk'), vikram)
    expect(res.statusCode).toBe(409)
    const body = res.json().error
    expect(body.code).toBe('ROOM_TAKEN')
    expect(body.overlap_minutes).toBe(15)
    expect(new Date(body.blocked_until).toISOString()).toBe(new Date(at(day, '14:15')).toISOString())
    expect(body.alternatives).toHaveLength(2)
    expect(body.alternatives[0]).toMatchObject({ room: 'Seminar Hall', starts_at: new Date(at(day, '14:15')).toISOString() })
    expect(body.alternatives[1]).toMatchObject({ room: 'Auditorium', capacity: 200, starts_at: new Date(at(day, '14:00')).toISOString() })
    // Taking the first alternative works; a hall waits for the administrator.
    const ok = await post('/api/v1/campus/bookings', booking('SEM-HALL', day, '14:15', '17:15', 90, 'Employer talk'), vikram)
    expect(ok.statusCode).toBe(201)
    expect(ok.json().status).toBe('requested')
  })

  it('refuses more people than seats', async () => {
    const res = await post('/api/v1/campus/bookings', booking('SEM-HALL', '2027-02-16', '10:00', '11:00', 150), vikram)
    expect(res.statusCode).toBe(422)
    expect(res.json().error.code).toBe('OVER_CAPACITY')
  })

  it('gives way to a class of the published timetable, and confirms a free classroom at once', async () => {
    const m = (
      await ownerPool.query(
        `SELECT r.code, m.first_period, (SELECT to_char(starts_at, 'HH24:MI') FROM time_slot t WHERE t.day = 1 ORDER BY starts_at OFFSET m.first_period - 1 LIMIT 1) AS starts
           FROM meeting m JOIN timetable_version v ON v.id = m.version_id AND v.status = 'published' JOIN room r ON r.id = m.room_id
          WHERE m.day = 1 AND r.type = 'classroom' ORDER BY m.first_period LIMIT 1`,
      )
    ).rows[0]
    const [h, mm] = m.starts.split(':').map(Number)
    const end = `${String(h + 1).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
    const clash = await post('/api/v1/campus/bookings', booking(m.code, '2027-02-22', m.starts, end, 20), arjun)
    expect(clash.statusCode).toBe(409)
    expect(clash.json().error.message).toMatch(/published timetable comes first/)
    const free = await post('/api/v1/campus/bookings', booking('CR-201', '2027-02-21', '10:00', '11:00', 20, 'Sunday revision class'), arjun)
    expect(free.statusCode).toBe(201)
    expect(free.json().status).toBe('confirmed')
  })

  it('lets only one of two requests for the same time through', async () => {
    const b = booking('AUD', '2027-03-01', '10:00', '12:00', 150, 'Convocation rehearsal')
    const [a, c] = await Promise.all([post('/api/v1/campus/bookings', b, vikram), post('/api/v1/campus/bookings', b, sunita)])
    expect([a.statusCode, c.statusCode].sort()).toEqual([201, 409])
  })

  it('needs a reason to reject, and only the administrator decides', async () => {
    const r = (await post('/api/v1/campus/bookings', booking('LAB-1', '2027-03-06', '15:00', '16:00', 30, 'Saturday Python workshop'), arjun)).json()
    expect(r.status).toBe('requested')
    expect((await post(`/api/v1/campus/bookings/${r.id}/decision`, { decision: 'approve' }, arjun, r.version)).statusCode).toBe(403)
    expect((await post(`/api/v1/campus/bookings/${r.id}/decision`, { decision: 'reject' }, sunita, r.version)).json().error.code).toBe('REASON_REQUIRED')
    const ok = await post(`/api/v1/campus/bookings/${r.id}/decision`, { decision: 'approve' }, sunita, r.version)
    expect(ok.json().status).toBe('confirmed')
  })

  it('marks a booking at_risk when the timetable moves onto it', async () => {
    const m = (
      await ownerPool.query(
        `SELECT m.room_id, (SELECT to_char(starts_at, 'HH24:MI') FROM time_slot t WHERE t.day = 2 ORDER BY starts_at OFFSET m.first_period - 1 LIMIT 1) AS starts, m.organization_id
           FROM meeting m JOIN timetable_version v ON v.id = m.version_id AND v.status = 'published' WHERE m.day = 2 AND m.room_id IS NOT NULL LIMIT 1`,
      )
    ).rows[0]
    const actor = (await ownerPool.query(`SELECT id FROM app_user WHERE email = 'sunita@malwainstitute.example'`)).rows[0].id
    // Booked before this class existed (inserted directly, as an older timetable would have allowed).
    const s = new Date(at('2027-02-23', m.starts))
    const e = new Date(s.getTime() + 30 * 60_000)
    const id = (
      await ownerPool.query(
        `INSERT INTO room_booking (organization_id, room_id, starts_at, ends_at, blocked_until, attendees, purpose, status, requested_by) VALUES ($1, $2, $3, $4, $5, 10, 'Club meeting', 'confirmed', $6) RETURNING id`,
        [m.organization_id, m.room_id, s, e, new Date(e.getTime() + 15 * 60_000), actor],
      )
    ).rows[0].id
    await withTx({ organizationId: m.organization_id, actorId: actor, requestId: 'test' }, (db) => markBookingsAtRisk(db))
    const row = (await ownerPool.query(`SELECT status, decision_note FROM room_booking WHERE id = $1`, [id])).rows[0]
    expect(row.status).toBe('at_risk')
    expect(row.decision_note).toMatch(/new timetable/)
  })

  it('shows the day with classes and bookings, hiding other people’s purposes', async () => {
    const day = (await get('/api/v1/campus/day?date=2027-02-15', riya)).json()
    const hall = day.rooms.find((r: { code: string }) => r.code === 'SEM-HALL')
    expect(hall.blocks.map((b: { label: string }) => b.label)).toContain('Booked')
    const admin = (await get('/api/v1/campus/day?date=2027-02-15', sunita)).json()
    expect(admin.rooms.find((r: { code: string }) => r.code === 'SEM-HALL').blocks.map((b: { label: string }) => b.label)).toContain('Electronics: industry talk')
  })
})

describe('service requests', () => {
  it('AC2: "spark from switch" is critical and shows the emergency number at once', async () => {
    const res = await post('/api/v1/service-requests', { category: 'electrical', room_id: room['CR-102'], description: 'Spark from switch near the door' }, arjun)
    expect(res.statusCode).toBe(201)
    expect(res.json().priority).toBe('critical')
    expect(res.json().emergency_contact.phone).toBe('0731-400-1100')
  })

  it('sets priority by rule', () => {
    expect(priorityFor('electrical', 'No power in Classroom 101').priority).toBe('high')
    expect(priorityFor('it_av', 'Projector fault').priority).toBe('normal')
    expect(priorityFor('painting', 'Wall paint peeling').priority).toBe('low')
    expect(priorityFor('plumbing', 'Water near the wiring board').priority).toBe('critical')
  })

  it('counts target times in working hours: Saturday 16:30 plus 1 hour is Monday 09:30', () => {
    const sat = new Date('2027-02-20T16:30:00+05:30')
    expect(addWorking(sat, 60).toISOString()).toBe(new Date('2027-02-22T09:30:00+05:30').toISOString())
  })

  it('offers to join the same open problem instead of a tenth report', async () => {
    const first = await post('/api/v1/service-requests', { category: 'it_av', room_id: room['CR-101'], description: 'Projector flickers during class' }, arjun)
    expect(first.statusCode).toBe(201)
    const again = await post('/api/v1/service-requests', { category: 'it_av', room_id: room['CR-101'], description: 'Projector not working' }, riya)
    expect(again.statusCode).toBe(409)
    expect(again.json().error.code).toBe('SIMILAR_OPEN')
    expect((await post(`/api/v1/service-requests/${first.json().id}/join`, {}, riya)).statusCode).toBe(200)
    const anyway = await post('/api/v1/service-requests', { category: 'it_av', room_id: room['CR-101'], description: 'Speaker also broken', report_anyway: true }, riya)
    expect(anyway.statusCode).toBe(201)
  })

  it('AC3: reopened on day 2, the first history stays; after 3 days it cannot be reopened', async () => {
    const r = (await post('/api/v1/service-requests', { category: 'furniture', location: 'Library reading room', description: 'Two chairs have broken legs' }, riya)).json()
    const tech = (await get('/api/v1/campus/technicians', sunita)).json().items.find((t: { available: boolean }) => t.available)
    const v = async () => (await get(`/api/v1/service-requests/${r.id}`, sunita)).json().version
    expect((await post(`/api/v1/service-requests/${r.id}/assign`, { technician_id: tech.id }, riya, await v())).statusCode).toBe(403)
    expect((await post(`/api/v1/service-requests/${r.id}/assign`, { technician_id: tech.id }, sunita, await v())).statusCode).toBe(200)
    expect((await post(`/api/v1/service-requests/${r.id}/progress`, { status: 'resolved' }, sunita, await v())).json().error.code).toBe('NOTE_REQUIRED')
    expect((await post(`/api/v1/service-requests/${r.id}/progress`, { status: 'resolved', note: 'Replaced both chairs.' }, sunita, await v())).statusCode).toBe(200)
    setNow(new Date(Date.now() + 26 * 3600_000))
    expect((await post(`/api/v1/service-requests/${r.id}/reopen`, { note: 'One chair still wobbles.' }, riya)).statusCode).toBe(200)
    const d = (await get(`/api/v1/service-requests/${r.id}`, riya)).json()
    expect(d.status).toBe('reopened')
    expect(d.events.map((e: { kind: string }) => e.kind)).toEqual(['received', 'assigned', 'resolved', 'reopened'])
    // Solved again; four days later the window has closed.
    setNow(null)
    await post(`/api/v1/service-requests/${r.id}/progress`, { status: 'resolved', note: 'Tightened the legs.' }, sunita, await v())
    setNow(new Date(Date.now() + 4 * 24 * 3600_000))
    expect((await post(`/api/v1/service-requests/${r.id}/reopen`, { note: 'Again' }, riya)).json().error.code).toBe('REOPEN_WINDOW_CLOSED')
  })

  it('keeps other people’s requests private', async () => {
    const r = (await post('/api/v1/service-requests', { category: 'cleaning', location: 'Staff room', description: 'Bins not emptied today' }, arjun)).json()
    expect((await get(`/api/v1/service-requests/${r.id}`, riya)).statusCode).toBe(404)
    const mine = (await get('/api/v1/service-requests', riya)).json().items
    expect(mine.find((x: { id: string }) => x.id === r.id)).toBeUndefined()
  })
})
