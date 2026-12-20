import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { ACCOUNTS, REGISTRAR, signIn, testApp } from './helpers.js'

// The seeded master data reproduces the PRD case study (§3, T-02).
let app: FastifyInstance
let registrar: string
beforeAll(async () => {
  app = await testApp()
  registrar = (await signIn(app, REGISTRAR)).cookie
})
afterAll(() => app.close())
const get = (url: string, cookie = registrar) => app.inject({ method: 'GET', url, headers: { cookie } }).then((r) => r.json())

describe('seeded case study: DCA January 2027', () => {
  it('Riya’s fee plan from the approved structure and MERIT-10', async () => {
    const accounts = (await signIn(app, ACCOUNTS)).cookie
    const dca = (await get('/api/v1/masters/programmes?q=DCA')).items.find((p: { code: string }) => p.code === 'DCA')
    const fs = (await get(`/api/v1/fee-structures?programme_id=${dca.id}&status=approved`, accounts)).items[0]
    expect(fs.total_paise / 100).toBe(62000)
    const plan = await get(`/api/v1/fee-structures/${fs.id}/plan?admission_date=2026-12-12&scholarship_code=MERIT-10`, accounts)
    expect(plan.payable_paise / 100).toBe(57200)
    expect(plan.instalments.map((i: { due: string; amount_paise: number }) => [i.due, i.amount_paise / 100])).toEqual([
      ['2026-12-12', 28600],
      ['2027-04-01', 14300],
      ['2027-07-01', 14300],
    ])
  })

  it('Lab 2 has 30 seats, and the Database laboratory is a 2-hour lab block', async () => {
    const lab2 = (await get('/api/v1/masters/rooms?q=LAB-2')).items[0]
    expect([lab2.name, lab2.capacity, lab2.type]).toEqual(['Lab 2', 30, 'laboratory'])
    const dbl = (await get('/api/v1/masters/courses?q=DCA-DBL')).items[0]
    expect([dbl.hours_per_week, dbl.block_hours, dbl.room_type]).toEqual([2, 2, 'laboratory'])
  })

  it('Kulkarni and Arjun may teach the Database laboratory; Leena may not', async () => {
    const dbl = (await get('/api/v1/masters/courses?q=DCA-DBL')).items[0]
    const quals = (await get(`/api/v1/masters/teacher-qualifications?course_id=${dbl.id}`)).items
    const teachers = (await get('/api/v1/masters/teachers')).items
    const names = quals.map((q: { teacher_id: string }) => teachers.find((t: { id: string }) => t.id === q.teacher_id).full_name).sort()
    expect(names).toEqual(['Arjun Rao', 'Dr. Neha Kulkarni'])
  })

  it('a 5-day week of 6 slots', async () => {
    expect((await get('/api/v1/masters/time-slots?page_size=100')).items.filter((s: { day: number }) => s.day <= 5)).toHaveLength(30)
  })
})
