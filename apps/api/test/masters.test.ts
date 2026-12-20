import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { ADMISSIONS, OTHER_ORG_REGISTRAR, REGISTRAR, signIn, testApp } from './helpers.js'

let app: FastifyInstance
let registrar: string
let admissions: string
let other: string
beforeAll(async () => {
  app = await testApp()
  registrar = (await signIn(app, REGISTRAR)).cookie
  admissions = (await signIn(app, ADMISSIONS)).cookie
  other = (await signIn(app, OTHER_ORG_REGISTRAR)).cookie
})
afterAll(() => app.close())

const post = (cookie: string, path: string, payload: object) =>
  app.inject({ method: 'POST', url: `/api/v1/masters/${path}`, headers: { cookie, 'idempotency-key': randomUUID() }, payload })
const get = (cookie: string, url: string) => app.inject({ method: 'GET', url, headers: { cookie } })

describe('master data (PRD §5.1)', () => {
  let programmeId: string

  it('the registrar creates a programme; history records it', async () => {
    const res = await post(registrar, 'programmes', { code: 'tst-ba', name: 'Test BA Programme', department: 'Arts', duration_months: 36 })
    expect(res.statusCode).toBe(201)
    const p = res.json()
    expect(p.code).toBe('TST-BA')
    expect(p.version).toBe(1)
    programmeId = p.id
    const hist = await get(registrar, `/api/v1/admin/audit-events?object_id=${p.id}`)
    expect(hist.json().items[0].action).toBe('programme.create')
  })

  it('a duplicate code is a clear 409', async () => {
    const res = await post(registrar, 'programmes', { code: 'TST-BA', name: 'Again', department: 'Arts', duration_months: 12 })
    expect(res.statusCode).toBe(409)
    expect(res.json().error.code).toBe('DUPLICATE')
  })

  it('reading is wider than changing: admissions may read but not create', async () => {
    expect((await get(admissions, '/api/v1/masters/programmes')).statusCode).toBe(200)
    expect((await post(admissions, 'programmes', { code: 'NOPE', name: 'Nope nope', department: 'X', duration_months: 1 })).statusCode).toBe(403)
  })

  it('a 2-hour lab needs an even number of weekly hours', async () => {
    const res = await post(registrar, 'courses', {
      programme_id: programmeId, code: 'TST-LAB', name: 'Lab', term: 1, hours_per_week: 3, block_hours: 2, room_type: 'laboratory',
    })
    expect(res.statusCode).toBe(422)
    expect(res.json().error.fields[0].name).toBe('hours_per_week')
  })

  it('time slots on one day cannot overlap', async () => {
    expect((await post(registrar, 'time-slots', { day: 7, starts_at: '09:00', ends_at: '10:00' })).statusCode).toBe(201)
    const res = await post(registrar, 'time-slots', { day: 7, starts_at: '09:30', ends_at: '10:30' })
    expect(res.statusCode).toBe(409)
    expect(res.json().error.code).toBe('OVERLAP')
    const bad = await post(registrar, 'time-slots', { day: 7, starts_at: '11:00', ends_at: '10:00' })
    expect(bad.statusCode).toBe(422)
  })

  it('dates come back as the same calendar day', async () => {
    const res = await post(registrar, 'intakes', {
      programme_id: programmeId, code: '2027-07', starts_on: '2027-07-01', applications_open_on: '2027-03-01', applications_close_on: '2027-06-15',
    })
    expect(res.statusCode).toBe(201)
    expect(res.json().starts_on).toBe('2027-07-01')
  })

  it('cannot link to another institution’s record, and cannot see it', async () => {
    const res = await post(other, 'intakes', {
      programme_id: programmeId, code: '2027-01', starts_on: '2027-01-04', applications_open_on: '2026-10-01', applications_close_on: '2026-12-20',
    })
    expect(res.statusCode).toBe(422)
    expect(res.json().error.fields).toEqual([{ name: 'programme_id', problem: 'no such record' }])
    expect((await get(other, `/api/v1/masters/programmes/${programmeId}`)).statusCode).toBe(404)
  })

  it('changes need the version; fixed fields cannot change', async () => {
    const url = `/api/v1/masters/programmes/${programmeId}`
    const patch = (headers: object, payload: object) => app.inject({ method: 'PATCH', url, headers: { cookie: registrar, ...headers }, payload })
    expect((await patch({}, { name: 'Renamed BA' })).statusCode).toBe(428)
    expect((await patch({ 'if-match': '1' }, { code: 'NEW' })).statusCode).toBe(400)
    const ok = await patch({ 'if-match': '1' }, { name: 'Renamed BA' })
    expect(ok.statusCode).toBe(200)
    expect(ok.json().version).toBe(2)
    expect((await patch({ 'if-match': '1' }, { name: 'Stale' })).statusCode).toBe(409)
  })

  it('lists page with a cursor, filter and search', async () => {
    for (const c of ['TST-R1', 'TST-R2', 'TST-R3']) {
      await post(registrar, 'rooms', { code: c, name: `Room ${c}`, type: 'classroom', capacity: 40 })
    }
    const first = (await get(registrar, '/api/v1/masters/rooms?q=TST-R&page_size=2')).json()
    expect(first.items.map((r: { code: string }) => r.code)).toEqual(['TST-R1', 'TST-R2'])
    const second = (await get(registrar, `/api/v1/masters/rooms?q=TST-R&page_size=2&cursor=${first.next_cursor}`)).json()
    expect(second.items.map((r: { code: string }) => r.code)).toEqual(['TST-R3'])
    expect(second.next_cursor).toBeNull()
    expect((await get(registrar, '/api/v1/masters/rooms?colour=red')).json().error.code).toBe('UNKNOWN_FILTER')
  })

  it('the summary lists each kind with a count and what this person may do', async () => {
    const res = (await get(admissions, '/api/v1/masters')).json()
    const rooms = res.items.find((i: { path: string }) => i.path === 'rooms')
    expect(rooms.count).toBeGreaterThanOrEqual(3)
    expect(rooms.can_manage).toBe(false)
  })
})

describe('CSV import, all or nothing (PRD §5.1)', () => {
  const upload = (cookie: string, path: string, csv: string, dry_run = false) =>
    app.inject({ method: 'POST', url: `/api/v1/masters/${path}/import`, headers: { cookie, 'idempotency-key': randomUUID() }, payload: { csv, dry_run } })

  it('offers a template with the expected columns', async () => {
    const res = await get(registrar, '/api/v1/masters/rooms/template')
    expect(res.headers['content-type']).toContain('text/csv')
    expect(res.body.split('\r\n')[0]).toBe('code,name,type,capacity,equipment,building,bookable')
  })

  it('reports every bad row with its line and saves nothing', async () => {
    const csv = [
      'code,name,type,capacity,equipment,bookable',
      'CSV-1,Good room,classroom,40,projector,yes',
      'CSV-2,Bad capacity,classroom,forty,,yes',
      'CSV-3,Bad type,kitchen,10,,maybe',
      'TST-R1,Already exists,classroom,10,,no',
    ].join('\n')
    const res = await upload(registrar, 'rooms', csv)
    expect(res.statusCode).toBe(422)
    const err = res.json().error
    expect(err.code).toBe('BAD_ROWS')
    expect(err.rows.map((r: { line: number }) => r.line)).toEqual([3, 4, 4, 5])
    expect(err.fields[0].name).toBe('row 3 · capacity')
    expect(err.rows[2]).toEqual({ line: 4, field: 'type', problem: '"kitchen" should be one of: classroom, laboratory, hall, auditorium, office' })
    const list = (await get(registrar, '/api/v1/masters/rooms?q=CSV-')).json()
    expect(list.items).toHaveLength(0)
  })

  it('a dry run checks everything, including database rules, then saves nothing', async () => {
    const csv = 'code,name,type,capacity,equipment\nCSV-L1,Lab one,laboratory,30,computers;projector\n'
    const dry = await upload(registrar, 'rooms', csv, true)
    expect(dry.statusCode).toBe(200)
    expect(dry.json()).toMatchObject({ dry_run: true, rows: 1, created: 1 })
    expect((await get(registrar, '/api/v1/masters/rooms?q=CSV-L1')).json().items).toHaveLength(0)

    const real = await upload(registrar, 'rooms', csv)
    expect(real.statusCode).toBe(201)
    const room = (await get(registrar, '/api/v1/masters/rooms?q=CSV-L1')).json().items[0]
    expect(room.equipment).toEqual(['computers', 'projector'])
  })

  it('turns readable codes into links and names the column when one is missing', async () => {
    const csv = 'programme_code,intake_code,code,capacity\nTST-BA,2027-07,A,60\nTST-BA,2031-01,B,40\n'
    const res = await upload(registrar, 'sections', csv)
    expect(res.statusCode).toBe(422)
    expect(res.json().error.rows).toEqual([{ line: 3, field: 'programme_code + intake_code', problem: 'no intake "TST-BA 2031-01"' }])
  })

  it('refuses unknown columns and needs the manage permission', async () => {
    expect((await upload(registrar, 'rooms', 'code,colour\nX,red\n')).json().error.code).toBe('UNKNOWN_COLUMN')
    expect((await upload(admissions, 'rooms', 'code\nX\n')).statusCode).toBe(403)
  })
})
