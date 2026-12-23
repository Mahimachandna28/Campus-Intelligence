import type pg from 'pg'
import { istAt, istDate, priorityFor, targetsFor } from '../modules/campus/core.js'

/** The next weekday (Monday to Friday) after today, in India. */
export function nextWeekday(from = new Date()) {
  const d = new Date(`${istDate(from)}T00:00:00Z`)
  do d.setUTCDate(d.getUTCDate() + 1)
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6)
  return d.toISOString().slice(0, 10)
}

/**
 * Campus Admin for the case study (PRD §6.5 D). On the next weekday the
 * Electronics department has the Seminar Hall until 14:00, so the hall is
 * blocked until 14:15; Vikram's request from 14:00 is refused with two ways out.
 * Runs once: skipped when technicians exist.
 */
export async function seedCampus(db: pg.PoolClient, orgId: string) {
  if ((await db.query(`SELECT 1 FROM technician WHERE organization_id = $1 LIMIT 1`, [orgId])).rowCount) return false
  const user = async (email: string) => (await db.query(`SELECT id FROM app_user WHERE organization_id = $1 AND email = $2`, [orgId, email])).rows[0].id as string
  const sunita = await user('sunita@malwainstitute.example')
  const neha = await user('neha@malwainstitute.example')
  const arjun = await user('arjun@malwainstitute.example')
  const riya = await user('riya@student.example')
  const as = (id: string) => db.query(`SELECT set_config('app.organization_id', $1, true), set_config('app.actor_id', $2, true), set_config('app.request_id', 'seed', true)`, [orgId, id])
  await as(sunita)
  const room = async (code: string) => (await db.query(`SELECT id FROM room WHERE code = $1`, [code])).rows[0].id as string

  for (const [name, trade, available] of [
    ['Ramesh Yadav', 'electrical', true],
    ['Salim Khan', 'plumbing', true],
    ['Deepak Joshi', 'it_av', true],
    ['Kavita More', 'cleaning', true],
    ['Harish Patil', 'carpentry', false],
  ] as const) {
    await db.query(`INSERT INTO technician (full_name, trade, available) VALUES ($1, $2, $3)`, [name, trade, available])
  }

  const day = nextWeekday()
  const book = async (who: string, code: string, from: string, to: string, attendees: number, purpose: string, status: string) => {
    await as(who)
    const ends = istAt(day, to)
    await db.query(
      `INSERT INTO room_booking (room_id, starts_at, ends_at, blocked_until, attendees, purpose, status) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [await room(code), istAt(day, from), ends, new Date(ends.getTime() + 15 * 60_000), attendees, purpose, status],
    )
  }
  await book(sunita, 'SEM-HALL', '11:00', '14:00', 100, 'Electronics department: industry talk', 'confirmed')
  await book(neha, 'AUD', '09:30', '11:30', 160, 'Computer Applications orientation for the January intake', 'requested')

  // Requests: a projector fault being worked on, a leak nobody has picked up yet, and Riya's solved one.
  const request = async (who: string, no: number, category: string, code: string | null, location: string, text: string, hoursAgo: number, status: string, tech: string | null) => {
    await as(who)
    const created = new Date(Date.now() - hoursAgo * 3600_000)
    const rule = priorityFor(category, text)
    const t = targetsFor(rule.priority, created)
    const id = (
      await db.query(
        `INSERT INTO service_request (request_no, category, room_id, location, description, priority, priority_reason, emergency, respond_by, resolve_by, status, technician_id, first_response_at, resolved_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, (SELECT id FROM technician WHERE full_name = $12), CASE WHEN $12::text IS NULL THEN NULL ELSE $13::timestamptz + interval '40 minutes' END,
                 CASE WHEN $11 = 'resolved' THEN $13::timestamptz + interval '20 hours' END, $13) RETURNING id`,
        [`SR-2026-${String(no).padStart(4, '0')}`, category, code ? await room(code) : null, location, text, rule.priority, rule.reason, rule.emergency, t.respond_by, t.resolve_by, status, tech, created],
      )
    ).rows[0].id
    await db.query(`INSERT INTO request_event (request_id, kind, note, to_status, created_at) VALUES ($1, 'received', $2, 'received', $3)`, [id, `${rule.priority}: ${rule.reason}`, created])
    if (tech) {
      await as(sunita)
      await db.query(`INSERT INTO request_event (request_id, kind, note, from_status, to_status, created_at) VALUES ($1, 'assigned', $2, 'received', 'assigned', $3::timestamptz + interval '40 minutes')`, [id, `Assigned to ${tech}`, created])
    }
    if (status === 'in_progress') await db.query(`INSERT INTO request_event (request_id, kind, from_status, to_status, created_at) VALUES ($1, 'in_progress', 'assigned', 'in_progress', $2::timestamptz + interval '2 hours')`, [id, created])
    if (status === 'resolved') await db.query(`INSERT INTO request_event (request_id, kind, note, from_status, to_status, created_at) VALUES ($1, 'resolved', 'Replaced the fan regulator.', 'assigned', 'resolved', $2::timestamptz + interval '20 hours')`, [id, created])
  }
  await request(arjun, 1, 'it_av', 'CR-201', 'Classroom 201', 'The projector in Room 201 shows no picture from the laptop.', 26, 'in_progress', 'Deepak Joshi')
  await request(neha, 2, 'plumbing', null, 'Annexe washroom, first floor', 'Tap leaking continuously, water on the floor.', 5, 'received', null)
  await request(riya, 3, 'electrical', 'LAB-2', 'Lab 2', 'The ceiling fan near the window makes a loud noise.', 30, 'resolved', 'Ramesh Yadav')
  await db.query(`INSERT INTO number_counter (organization_id, name, value) VALUES ($1, 'service_request', 3) ON CONFLICT (organization_id, name) DO UPDATE SET value = 3`, [orgId])
  return day
}
