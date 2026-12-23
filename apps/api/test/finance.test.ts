import { randomInt } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { ownerPool } from '../src/db/pool.js'
import { DEMO_PASSWORD } from '../src/db/seed.js'
import { hashPassword } from '../src/lib/password.js'
import { ACCOUNTS, FINANCE_HEAD, REGISTRAR, signIn, testApp } from './helpers.js'

let app: FastifyInstance
let farida: string
let head: string
let org: string
let account: string
beforeAll(async () => {
  app = await testApp()
  farida = (await signIn(app, ACCOUNTS)).cookie
  head = (await signIn(app, FINANCE_HEAD)).cookie
  org = (await ownerPool.query(`SELECT id FROM organization WHERE slug = 'malwa'`)).rows[0].id
  account = (await app.inject({ method: 'GET', url: '/api/v1/bank-accounts', headers: { cookie: farida } })).json().items[0].id
})
afterAll(() => app.close())

const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
const day = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
const ref = (p: string) => `${p}${randomInt(1e9, 9e9)}`
const get = (url: string, cookie = farida) => app.inject({ method: 'GET', url, headers: { cookie } })
const post = (url: string, payload: object, cookie = farida, extra: Record<string, string> = {}) => app.inject({ method: 'POST', url, headers: { cookie, ...extra }, payload })
const key = () => `t-${randomInt(1e9, 9e9)}`

/**
 * A student of our own, enrolled with the first instalment paid, so tests
 * can pay instalments 2 and 3 without enrolling anyone new.
 */
async function student(name: string, guardian: string) {
  const c = await ownerPool.connect()
  try {
    await c.query('BEGIN')
    const { rows: [p] } = await c.query(`SELECT p.id AS programme, i.id AS intake, s.id AS section, f.id AS fs FROM programme p JOIN intake i ON i.programme_id = p.id JOIN section s ON s.intake_id = i.id AND s.code = 'DCA-A' JOIN fee_structure f ON f.programme_id = p.id AND f.intake_id = i.id AND f.status = 'approved' WHERE p.organization_id = $1 AND p.code = 'DCA'`, [org])
    const no = `APP-2026-${randomInt(5000, 9999)}`
    const a = (
      await c.query(
        `INSERT INTO application (organization_id, application_no, programme_id, intake_id, full_name, date_of_birth, mobile, address, guardian, status)
         VALUES ($1, $2, $3, $4, $5, '2007-01-01', $6, '{"line1":"1 Road","city":"Indore","state":"MP","pin_code":"452001"}', $7, 'enrolled') RETURNING id`,
        [org, no, p.programme, p.intake, name, `+9198${randomInt(10000000, 99999999)}`, JSON.stringify({ full_name: guardian, relation: 'father', mobile: '+919800000000' })],
      )
    ).rows[0].id
    const fp = (await c.query(`INSERT INTO fee_plan (organization_id, application_id, fee_structure_id, total_paise, payable_paise) VALUES ($1, $2, $3, 5720000, 5720000) RETURNING id`, [org, a, p.fs])).rows[0].id
    const ins: string[] = []
    for (const [seq, due, amt, paid] of [[1, day(-30), 2860000, 2860000], [2, day(3), 1430000, 0], [3, day(90), 1430000, 0]] as const) {
      ins.push((await c.query(`INSERT INTO fee_plan_instalment (organization_id, fee_plan_id, seq, due_on, amount_paise, paid_paise) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [org, fp, seq, due, amt, paid])).rows[0].id)
    }
    await c.query(`INSERT INTO student (organization_id, student_no, application_id, full_name, date_of_birth, programme_id, intake_id, section_id) VALUES ($1, $2, $3, $4, '2007-01-01', $5, $6, $7)`, [
      org, `STU-99-${randomInt(1000, 9999)}`, a, name, p.programme, p.intake, p.section,
    ])
    await c.query('COMMIT')
    return { no, id: a, instalments: ins }
  } finally {
    c.release()
  }
}

function csv(lines: [string, string, string, string, string][]) {
  return ['date,narration,reference,debit,credit', ...lines.map((l) => l.map((v) => (/[,"]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(','))].join('\r\n')
}

/** POST /bank-statements as multipart: account and balances first, then the file. */
function upload(text: string, opening: string, closing: string, cookie = farida) {
  const b = '----ci' + randomInt(1e9, 9e9)
  const field = (n: string, v: string) => `--${b}\r\nContent-Disposition: form-data; name="${n}"\r\n\r\n${v}\r\n`
  const body = field('bank_account_id', account) + field('opening_balance', opening) + field('closing_balance', closing) + `--${b}\r\nContent-Disposition: form-data; name="file"; filename="statement.csv"\r\nContent-Type: text/csv\r\n\r\n${text}\r\n--${b}--\r\n`
  return app.inject({ method: 'POST', url: '/api/v1/bank-statements', headers: { cookie, 'content-type': `multipart/form-data; boundary=${b}` }, payload: body })
}

describe('statement import (PRD §6.4 F3–F7, I)', () => {
  it('T-20: refuses a file whose totals do not add up, and imports nothing (TOTAL_MISMATCH)', async () => {
    const r1 = ref('TM')
    const res = await upload(csv([[today, 'UPI-SOMEONE', r1, '', '1200.00']]), '10000.00', '12400.00')
    expect(res.statusCode).toBe(422)
    expect(res.json().error).toMatchObject({ code: 'TOTAL_MISMATCH', difference_paise: -120000, message: 'Statement total differs by ₹1,200. Nothing was imported.' })
    expect((await ownerPool.query(`SELECT 1 FROM payment WHERE bank_reference = $1`, [r1])).rowCount).toBe(0)
  })

  it('names every bad row and imports nothing (BAD_ROW)', async () => {
    const r = ref('BR')
    const res = await upload(csv([[day(2), 'FUTURE', r, '', '10'], ['2026-13-40', 'X', ref('BR'), '', '10'], [today, 'DUP', r, '', '10'], [today, 'BOTH', ref('BR'), '5', '5']]), '0', '35')
    expect(res.statusCode).toBe(422)
    const rows = res.json().error.rows.map((x: { line: number; problem: string }) => `${x.line}: ${x.problem}`)
    expect(rows).toEqual(expect.arrayContaining([expect.stringMatching(/^2: date: .* is in the future/), '3: date: use YYYY-MM-DD', expect.stringMatching(/^4: reference .* is also on row 2/), '5: give either a debit or a credit']))
  })

  it('needs the account and balances before the file, and the payment.import permission', async () => {
    expect((await upload(csv([[today, 'X', ref('P'), '', '1']]), 'ten', '11')).statusCode).toBe(400)
    expect((await upload(csv([[today, 'X', ref('P'), '', '1']]), '0', '1', head)).statusCode).toBe(403)
  })

  it('matches by reference, queues the rest, and the same file a second time adds nothing (T-06, AC3)', async () => {
    const s = await student('Aisha Qureshi', 'Imran Qureshi')
    const lines: [string, string, string, string, string][] = [
      [day(-1), `NEFT-IMRAN QURESHI-${s.no} 2ND INST`, ref('AU'), '', '14,300.00'],
      [day(-1), 'CASH DEP DEWAS BR', ref('CQ'), '', '777.00'],
      [day(-1), 'BANK CHARGES', ref('CH'), '59.00', ''],
    ]
    const text = csv(lines)
    const res = await upload(text, '1000.00', '16018.00')
    expect(res.statusCode).toBe(201)
    const out = res.json()
    expect(out).toMatchObject({ lines: 3, debits: 1, new: 2, already_known: 0, matched: 1, in_queue: 1, formula: 'match-1.2' })
    expect(out.automatic[0]).toMatchObject({ application_no: s.no, why: 'reference found' })
    expect(out.automatic[0].receipt_no).toMatch(/^RCT-\d{4}-\d{4}$/)

    // The cash line waits; once an instalment of exactly ₹777 exists, the next import shows her as its best.
    const cash = (await get(`/api/v1/payments?q=${lines[1][2]}`)).json().items[0]
    expect(cash.best_score ?? 0).toBeLessThan(40)
    await ownerPool.query(`UPDATE fee_plan_instalment SET amount_paise = paid_paise + 77700 WHERE id = $1`, [s.instalments[2]])
    await upload(csv([[day(-1), 'BANK CHARGES', ref('CH'), '1.00', '']]), '100.00', '99.00')
    expect((await get(`/api/v1/payments?q=${lines[1][2]}`)).json().items[0]).toMatchObject({ best_application_no: s.no, best_score: 40, version: cash.version })
    await ownerPool.query(`UPDATE fee_plan_instalment SET amount_paise = 1430000 WHERE id = $1`, [s.instalments[2]])

    const again = (await upload(text, '1000.00', '16018.00')).json()
    expect(again).toMatchObject({ lines: 3, new: 0, already_known: 2, matched: 0, in_queue: 0 })

    const ledger = (await get(`/api/v1/ledgers/${s.no}`)).json()
    expect(ledger.instalments.map((i: { outstanding_paise: number }) => i.outstanding_paise)).toEqual([0, 0, 1430000])
    expect(ledger.entries.at(-1)).toMatchObject({ how: 'rule', seq: 2, amount_paise: 1430000, score: 100 })
    const pdf = await get(`/api/v1/receipts/${out.automatic[0].receipt_no}/pdf`)
    expect(pdf.headers['content-type']).toBe('application/pdf')
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-')
  })
})

describe('matching by a person (PRD §6.4 F8, §12.4)', () => {
  async function queued(amount: string, narration: string) {
    const r = ref('Q')
    const rupees = Number(amount)
    const res = await upload(csv([[today, narration, r, '', amount]]), '0', String(rupees))
    expect(res.json().in_queue).toBe(1)
    return (await get(`/api/v1/payments?status=queued&q=${r}`)).json().items[0]
  }

  it('splits a payment: an instalment, and the rest as credit that can be refunded with two people (AC5)', async () => {
    const s = await student('Farah Siddiqui', 'Javed Siddiqui')
    const p = await queued('15000', 'UPI-JAVED S-COLLEGE')
    const cands = (await get(`/api/v1/payments/${p.id}/candidates?q=Siddiqui`)).json()
    expect(cands.candidates[0]).toMatchObject({ application_no: s.no, reasons: { reference: 0 } })

    const tooMuch = await post(`/api/v1/payments/${p.id}/allocations`, { allocations: [{ instalment_id: s.instalments[1], amount: 14400 }] }, farida, { 'idempotency-key': key() })
    expect(tooMuch.json().error.code).toBe('OVER_DUE')
    const paidAlready = await post(`/api/v1/payments/${p.id}/allocations`, { allocations: [{ instalment_id: s.instalments[0], amount: 100 }] }, farida, { 'idempotency-key': key() })
    expect([paidAlready.statusCode, paidAlready.json().error.code]).toEqual([409, 'INSTALMENT_PAID'])
    expect((await post(`/api/v1/payments/${p.id}/allocations`, { allocations: [{ instalment_id: s.instalments[1], amount: 14300 }] }, head, { 'idempotency-key': key() })).statusCode).toBe(403)

    const k = key()
    const body = { allocations: [{ instalment_id: s.instalments[1], amount: 14300 }], note: 'Guardian confirmed on the phone' }
    const ok = await post(`/api/v1/payments/${p.id}/allocations`, body, farida, { 'idempotency-key': k })
    expect(ok.statusCode).toBe(201)
    expect(ok.json()).toMatchObject({ status: 'receipted', credit_paise: 70000, receipts: [{ application_no: s.no, amount_paise: 1500000 }] })
    const replay = await post(`/api/v1/payments/${p.id}/allocations`, body, farida, { 'idempotency-key': k })
    expect(replay.headers['idempotent-replayed']).toBe('true')
    const twice = await post(`/api/v1/payments/${p.id}/allocations`, body, farida, { 'idempotency-key': key() })
    expect([twice.statusCode, twice.json().error.code]).toEqual([409, 'ALREADY_MATCHED'])
    expect((await get(`/api/v1/ledgers/${s.no}`)).json().totals.credit_paise).toBe(70000)

    expect((await post('/api/v1/refunds', { application_no: s.no, amount: 800, reason: 'Paid ₹700 too much' }, farida, { 'idempotency-key': key() })).json().error.code).toBe('MORE_THAN_CREDIT')
    const refund = (await post('/api/v1/refunds', { application_no: s.no, amount: 700, reason: 'Paid ₹700 too much' }, farida, { 'idempotency-key': key() })).json()
    expect(refund).toMatchObject({ kind: 'refund', status: 'pending', route: 'original' })

    // The accounts officer cannot approve; nor can someone holding both roles approve their own request.
    const decide = (cookie: string, version = refund.version) =>
      app.inject({ method: 'POST', url: `/api/v1/finance-requests/${refund.id}/decision`, headers: { cookie, 'if-match': String(version) }, payload: { decision: 'approve' } })
    expect((await decide(farida)).statusCode).toBe(403)
    const both = await dualRoleUser()
    const own = (await post('/api/v1/waivers', { instalment_id: s.instalments[2], amount: 1, reason: 'Testing two people' }, both, { 'idempotency-key': key() })).json()
    const self = await app.inject({ method: 'POST', url: `/api/v1/finance-requests/${own.id}/decision`, headers: { cookie: both, 'if-match': String(own.version) }, payload: { decision: 'approve' } })
    expect([self.statusCode, self.json().error.code]).toEqual([403, 'SAME_PERSON'])
    expect((await ownerPool.query(`SELECT 1 FROM audit_event WHERE action = 'waiver.self_approval_refused' AND object_id = $1`, [own.id])).rowCount).toBe(1)

    const done = (await decide(head)).json()
    expect(done).toMatchObject({ status: 'approved', decided_by: 'Rakesh Jain', effect: { credit_after_paise: 0 } })
    expect((await get(`/api/v1/ledgers/${s.no}`)).json().totals.credit_paise).toBe(0)
  })

  it('T-21: a payment of 28,600 cannot be split into 28,600 and 100 (422 OVER_ALLOCATED)', async () => {
    const s = await student('Ishita Rathore', 'Mahesh Rathore')
    const p = await queued('28600', 'UPI-MAHESH R-COLLEGE')
    await ownerPool.query(`UPDATE fee_plan_instalment SET paid_paise = 0 WHERE id = $1`, [s.instalments[0]])
    const r = await post(`/api/v1/payments/${p.id}/allocations`, { allocations: [{ instalment_id: s.instalments[0], amount: 28600 }, { instalment_id: s.instalments[1], amount: 100 }] }, farida, { 'idempotency-key': key() })
    expect([r.statusCode, r.json().error.code, r.json().error.allocated_paise]).toEqual([422, 'OVER_ALLOCATED', 2870000])
    expect((await ownerPool.query(`SELECT count(*)::int AS n FROM payment_allocation WHERE payment_id = $1`, [p.id])).rows[0].n).toBe(0)
  })

  it('T-07: a person cannot approve their own refund: 403 and an audit event', async () => {
    const s = await student('Tanvi Bhatt', 'Kiran Bhatt')
    const p = await queued('15000', 'UPI-KIRAN B-COLLEGE')
    const ok = await post(`/api/v1/payments/${p.id}/allocations`, { allocations: [{ instalment_id: s.instalments[1], amount: 14300 }] }, farida, { 'idempotency-key': key() })
    expect(ok.statusCode).toBe(201)
    const both = await dualRoleUser()
    const own = (await post('/api/v1/refunds', { application_no: s.no, amount: 700, reason: 'Paid ₹700 too much' }, both, { 'idempotency-key': key() })).json()
    const r = await app.inject({ method: 'POST', url: `/api/v1/finance-requests/${own.id}/decision`, headers: { cookie: both, 'if-match': String(own.version) }, payload: { decision: 'approve' } })
    expect([r.statusCode, r.json().error.code]).toEqual([403, 'SAME_PERSON'])
    expect((await ownerPool.query(`SELECT 1 FROM audit_event WHERE action = 'refund.self_approval_refused' AND object_id = $1`, [own.id])).rowCount).toBe(1)
    expect((await ownerPool.query(`SELECT status FROM finance_request WHERE id = $1`, [own.id])).rows[0].status).toBe('pending')
  })

  it('"Not a fee" takes a line out of the queue, and it can come back', async () => {
    const p = await queued('4500', 'NEFT-SHREE GANESH CATERERS-REFUND')
    const nf = await app.inject({ method: 'POST', url: `/api/v1/payments/${p.id}/not-fee`, headers: { cookie: farida, 'if-match': String(p.version) }, payload: { reason: 'Caterer returned the deposit' } })
    expect(nf.json()).toMatchObject({ status: 'not_fee', not_fee_reason: 'Caterer returned the deposit' })
    const back = await app.inject({ method: 'POST', url: `/api/v1/payments/${p.id}/requeue`, headers: { cookie: farida, 'if-match': String(nf.json().version) } })
    expect(back.json().status).toBe('queued')
    const note = await post(`/api/v1/payments/${p.id}/notes`, { text: 'Asked the canteen manager' })
    expect(note.json().notes[0]).toMatchObject({ text: 'Asked the canteen manager', by: 'Farida Sheikh' })
  })
})

describe('corrections (PRD §6.4 G, I)', () => {
  it('a wrong match is reversed with new entries: the instalment reopens, the receipt is cancelled, nothing is deleted', async () => {
    const s = await student('Zoya Ansari', 'Salim Ansari')
    const r = ref('WM')
    const res = (await upload(csv([[today, `UPI-SALIM ANSARI-${s.no}`, r, '', '14300']]), '0', '14300')).json()
    expect(res.matched).toBe(1)
    const p = (await get(`/api/v1/payments?q=${r}`)).json().items[0]
    const req = (await post(`/api/v1/payments/${p.id}/reversal-requests`, { kind: 'wrong_match', reason: 'Same name, different family' }, farida, { 'idempotency-key': key() })).json()
    const d = await app.inject({ method: 'POST', url: `/api/v1/finance-requests/${req.id}/decision`, headers: { cookie: head, 'if-match': String(req.version) }, payload: { decision: 'approve', note: 'Checked the bank slip' } })
    expect(d.json()).toMatchObject({ status: 'approved', effect: { status: 'queued', reversed_entries: 1 } })
    const detail = (await get(`/api/v1/payments/${p.id}`)).json()
    expect(detail.status).toBe('queued')
    expect(detail.allocations.map((x: { amount_paise: number; how: string }) => [x.amount_paise, x.how])).toEqual([[1430000, 'rule'], [-1430000, 'reversal']])
    expect(detail.receipts[0].status).toBe('cancelled')
    expect((await get(`/api/v1/ledgers/${s.no}`)).json().instalments[1].outstanding_paise).toBe(1430000)
    // Append-only at the database: the app role cannot change or remove an entry.
    const priv = (await ownerPool.query(`SELECT has_table_privilege('campus_app', 'payment_allocation', 'UPDATE') AS u, has_table_privilege('campus_app', 'payment_allocation', 'DELETE') AS d`)).rows[0]
    expect(priv).toEqual({ u: false, d: false })
  })

  it('a returned cheque reopens the instalment and the payment is marked returned', async () => {
    const s = await student('Ira Kapoor', 'Vinod Kapoor')
    const r = ref('RC')
    await upload(csv([[today, `CHQ DEP VINOD KAPOOR ${s.no}`, r, '', '14300']]), '0', '14300')
    const p = (await get(`/api/v1/payments?q=${r}`)).json().items[0]
    const req = (await post(`/api/v1/payments/${p.id}/reversal-requests`, { kind: 'returned', reason: 'Cheque returned: insufficient funds' }, farida, { 'idempotency-key': key() })).json()
    await app.inject({ method: 'POST', url: `/api/v1/finance-requests/${req.id}/decision`, headers: { cookie: head, 'if-match': String(req.version) }, payload: { decision: 'approve' } })
    expect((await get(`/api/v1/payments/${p.id}`)).json().status).toBe('returned')
    expect((await ownerPool.query(`SELECT payload FROM outbox_event WHERE type = 'payment_reversed' AND aggregate_id = $1`, [p.id])).rows[0].payload.kind).toBe('returned')
  })

  it('a waiver lowers the instalment once the finance head approves; a rejected one changes nothing', async () => {
    const s = await student('Noor Khan', 'Asif Khan')
    const w = (await post('/api/v1/waivers', { instalment_id: s.instalments[2], amount: 2300, reason: 'Hardship: father lost his job' }, farida, { 'idempotency-key': key() })).json()
    expect((await post('/api/v1/waivers', { instalment_id: s.instalments[2], amount: 14300, reason: 'Everything' }, farida, { 'idempotency-key': key() })).json().error.code).toBe('WHOLE_INSTALMENT')
    const ap = await app.inject({ method: 'POST', url: `/api/v1/finance-requests/${w.id}/decision`, headers: { cookie: head, 'if-match': String(w.version) }, payload: { decision: 'approve' } })
    expect(ap.json()).toMatchObject({ status: 'approved' })
    const l = (await get(`/api/v1/ledgers/${s.no}`)).json()
    expect(l.instalments[2].amount_paise).toBe(1200000)
    expect(l.plan.payable_paise).toBe(5720000 - 230000)
    const w2 = (await post('/api/v1/waivers', { instalment_id: s.instalments[1], amount: 100, reason: 'Not justified' }, farida, { 'idempotency-key': key() })).json()
    const rej = await app.inject({ method: 'POST', url: `/api/v1/finance-requests/${w2.id}/decision`, headers: { cookie: head, 'if-match': String(w2.version) }, payload: { decision: 'reject', note: 'No documents' } })
    expect(rej.json().status).toBe('rejected')
    expect((await get(`/api/v1/ledgers/${s.no}`)).json().instalments[1].amount_paise).toBe(1430000)
  })

  it('the database refuses allocations above the payment even if the code forgot', async () => {
    const r = ref('DB')
    await upload(csv([[today, 'X', r, '', '10']]), '0', '10')
    const p = (await ownerPool.query(`SELECT id FROM payment WHERE bank_reference = $1`, [r])).rows[0]
    const a = (await ownerPool.query(`SELECT id FROM application WHERE application_no = 'APP-2026-0171'`)).rows[0]
    await expect(ownerPool.query(`INSERT INTO payment_allocation (organization_id, payment_id, application_id, amount_paise, how, approved_by) SELECT $1, $2, $3, 1001, 'person', id FROM app_user WHERE email = $4`, [org, p.id, a.id, ACCOUNTS])).rejects.toThrow(/more than the payment/)
  })
})

describe('reports and access', () => {
  it('collection summary and journal for the finance head; the registrar sees the summary but not the queue', async () => {
    const r = (await get('/api/v1/reports/collection', head)).json()
    expect(r.received.paise).toBeGreaterThan(0)
    expect(r.unmatched.count).toBeGreaterThan(0)
    expect(Object.keys(r.unmatched.by_age)).toEqual(['0-2', '3-7', '8-30', '31+'])
    const j = await get('/api/v1/reports/journal.csv', head)
    expect(j.body.split(/\r?\n/)[0]).toBe('date,voucher,bank_reference,debit_account,credit_account,amount,entry,instalment')
    expect(j.body).toContain('Bank: State Bank of India ****4471')
    const reg = (await signIn(app, REGISTRAR)).cookie
    expect((await get('/api/v1/reports/collection', reg)).statusCode).toBe(200)
    expect((await get('/api/v1/payments', reg)).statusCode).toBe(403)
    expect((await get('/api/v1/payments?status=queued', head)).statusCode).toBe(200)
  })
})

async function dualRoleUser() {
  const email = `both${randomInt(1e6, 9e6)}@malwainstitute.example`
  await ownerPool.query(`INSERT INTO app_user (organization_id, email, full_name, roles, password_hash, status) VALUES ($1, $2, 'Two Hats', '{accounts_officer,finance_head}', $3, 'active')`, [org, email, await hashPassword(DEMO_PASSWORD)])
  return (await signIn(app, email)).cookie
}
