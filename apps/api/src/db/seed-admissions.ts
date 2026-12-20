import type pg from 'pg'
import { putFile } from '../lib/storage.js'
import { feePlan } from '../modules/fees/plan.js'

/**
 * Admissions for the case study (PRD §3.2, §6.1 D): Section B has 40 seats,
 * 33 enrolled and 4 offers waiting, so 3 are free. Riya Verma's application
 * APP-2026-0187 waits for her re-uploaded transfer certificate to be checked.
 * Runs once: skipped when APP-2026-0187 exists.
 */

/** A one-page PDF with a few lines of text, standing in for a scanned document. */
export function samplePdf(title: string, lines: string[]) {
  const esc = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`)
  const text = [
    'BT /F1 20 Tf 60 760 Td',
    `(${esc(title)}) Tj`,
    '/F1 12 Tf',
    ...lines.flatMap((l) => ['0 -24 Td', `(${esc(l)}) Tj`]),
    'ET',
    '0.85 0.6 0.1 RG 4 w 40 40 515 762 re S',
  ].join('\n')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out))
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = Buffer.byteLength(out)
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out)
}

const FIRST = ['Aarav', 'Ishita', 'Kabir', 'Ananya', 'Vivaan', 'Diya', 'Arnav', 'Meera', 'Reyansh', 'Saanvi', 'Aditya', 'Kavya', 'Yash', 'Nisha', 'Rohan', 'Pooja', 'Harsh', 'Sneha', 'Tanmay', 'Ritika', 'Manav', 'Simran', 'Kunal', 'Aditi', 'Parth', 'Neha', 'Siddharth', 'Tanvi', 'Om', 'Jiya', 'Dev', 'Khushi', 'Lakshya', 'Prachi', 'Ved', 'Muskan', 'Sahil', 'Anushka', 'Nikhil', 'Bhavna']
const LAST = ['Sharma', 'Patel', 'Joshi', 'Malviya', 'Rathore', 'Tiwari', 'Chouhan', 'Dubey', 'Jain', 'Solanki', 'Pandey', 'Yadav', 'Mishra', 'Agrawal', 'Thakur']
const CITIES = [['Indore', '452001'], ['Dewas', '455001'], ['Ujjain', '456001'], ['Mhow', '453441'], ['Pithampur', '454775']]
const KINDS = ['class_12_marksheet', 'photo', 'identity', 'transfer_certificate']

export async function seedAdmissions(db: pg.PoolClient, orgId: string) {
  const user = async (email: string) => (await db.query('SELECT id FROM app_user WHERE organization_id = $1 AND email = $2', [orgId, email])).rows[0].id as string
  const as = (actor: string) => db.query(`SELECT set_config('app.organization_id', $1, true), set_config('app.actor_id', $2, true)`, [orgId, actor])
  if ((await db.query(`SELECT 1 FROM application WHERE organization_id = $1 AND application_no = 'APP-2026-0187'`, [orgId])).rowCount) return false

  const ritu = await user('ritu@malwainstitute.example')
  const alok = await user('alok@malwainstitute.example')
  await as(ritu)
  const dca = (await db.query(`SELECT id FROM programme WHERE code = 'DCA'`)).rows[0].id
  const intake = (await db.query(`SELECT id FROM intake WHERE programme_id = $1 AND code = '2027-01'`, [dca])).rows[0].id
  const sec = Object.fromEntries((await db.query(`SELECT code, id FROM section WHERE intake_id = $1`, [intake])).rows.map((r) => [r.code, r.id]))
  const fs = (await db.query(`SELECT id FROM fee_structure WHERE programme_id = $1 AND intake_id = $2 AND status = 'approved'`, [dca, intake])).rows[0].id
  const heads = (await db.query(`SELECT code, name, amount_paise, refundable FROM fee_head WHERE fee_structure_id = $1 ORDER BY position`, [fs])).rows
  const rules = (await db.query(`SELECT seq, percent, due_kind, to_char(due_on, 'YYYY-MM-DD') AS due_on FROM instalment_rule WHERE fee_structure_id = $1 ORDER BY seq`, [fs])).rows

  // One stored file per kind, shared by the background applicants.
  const files: Record<string, Awaited<ReturnType<typeof putFile>>> = {}
  for (const k of KINDS) files[k] = await putFile(samplePdf(k.replace(/_/g, ' ').toUpperCase(), ['Sample document for the demo.']))

  let n = 100
  let mob = 9826100000
  const make = async (o: {
    name?: string
    no?: string
    status: string
    daysAgo: number
    percent?: number
    docs?: Record<string, 'verified' | 'uploaded' | 'returned'>
    recommended?: boolean
    reason?: string
    dob?: string
  }) => {
    const i = mob - 9826100000
    const name = o.name ?? `${FIRST[i % FIRST.length]} ${LAST[(i * 7) % LAST.length]}`
    // Numbers from the PRD (0139, 0171, 0187) are kept for their people.
    if (!o.no) do n++
    while ([139, 171, 187].includes(n))
    const no = o.no ?? `APP-2026-${String(n).padStart(4, '0')}`
    const [city, pin] = CITIES[i % CITIES.length]
    const dob = o.dob ?? `${2006 + (i % 3)}-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 27) + 1).padStart(2, '0')}`
    const elig = o.percent !== undefined && ['eligible', 'offered', 'accepted', 'enrolled'].includes(o.status)
      ? JSON.stringify({ outcome: 'eligible', checked_at: new Date().toISOString(), rules_found: 2, results: [{ kind: 'min_class_12_percent', required: 50, actual: o.percent, passed: true, source: 'Devi Ahilya University ordinance 14, clause 3 (2026)', explanation: `Class 12: ${o.percent}%, minimum 50%.` }] })
      : null
    const a = (
      await db.query(
        `INSERT INTO application (application_no, programme_id, intake_id, full_name, date_of_birth, mobile, address, class_12_percent, guardian, status, status_changed_at, owner_id, eligibility, recommended_by, recommended_at, decision_reason, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now() - make_interval(days => $11), $12, $13, $14, $15, $16, now() - make_interval(days => $11 + 4)) RETURNING id`,
        [no, dca, intake, name, dob, `+91${mob++}`, JSON.stringify({ line1: `${10 + i} Main Road`, city, state: 'Madhya Pradesh', pin_code: pin }), o.percent ?? null,
          JSON.stringify({ full_name: `${LAST[(i * 7) % LAST.length]} family`, relation: 'father', mobile: `+91${mob++}` }),
          o.status, o.daysAgo, ritu, elig, o.recommended ? ritu : null, o.recommended ? new Date() : null, o.reason ?? null],
      )
    ).rows[0].id
    for (const [kind, status] of Object.entries(o.docs ?? {})) {
      const f = files[kind]
      await db.query(
        `INSERT INTO application_document (application_id, kind, file_key, sha256, mime, size_bytes, original_name, status, fields, verified_by, verified_at, return_reason)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [a, kind, f.key, f.sha256, f.mime, f.size, `${kind}.pdf`, status, kind === 'class_12_marksheet' && status === 'verified' ? JSON.stringify({ percent: o.percent }) : null,
          status === 'verified' ? ritu : null, status === 'verified' ? new Date() : null, status === 'returned' ? 'The scan is blurred. Please upload a clear photo of the whole page.' : null],
      )
    }
    return { id: a, no }
  }
  const allVerified = Object.fromEntries(KINDS.map((k) => [k, 'verified' as const]))

  const offer = async (appId: string, section: string, days: number) => {
    const reply = new Date(Date.now() + days * 86_400_000)
    await db.query(`INSERT INTO seat_hold (section_id, application_id, expires_at) VALUES ($1, $2, $3)`, [sec[section], appId, reply])
    const p = feePlan({ heads, instalments: rules, scholarships: [], admissionDate: new Date(reply.getTime() + 330 * 60_000).toISOString().slice(0, 10) })
    const fp = (await db.query(`INSERT INTO fee_plan (application_id, fee_structure_id, total_paise, scholarship_paise, payable_paise, refundable_paise) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [appId, fs, p.total_paise, p.scholarship_paise, p.payable_paise, p.refundable_paise])).rows[0].id
    for (const ins of p.instalments) await db.query(`INSERT INTO fee_plan_instalment (fee_plan_id, seq, due_on, amount_paise) VALUES ($1, $2, $3, $4)`, [fp, ins.seq, ins.due, ins.amount_paise])
    return fp
  }

  // 33 enrolled in DCA-B: STU-27-0001 to STU-27-0033. Riya will be STU-27-0034.
  for (let s = 1; s <= 33; s++) {
    const a = await make({ status: 'enrolled', daysAgo: 20 + (s % 9), percent: 55 + ((s * 7) % 40), docs: allVerified })
    const fp = await offer(a.id, 'DCA-B', -10)
    await db.query(`UPDATE seat_hold SET status = 'used', expires_at = now() - interval '10 days' WHERE application_id = $1`, [a.id])
    await db.query(`UPDATE fee_plan_instalment SET paid_paise = amount_paise WHERE fee_plan_id = $1 AND seq = 1`, [fp])
    const app = (await db.query(`SELECT full_name, to_char(date_of_birth, 'YYYY-MM-DD') AS dob FROM application WHERE id = $1`, [a.id])).rows[0]
    await db.query(
      `INSERT INTO student (student_no, application_id, full_name, date_of_birth, programme_id, intake_id, section_id, enrolled_at) VALUES ($1, $2, $3, $4, $5, $6, $7, now() - interval '15 days')`,
      [`STU-27-${String(s).padStart(4, '0')}`, a.id, app.full_name, app.dob, dca, intake, sec['DCA-B']],
    )
  }
  await db.query(`INSERT INTO number_counter (organization_id, name, value) VALUES ($1, 'student:27', 33)`, [orgId])

  // Four offers waiting in DCA-B, and a few in DCA-A.
  for (let o = 0; o < 4; o++) {
    const a = await make({ status: 'offered', daysAgo: 1 + o, percent: 62 + o * 5, docs: allVerified, recommended: true })
    await offer(a.id, 'DCA-B', 2 + o)
  }
  for (let o = 0; o < 3; o++) {
    const a = await make({ status: 'offered', daysAgo: 2, percent: 70 + o, docs: allVerified, recommended: true })
    await offer(a.id, 'DCA-A', 3)
  }
  // Rahul Verma accepted; his payment is one of the candidates in Phase 4 (PRD §3.3).
  const rahul = await make({ name: 'Rahul Verma', no: 'APP-2026-0171', status: 'accepted', daysAgo: 3, percent: 66.2, docs: allVerified, recommended: true, dob: '2007-11-02' })
  await offer(rahul.id, 'DCA-A', 4)

  // The rest of the board.
  await make({ name: 'Deepak M.', no: 'APP-2026-0139', status: 'in_review', daysAgo: 5, docs: { class_12_marksheet: 'verified', photo: 'verified', identity: 'verified', transfer_certificate: 'returned' }, percent: 58 })
  for (let k = 0; k < 3; k++) await make({ status: 'eligible', daysAgo: k, percent: 60 + k * 9, docs: allVerified, recommended: k > 0 })
  for (let k = 0; k < 4; k++) await make({ status: 'in_review', daysAgo: 1 + k, docs: { class_12_marksheet: 'uploaded', photo: 'verified', identity: k % 2 ? 'uploaded' : 'verified', transfer_certificate: 'uploaded' } })
  for (let k = 0; k < 4; k++) await make({ status: 'submitted', daysAgo: k, docs: Object.fromEntries(KINDS.slice(0, 2 + (k % 3)).map((d) => [d, 'uploaded' as const])) })
  for (let k = 0; k < 3; k++) await make({ status: 'draft', daysAgo: k, docs: k ? { photo: 'uploaded' } : {} })
  await make({ status: 'not_eligible', daysAgo: 6, percent: 43.5, docs: allVerified, reason: 'Class 12 result 43.5% is below the 50% minimum.' })
  await make({ status: 'withdrawn', daysAgo: 8, reason: 'Joined another college' })

  // Riya Verma (PRD §3.2): mark sheet, photo and identity verified; the blurred
  // transfer certificate was returned and she uploaded a clearer one on Tuesday.
  await db.query(`INSERT INTO number_counter (organization_id, name, value) VALUES ($1, 'application:2026', 200)`, [orgId])
  const riya = (
    await db.query(
      `INSERT INTO application (application_no, programme_id, intake_id, full_name, date_of_birth, mobile, address, class_12_percent, identity_last4, guardian, status, status_changed_at, owner_id, created_at)
       VALUES ('APP-2026-0187', $1, $2, 'Riya Verma', '2008-03-14', '+919826012310', $3, 71.4, '4821', $4, 'in_review', now() - interval '1 day', $5, now() - interval '2 days') RETURNING id`,
      [dca, intake, JSON.stringify({ line1: '12 Example Nagar', city: 'Indore', state: 'Madhya Pradesh', pin_code: '452001' }), JSON.stringify({ full_name: 'Sanjay Kumar Verma', relation: 'father', mobile: '+919826012311' }), ritu],
    )
  ).rows[0].id
  const riyaFiles = {
    class_12_marksheet: samplePdf('MP Board of Secondary Education', ['Higher Secondary (Class 12) Examination 2026', 'Name: RIYA VERMA', 'Roll number: 226 4418 093', 'Result: PASS    Percentage: 71.4%']),
    photo: samplePdf('Passport photo', ['Riya Verma']),
    identity: samplePdf('Identity document', ['Name: Riya Verma', 'Number: XXXX XXXX 4821']),
    transfer_certificate: samplePdf('Transfer certificate', ['Govt. Girls Higher Secondary School, Indore', 'This is to certify that Riya Verma ...', 'Date of leaving: 30 April 2026']),
  }
  for (const [kind, buf] of Object.entries(riyaFiles)) {
    const f = await putFile(buf)
    if (kind === 'transfer_certificate') {
      const blurred = await putFile(samplePdf('Transfer certificate', ['(blurred scan)']))
      await db.query(
        `INSERT INTO application_document (application_id, kind, file_key, sha256, mime, size_bytes, original_name, status, return_reason, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'tc_photo.pdf', 'replaced', 'The scan is blurred. Please upload a clear photo of the whole page.', now() - interval '2 days')`,
        [riya, kind, blurred.key, blurred.sha256, blurred.mime, blurred.size],
      )
    }
    const verified = kind !== 'transfer_certificate'
    await db.query(
      `INSERT INTO application_document (application_id, kind, file_key, sha256, mime, size_bytes, original_name, status, suggested, fields, verified_by, verified_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [riya, kind, f.key, f.sha256, f.mime, f.size, `${kind}.pdf`, verified ? 'verified' : 'uploaded',
        kind === 'class_12_marksheet' ? JSON.stringify({ name_on_document: 'Riya Verma', percent: 71.4 }) : null,
        kind === 'class_12_marksheet' ? JSON.stringify({ name_on_document: 'Riya Verma', percent: 71.4 }) : null,
        verified ? ritu : null, verified ? new Date() : null],
    )
  }
  await db.query(
    `INSERT INTO enquiry (full_name, mobile, date_of_birth, programme_id, source, owner_id, status, application_id, created_at) VALUES ('Riya Verma', '+919826012310', '2008-03-14', $1, 'form', $2, 'converted', $3, now() - interval '2 days')`,
    [dca, ritu, riya],
  )
  // A few open enquiries to call back.
  for (const [name, m, src, d] of [['Farhan Qureshi', '+919893012345', 'phone', 0], ['Pallavi Rao', '+919893054321', 'walk_in', 1], ['Ankit Soni', '+919893011111', 'form', -1]] as const) {
    await db.query(`INSERT INTO enquiry (full_name, mobile, programme_id, source, owner_id, next_contact_on) VALUES ($1, $2, $3, $4, $5, (now() AT TIME ZONE 'Asia/Kolkata')::date + $6::int)`, [name, m, dca, src, ritu, d])
  }
  await as(alok)
  return true
}
