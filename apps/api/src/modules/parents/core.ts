import type { Db } from '../../db/pool.js'
import { afterQuietHours, istParts, now } from '../../lib/clock.js'
import { unprocessable } from '../../lib/errors.js'
import { enqueue } from '../../lib/jobs.js'
import { mask, sendMail } from '../../lib/mail.js'

export const TOPICS = ['timetable', 'fees', 'attendance', 'general'] as const
export type Topic = (typeof TOPICS)[number]
export const OFFICE: Record<string, string> = { fees: 'Accounts office', timetable: 'Timetable office', attendance: 'Registrar office', general: 'Admissions office' }

export type Audience = { section_ids?: string[]; application_ids?: string[] }
export type Recipient = {
  application_id: string
  student: string
  section: string | null
  link_id: string | null
  guardian_id: string | null
  guardian: string | null
  email: string | null
  language: 'en' | 'hi'
  send: boolean
  status: 'queued' | 'skipped_consent' | 'skipped_unverified' | 'skipped_blocked' | 'skipped_no_contact' | 'skipped_adult'
  reason: string | null
}

const REASON = {
  skipped_blocked: 'Contact blocked after a wrong-number report',
  skipped_unverified: 'Guardian link not verified',
  skipped_consent: (topic: string) => `Has not agreed to ${topic} messages`,
  skipped_adult: 'Student is 18 or older and has not chosen to share',
  skipped_no_contact: 'No verified email address',
}

/** Is the student 18 on this date (§6.3 G)? */
export const isAdult = (dob: string, on: Date) => {
  const d = new Date(`${dob}T00:00:00Z`)
  const eighteen = new Date(Date.UTC(d.getUTCFullYear() + 18, d.getUTCMonth(), d.getUTCDate()))
  return eighteen.getTime() <= new Date(`${istParts(on).date}T00:00:00Z`).getTime()
}

/** The latest consent per (link, topic). Default is no (§6.3 G). */
export async function consents(db: Db, linkIds: string[]) {
  const rows = (
    await db.query(`SELECT DISTINCT ON (link_id, topic) link_id, topic, granted FROM guardian_consent WHERE link_id = ANY($1) ORDER BY link_id, topic, id DESC`, [linkIds])
  ).rows
  const out = new Map<string, Record<string, boolean>>()
  for (const r of rows) out.set(r.link_id, { ...(out.get(r.link_id) ?? {}), [r.topic]: r.granted })
  return out
}

/**
 * Who receives a notice about these students, and why the others do not
 * (§6.3 F2): students, then guardians; then link, contact, consent and age.
 */
export async function recipients(db: Db, topic: string, audience: Audience): Promise<Recipient[]> {
  const students = (
    await db.query(
      `SELECT a.id AS application_id, coalesce(st.full_name, a.full_name) AS student, to_char(a.date_of_birth, 'YYYY-MM-DD') AS dob, coalesce(s.code, p.code) AS section
         FROM application a JOIN programme p ON p.id = a.programme_id LEFT JOIN student st ON st.application_id = a.id AND st.status = 'active'
         LEFT JOIN section s ON s.id = coalesce(st.section_id, (SELECT h.section_id FROM seat_hold h WHERE h.application_id = a.id ORDER BY h.created_at DESC LIMIT 1))
        WHERE (st.section_id = ANY($1) OR a.id = ANY($2))
        ORDER BY coalesce(st.full_name, a.full_name)`,
      [audience.section_ids ?? [], audience.application_ids ?? []],
    )
  ).rows
  const links = (
    await db.query(
      `SELECT l.id, l.application_id, l.status, l.adult_share, g.id AS guardian_id, g.full_name, g.email, g.email_verified, g.language, g.status AS guardian_status
         FROM guardian_link l JOIN guardian g ON g.id = l.guardian_id WHERE l.application_id = ANY($1) AND l.status <> 'revoked' ORDER BY g.full_name`,
      [students.map((s) => s.application_id)],
    )
  ).rows
  const given = await consents(db, links.map((l) => l.id))
  const today = now()
  const out: Recipient[] = []
  for (const s of students) {
    const mine = links.filter((l) => l.application_id === s.application_id)
    if (!mine.length) {
      out.push({ ...s, link_id: null, guardian_id: null, guardian: null, email: null, language: 'en', send: false, status: 'skipped_no_contact', reason: 'No guardian on record' })
      continue
    }
    for (const l of mine) {
      const base = { application_id: s.application_id, student: s.student, section: s.section, link_id: l.id, guardian_id: l.guardian_id, guardian: l.full_name, email: l.email, language: l.language }
      const skip = (status: Recipient['status'], reason: string) => out.push({ ...base, send: false, status, reason })
      if (l.guardian_status === 'blocked') skip('skipped_blocked', REASON.skipped_blocked)
      else if (l.status !== 'verified') skip('skipped_unverified', REASON.skipped_unverified)
      else if (!given.get(l.id)?.[topic]) skip('skipped_consent', REASON.skipped_consent(topic))
      else if (isAdult(s.dob, today) && !l.adult_share) skip('skipped_adult', REASON.skipped_adult)
      else if (!l.email || !l.email_verified) skip('skipped_no_contact', REASON.skipped_no_contact)
      else out.push({ ...base, send: true, status: 'queued', reason: null })
    }
  }
  return out
}

export async function template(db: Db, code: string, language: string) {
  return (
    await db.query(
      `SELECT code, template_version, language, topic, subject, body FROM notice_template WHERE code = $1 AND language = $2 AND status = 'approved' ORDER BY template_version DESC LIMIT 1`,
      [code, language],
    )
  ).rows[0] as { code: string; template_version: number; language: string; topic: string; subject: string; body: string } | undefined
}

/** Fills {placeholders}. Text with an empty placeholder cannot be sent (§6.3 J). */
export function render(text: string, vars: Record<string, string | number | null | undefined>) {
  const missing: string[] = []
  const out = text.replace(/\{(\w+)\}/g, (_, k) => {
    const v = vars[k]
    if (v === undefined || v === null || String(v).trim() === '') {
      missing.push(k)
      return `{${k}}`
    }
    return String(v)
  })
  return { text: out, missing }
}

export async function preview(db: Db, n: { topic: string; template_code: string; audience: Audience; vars: Record<string, string>; urgency: string }) {
  const rs = await recipients(db, n.topic, n.audience)
  const send = rs.filter((r) => r.send)
  const samples: Record<string, { subject: string; body: string; to: string; missing: string[] }> = {}
  for (const lang of ['hi', 'en'] as const) {
    const t = await template(db, n.template_code, lang)
    const r = send.find((x) => x.language === lang) ?? rs[0]
    if (!t || !r) continue
    const vars = { ...n.vars, student: r.student, section: r.section ?? '', guardian: r.guardian ?? '' }
    const subject = render(t.subject, vars)
    const body = render(t.body, vars)
    samples[lang] = { subject: subject.text, body: body.text, to: r.guardian ?? '', missing: [...new Set([...subject.missing, ...body.missing])] }
  }
  const notSent = rs.filter((r) => !r.send)
  const byReason: Record<string, number> = {}
  for (const r of notSent) byReason[r.reason!] = (byReason[r.reason!] ?? 0) + 1
  return {
    students: new Set(rs.map((r) => r.application_id)).size,
    to_send: send.length,
    not_sent: notSent.length,
    by_language: { hi: send.filter((r) => r.language === 'hi').length, en: send.filter((r) => r.language === 'en').length },
    by_reason: byReason,
    excluded: notSent.map((r) => ({ student: r.student, guardian: r.guardian, status: r.status, reason: r.reason })),
    samples,
    // Messages to more than 100 people, and urgent ones, need a second person (§6.3 E, F5).
    needs_approval: send.length > 100 || n.urgency === 'urgent',
    missing: [...new Set(Object.values(samples).flatMap((s) => s.missing))],
  }
}

/** Creates the deliveries and hands them to the worker (§6.3 F6). */
export async function dispatch(db: Db, noticeId: string) {
  const n = (await db.query(`SELECT * FROM notice WHERE id = $1`, [noticeId])).rows[0]
  const rs = await recipients(db, n.topic, n.audience)
  let queued = 0
  for (const r of rs) {
    let subject: string | null = null
    let body: string | null = null
    if (r.send) {
      const t = await template(db, n.template_code, r.language)
      if (!t) throw unprocessable('NO_TEMPLATE', `Template ${n.template_code} has no approved ${r.language === 'hi' ? 'Hindi' : 'English'} text.`, [{ name: 'template_code', problem: 'missing language' }])
      const vars = { ...n.vars, student: r.student, section: r.section ?? '', guardian: r.guardian ?? '' }
      const s = render(t.subject, vars)
      const b = render(t.body, vars)
      if (s.missing.length || b.missing.length) throw unprocessable('EMPTY_PLACEHOLDER', `Fill in ${[...s.missing, ...b.missing].join(', ')} before sending.`, [{ name: 'vars', problem: 'empty placeholder' }])
      subject = s.text
      body = b.text
      queued++
    }
    await db.query(
      `INSERT INTO delivery (notice_id, link_id, guardian_id, application_id, channel, language, status, reason, to_masked, subject, body, send_after) VALUES ($1, $2, $3, $4, 'email', $5, $6, $7, $8, $9, $10, $11)`,
      [noticeId, r.link_id, r.guardian_id, r.application_id, r.language, r.status, r.reason, r.email ? mask(r.email) : null, subject, body, now()],
    )
  }
  await db.query(`UPDATE notice SET status = 'sending', sent_at = now(), version = version + 1 WHERE id = $1`, [noticeId])
  await refreshCounts(db, noticeId)
  if (queued) await enqueue(db, 'notice.deliver', { notice_id: noticeId })
  return { queued, skipped: rs.length - queued }
}

export async function refreshCounts(db: Db, noticeId: string) {
  const rows = (await db.query(`SELECT status, count(*)::int AS n FROM delivery WHERE notice_id = $1 GROUP BY status`, [noticeId])).rows
  const counts = Object.fromEntries(rows.map((r) => [r.status, r.n]))
  const open = (counts.queued ?? 0) + (counts.delayed ?? 0)
  await db.query(`UPDATE notice SET counts = $2, status = CASE WHEN status = 'sending' AND $3 = 0 THEN 'sent' ELSE status END WHERE id = $1`, [noticeId, JSON.stringify(counts), open])
  return counts
}

/**
 * The worker sends in small groups (§6.3 F6). Just before each message
 * leaves, consent, link and contact are checked again (AC2); quiet hours and
 * the weekly limit apply to normal messages; a provider failure keeps the
 * message in the portal and retries ("Email delayed").
 */
export async function deliverBatch(db: Db, noticeId: string, size = 20) {
  const n = (await db.query(`SELECT id, topic, urgency, approved_by FROM notice WHERE id = $1`, [noticeId])).rows[0]
  const t = now()
  const batch = (
    await db.query(
      `SELECT d.*, g.email, g.email_verified, g.status AS guardian_status, l.status AS link_status
         FROM delivery d JOIN guardian g ON g.id = d.guardian_id JOIN guardian_link l ON l.id = d.link_id
        WHERE d.notice_id = $1 AND d.status IN ('queued', 'delayed') AND d.send_after <= $2
        ORDER BY d.created_at LIMIT $3 FOR UPDATE OF d SKIP LOCKED`,
      [noticeId, t, size],
    )
  ).rows
  const given = await consents(db, batch.map((d) => d.link_id))
  const urgent = n.urgency === 'urgent' && n.approved_by
  let sent = 0
  for (const d of batch) {
    const set = (status: string, reason: string | null, extra = '') =>
      db.query(`UPDATE delivery SET status = $2, reason = $3, version = version + 1${extra} WHERE id = $1`, [d.id, status, reason])
    if (d.guardian_status === 'blocked') await set('skipped_blocked', REASON.skipped_blocked)
    else if (d.link_status !== 'verified') await set('skipped_unverified', REASON.skipped_unverified)
    else if (!given.get(d.link_id)?.[n.topic]) await set('skipped_consent', `Consent withdrawn before sending`)
    else if (!urgent && afterQuietHours(t).getTime() !== t.getTime()) {
      await db.query(`UPDATE delivery SET send_after = $2, reason = 'Quiet hours: leaves at 08:00' WHERE id = $1`, [d.id, afterQuietHours(t)])
    } else {
      const week = (await db.query(`SELECT count(*)::int AS n FROM delivery x JOIN notice y ON y.id = x.notice_id WHERE x.guardian_id = $1 AND x.status = 'sent' AND y.urgency = 'normal' AND x.sent_at > $2::timestamptz - interval '7 days'`, [d.guardian_id, t])).rows[0].n
      if (!urgent && week >= 3) await set('held_for_summary', 'Fourth normal message this week: kept for the weekly summary and shown in the portal')
      else {
        try {
          await sendMail({ to: d.email, subject: d.subject, text: d.body })
          await db.query(`UPDATE delivery SET status = 'sent', sent_at = $2, attempts = attempts + 1, reason = NULL, version = version + 1 WHERE id = $1`, [d.id, t])
          sent++
        } catch (e) {
          const attempts = d.attempts + 1
          await db.query(`UPDATE delivery SET status = $2, attempts = $3, reason = $4, send_after = $5::timestamptz + interval '5 minutes', version = version + 1 WHERE id = $1`, [
            d.id,
            attempts >= 5 ? 'failed' : 'delayed',
            attempts,
            `Email delayed: ${(e as Error).message}. The message is in the portal.`,
            t,
          ])
        }
      }
    }
  }
  const counts = await refreshCounts(db, noticeId)
  const next = (await db.query(`SELECT min(send_after) AS at FROM delivery WHERE notice_id = $1 AND status IN ('queued', 'delayed')`, [noticeId])).rows[0].at
  if (next) await enqueue(db, 'notice.deliver', { notice_id: noticeId }, { runAfter: new Date(Math.max(new Date(next).getTime(), Date.now())) })
  return { sent, counts }
}
