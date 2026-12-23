import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Db } from '../../db/pool.js'
import { withTx } from '../../db/tx.js'
import { audit } from '../../lib/audit.js'
import { now } from '../../lib/clock.js'
import { toCsv } from '../../lib/csv.js'
import { conflict, forbidden, notFound, unprocessable } from '../../lib/errors.js'
import { idempotent } from '../../lib/idempotency.js'
import { mask } from '../../lib/mail.js'
import { ifMatch } from '../../lib/versioning.js'
import { consents, dispatch, isAdult, OFFICE, preview, TOPICS, type Audience } from './core.js'
import { review } from '../../ai/gateway.js'
import { OFFICES } from '../../ai/prompts.js'
import { enqueue } from '../../lib/jobs.js'

const Id = z.object({ id: z.string().uuid() })
const No = z.object({ no: z.string().regex(/^APP-\d{4}-\d{4}$/) })
const NoticeBody = z
  .object({
    topic: z.enum(TOPICS),
    template_code: z.string().regex(/^[A-Z0-9-]{2,30}$/),
    title: z.string().trim().min(3).max(160),
    urgency: z.enum(['normal', 'urgent']).default('normal'),
    audience: z.object({ section_ids: z.array(z.string().uuid()).max(50).optional(), application_nos: z.array(z.string().regex(/^APP-\d{4}-\d{4}$/)).max(500).optional() }).strict(),
    vars: z.record(z.string().regex(/^\w{1,30}$/), z.string().max(300)).default({}),
  })
  .strict()

async function audienceOf(db: Db, a: z.infer<typeof NoticeBody>['audience']): Promise<Audience> {
  const ids = a.application_nos?.length ? (await db.query(`SELECT id FROM application WHERE application_no = ANY($1)`, [a.application_nos])).rows.map((r) => r.id) : []
  if (!a.section_ids?.length && !ids.length) throw unprocessable('INVALID', 'Choose at least one section or student.', [{ name: 'audience', problem: 'empty' }])
  return { section_ids: a.section_ids ?? [], application_ids: ids }
}

/** The signed-in guardian, and the children they may see. */
export async function me(db: Db) {
  const g = (await db.query(`SELECT id, full_name, language, email FROM guardian WHERE user_id = current_actor()`)).rows[0]
  if (!g) throw notFound('No guardian record is linked to this sign-in.')
  return g as { id: string; full_name: string; language: string; email: string }
}
/** A child this guardian is linked to and verified for, or 404 (AC3): never "forbidden", which would confirm the student exists. */
export async function child(db: Db, guardianId: string, no: string) {
  const c = (
    await db.query(
      `SELECT a.id AS application_id, a.application_no AS no, coalesce(st.full_name, a.full_name) AS name, to_char(a.date_of_birth, 'YYYY-MM-DD') AS dob,
              s.id AS section_id, s.code AS section, p.name AS programme, l.id AS link_id, l.adult_share
         FROM guardian_link l JOIN application a ON a.id = l.application_id JOIN programme p ON p.id = a.programme_id
         LEFT JOIN student st ON st.application_id = a.id AND st.status = 'active'
         LEFT JOIN section s ON s.id = coalesce(st.section_id, (SELECT h.section_id FROM seat_hold h WHERE h.application_id = a.id ORDER BY h.created_at DESC LIMIT 1))
        WHERE l.guardian_id = $1 AND l.status = 'verified' AND a.application_no = $2`,
      [guardianId, no],
    )
  ).rows[0]
  if (!c) throw notFound('No such student.')
  if (isAdult(c.dob, now()) && !c.adult_share) throw notFound('No such student.')
  return c
}

export async function parentRoutes(app: FastifyInstance) {
  // ---------- Office side ----------
  app.get('/api/v1/guardians', { config: { access: 'guardian_contact.read' } }, async (req) => {
    const q = z.object({ q: z.string().trim().max(80).optional(), status: z.enum(['unverified', 'verified']).optional() }).parse(req.query)
    return withTx(req.ctx(), async (db) => {
      const rows = (
        await db.query(
          `SELECT l.id AS link_id, l.status, l.relation, l.version, g.id AS guardian_id, g.full_name, g.email, g.mobile, g.language, g.status AS guardian_status,
                  a.application_no, coalesce(st.full_name, a.full_name) AS student, s.code AS section
             FROM guardian_link l JOIN guardian g ON g.id = l.guardian_id JOIN application a ON a.id = l.application_id
             LEFT JOIN student st ON st.application_id = a.id LEFT JOIN section s ON s.id = st.section_id
            WHERE l.status <> 'revoked' AND ($1::text IS NULL OR g.full_name ILIKE '%' || $1 || '%' OR a.full_name ILIKE '%' || $1 || '%' OR a.application_no = $1)
              AND ($2::text IS NULL OR l.status = $2)
            ORDER BY s.code NULLS LAST, student LIMIT 200`,
          [q.q ?? null, q.status ?? null],
        )
      ).rows
      const given = await consents(db, rows.map((r) => r.link_id))
      // Contacts are masked on screen (§6.3 H); the office sees them in full only on the student's record.
      return { items: rows.map((r) => ({ ...r, email: r.email ? mask(r.email) : null, mobile: r.mobile ? `${String(r.mobile).slice(0, 3)}••••${String(r.mobile).slice(-3)}` : null, topics: given.get(r.link_id) ?? {} })) }
    })
  })

  app.post('/api/v1/guardian-links/:id/verify', { config: { access: 'guardian.manage' } }, async (req) => {
    const { id } = Id.parse(req.params)
    const seen = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const l = (await db.query(`UPDATE guardian_link SET status = 'verified', verified_by = current_actor(), verified_at = now(), version = version + 1 WHERE id = $1 AND version = $2 RETURNING id, version`, [id, seen])).rows[0]
      if (!l) throw conflict('VERSION_CONFLICT', 'This link changed. Reload it.')
      await audit(db, 'guardian_link.verify', { type: 'guardian_link', id })
      return { ...l, message: 'Guardian link verified' }
    })
  })

  /** Wrong number reported: one click stops every message and creates a task to verify it (§6.3 I). */
  app.post('/api/v1/guardians/:id/block', { config: { access: 'guardian.manage' } }, async (req) => {
    const { id } = Id.parse(req.params)
    const body = z.object({ reason: z.string().trim().min(3).max(300) }).strict().parse(req.body)
    return withTx(req.ctx(), async (db) => {
      const g = (await db.query(`UPDATE guardian SET status = 'blocked', blocked_reason = $2, version = version + 1 WHERE id = $1 RETURNING full_name`, [id, body.reason])).rows[0]
      if (!g) throw notFound('No such guardian.')
      await db.query(`INSERT INTO conversation (guardian_id, kind, subject, office, due_at) VALUES ($1, 'verify_contact', $2, 'Admissions office', now() + interval '2 days')`, [id, `Verify the contact of ${g.full_name}: ${body.reason}`])
      await audit(db, 'guardian.block', { type: 'guardian', id }, { after: { reason: body.reason } })
      return { message: `Messages to ${g.full_name} stopped. A task to verify the contact is with the Admissions office.` }
    })
  })

  /** Step 2 of compose: the sections a notice can be about, with their size. */
  app.get('/api/v1/notices/audiences', { config: { access: 'notice.send' } }, async (req) =>
    withTx(req.ctx(), async (db) => ({
      sections: (
        await db.query(
          `SELECT s.id, s.code, p.code AS programme, i.code AS intake, (SELECT count(*) FROM student st WHERE st.section_id = s.id AND st.status = 'active')::int AS students
             FROM section s JOIN intake i ON i.id = s.intake_id JOIN programme p ON p.id = i.programme_id ORDER BY i.starts_on DESC, s.code`,
        )
      ).rows,
    })),
  )

  app.get('/api/v1/notice-templates', { config: { access: 'notice.send' } }, async (req) =>
    withTx(req.ctx(), async (db) => ({
      items: (await db.query(`SELECT code, template_version, language, topic, subject, body FROM notice_template WHERE status = 'approved' ORDER BY code, language`)).rows,
    })),
  )

  /** Step 4 of compose: who receives it, who does not and why (§6.3 F3, AC1). Nothing is sent. */
  app.post('/api/v1/notices/preview', { config: { access: 'notice.send' } }, async (req) => {
    const body = NoticeBody.parse(req.body)
    return withTx(req.ctx(), async (db) => preview(db, { ...body, audience: await audienceOf(db, body.audience) }))
  })

  app.post('/api/v1/notices', { config: { access: 'notice.send' } }, async (req, reply) => {
    const body = NoticeBody.parse(req.body)
    return idempotent(req, reply, async (db) => {
      const audience = await audienceOf(db, body.audience)
      const p = await preview(db, { ...body, audience })
      if (!Object.keys(p.samples).length) throw unprocessable('NO_TEMPLATE', `No approved text for ${body.template_code}.`, [{ name: 'template_code', problem: 'not approved' }])
      const n = (
        await db.query(`INSERT INTO notice (topic, template_code, template_version, urgency, title, audience, vars, source) VALUES ($1, $2, 1, $3, $4, $5, $6, 'office') RETURNING id, version`, [
          body.topic,
          body.template_code,
          body.urgency,
          body.title,
          JSON.stringify(audience),
          JSON.stringify(body.vars),
        ])
      ).rows[0]
      await audit(db, 'notice.draft', { type: 'notice', id: n.id }, { after: { title: body.title, to_send: p.to_send } })
      return { status: 201, body: { id: n.id, version: n.version, preview: p } }
    })
  })

  app.get('/api/v1/notices', { config: { access: 'notice.send' } }, async (req) =>
    withTx(req.ctx(), async (db) => ({
      items: (
        await db.query(
          `SELECT n.id, n.title, n.topic, n.urgency, n.status, n.counts, n.source, n.created_at, n.sent_at, n.version, u.full_name AS sent_by FROM notice n LEFT JOIN app_user u ON u.id = n.sent_by ORDER BY n.created_at DESC LIMIT 100`,
        )
      ).rows,
    })),
  )

  app.get('/api/v1/notices/:id', { config: { access: 'notice.send' } }, async (req) => {
    const { id } = Id.parse(req.params)
    return withTx(req.ctx(), async (db) => {
      const n = (await db.query(`SELECT * FROM notice WHERE id = $1`, [id])).rows[0]
      if (!n) throw notFound('No such notice.')
      if (n.status === 'draft' || n.status === 'needs_approval') return { notice: n, preview: await preview(db, n), deliveries: [] }
      const deliveries = (
        await db.query(
          `SELECT d.id, d.status, d.reason, d.language, d.to_masked, d.sent_at, d.attempts, g.full_name AS guardian, coalesce(st.full_name, a.full_name) AS student
             FROM delivery d JOIN application a ON a.id = d.application_id LEFT JOIN student st ON st.application_id = a.id LEFT JOIN guardian g ON g.id = d.guardian_id
            WHERE d.notice_id = $1 ORDER BY d.status, student`,
          [id],
        )
      ).rows
      return { notice: n, preview: null, deliveries }
    })
  })

  /** Delivery report with masked contacts (§6.3 H). */
  app.get('/api/v1/notices/:id/report.csv', { config: { access: 'notice.send' } }, async (req, reply) => {
    const { id } = Id.parse(req.params)
    const rows = await withTx(req.ctx(), async (db) => {
      await audit(db, 'export.notice_report', { type: 'notice', id })
      return (
        await db.query(
          `SELECT coalesce(st.full_name, a.full_name) AS student, coalesce(g.full_name, '') AS guardian, coalesce(d.to_masked, '') AS contact, d.language, d.status, coalesce(d.reason, '') AS reason, coalesce(to_char(d.sent_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI'), '') AS sent_at
             FROM delivery d JOIN application a ON a.id = d.application_id LEFT JOIN student st ON st.application_id = a.id LEFT JOIN guardian g ON g.id = d.guardian_id
            WHERE d.notice_id = $1 ORDER BY student`,
          [id],
        )
      ).rows
    })
    return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="delivery-report.csv"').send(toCsv(['student', 'guardian', 'contact', 'language', 'status', 'reason', 'sent_at'], rows))
  })

  /** Send: more than 100 people, or urgent, waits for the registrar (§6.3 F5). */
  app.post('/api/v1/notices/:id/send', { config: { access: 'notice.send' } }, async (req) => {
    const { id } = Id.parse(req.params)
    const seen = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const n = (await db.query(`SELECT * FROM notice WHERE id = $1 FOR UPDATE`, [id])).rows[0]
      if (!n) throw notFound('No such notice.')
      if (n.version !== seen) throw conflict('VERSION_CONFLICT', 'This notice changed. Reload it.', { current_version: n.version })
      if (n.status !== 'draft') throw conflict('WRONG_STATUS', `This notice is ${n.status.replace('_', ' ')}.`)
      const p = await preview(db, n)
      if (p.missing.length) throw unprocessable('EMPTY_PLACEHOLDER', `Fill in ${p.missing.join(', ')} before sending.`, [{ name: 'vars', problem: 'empty placeholder' }])
      await db.query(`UPDATE notice SET sent_by = current_actor(), version = version + 1 WHERE id = $1`, [id])
      if (p.needs_approval) {
        await db.query(`UPDATE notice SET status = 'needs_approval' WHERE id = $1`, [id])
        await audit(db, 'notice.approval_requested', { type: 'notice', id }, { after: { to_send: p.to_send, urgency: n.urgency } })
        return { status: 'needs_approval', message: `${p.to_send} messages wait for the registrar's approval` }
      }
      const r = await dispatch(db, id)
      await audit(db, 'notice.send', { type: 'notice', id }, { after: r })
      return { status: 'sending', message: `${r.queued} messages prepared, ${r.skipped} not sent with the reason listed` }
    })
  })

  app.post('/api/v1/notices/:id/approve', { config: { access: 'notice.approve' } }, async (req) => {
    const { id } = Id.parse(req.params)
    return withTx(req.ctx(), async (db) => {
      const n = (await db.query(`SELECT * FROM notice WHERE id = $1 FOR UPDATE`, [id])).rows[0]
      if (!n || n.status !== 'needs_approval') throw conflict('WRONG_STATUS', 'This notice is not waiting for approval.')
      if (n.sent_by === req.auth!.userId) throw forbidden('You asked to send this notice. Another person must approve it.')
      await db.query(`UPDATE notice SET status = 'draft', approved_by = current_actor(), approved_at = now() WHERE id = $1`, [id])
      const r = await dispatch(db, id)
      await audit(db, 'notice.approve', { type: 'notice', id }, { after: r })
      return { message: `Approved. ${r.queued} messages prepared, ${r.skipped} not sent` }
    })
  })

  app.get('/api/v1/conversations', { config: { access: 'guardian_contact.read' } }, async (req) =>
    withTx(req.ctx(), async (db) => ({
      items: (
        await db.query(
          `SELECT c.id, c.kind, c.subject, c.office, c.office_reason, c.sorted_by, c.due_at, c.status, c.created_at, g.full_name AS guardian, coalesce(st.full_name, a.full_name) AS student,
                  (SELECT json_agg(json_build_object('from_guardian', m.from_guardian, 'body', m.body, 'at', m.created_at) ORDER BY m.created_at) FROM conversation_message m WHERE m.conversation_id = c.id) AS messages
             FROM conversation c LEFT JOIN guardian g ON g.id = c.guardian_id LEFT JOIN application a ON a.id = c.application_id LEFT JOIN student st ON st.application_id = a.id
            ORDER BY c.status, c.due_at LIMIT 100`,
        )
      ).rows,
    })),
  )

  app.post('/api/v1/conversations/:id/messages', { config: { access: 'guardian_contact.read' } }, async (req) => {
    const { id } = Id.parse(req.params)
    const body = z.object({ body: z.string().trim().min(1).max(1000), close: z.boolean().default(false) }).strict().parse(req.body)
    return withTx(req.ctx(), async (db) => {
      const c = (await db.query(`SELECT id FROM conversation WHERE id = $1`, [id])).rows[0]
      if (!c) throw notFound('No such conversation.')
      await db.query(`INSERT INTO conversation_message (conversation_id, from_guardian, body) VALUES ($1, false, $2)`, [id, body.body])
      if (body.close) await db.query(`UPDATE conversation SET status = 'closed', version = version + 1 WHERE id = $1`, [id])
      // Answered where the sorter put it: the sorting was right.
      const call = (await db.query(`SELECT id FROM ai_call WHERE object_id = $1 AND task = 'sort-reply' AND status = 'ok' ORDER BY created_at DESC LIMIT 1`, [id])).rows[0]
      if (call) await review(db, call.id, 'accepted')
      return { message: body.close ? 'Answered and closed' : 'Answer sent' }
    })
  })

  /** Move a conversation to another office: one click, and the sorter's choice is marked wrong. */
  app.patch('/api/v1/conversations/:id', { config: { access: 'guardian_contact.read' } }, async (req) => {
    const { id } = Id.parse(req.params)
    const body = z.object({ office: z.enum(OFFICES) }).strict().parse(req.body)
    return withTx(req.ctx(), async (db) => {
      const c = (await db.query(`SELECT office, sorted_by FROM conversation WHERE id = $1 FOR UPDATE`, [id])).rows[0]
      if (!c) throw notFound('No such conversation.')
      if (c.office === body.office) return { message: `Already with the ${body.office}` }
      await db.query(`UPDATE conversation SET office = $2, sorted_by = 'staff', office_reason = NULL, version = version + 1 WHERE id = $1`, [id, body.office])
      if (c.sorted_by === 'ai') {
        const call = (await db.query(`SELECT id FROM ai_call WHERE object_id = $1 AND task = 'sort-reply' ORDER BY created_at DESC LIMIT 1`, [id])).rows[0]
        if (call) await review(db, call.id, 'rejected')
      }
      await audit(db, 'conversation.move', { type: 'conversation', id }, { before: { office: c.office }, after: { office: body.office } })
      return { message: `Moved to the ${body.office}` }
    })
  })

  // ---------- Guardian portal (CI-S6) ----------
  app.get('/api/v1/portal/me', { config: { access: 'guardian.portal' } }, async (req) =>
    withTx(req.ctx(), async (db) => {
      const g = await me(db)
      const kids = (
        await db.query(
          `SELECT a.application_no AS no, coalesce(st.full_name, a.full_name) AS name, to_char(a.date_of_birth, 'YYYY-MM-DD') AS dob, l.adult_share, s.code AS section, p.name AS programme
             FROM guardian_link l JOIN application a ON a.id = l.application_id JOIN programme p ON p.id = a.programme_id
             LEFT JOIN student st ON st.application_id = a.id AND st.status = 'active'
             LEFT JOIN section s ON s.id = coalesce(st.section_id, (SELECT h.section_id FROM seat_hold h WHERE h.application_id = a.id ORDER BY h.created_at DESC LIMIT 1))
            WHERE l.guardian_id = $1 AND l.status = 'verified' ORDER BY name`,
          [g.id],
        )
      ).rows
      return { full_name: g.full_name, language: g.language, children: kids.filter((k) => !isAdult(k.dob, now()) || k.adult_share).map(({ dob: _d, adult_share: _a, ...k }) => k) }
    }),
  )

  app.get('/api/v1/portal/children/:no', { config: { access: 'guardian.portal' } }, async (req) => {
    const { no } = No.parse(req.params)
    return withTx(req.ctx(), async (db) => {
      const g = await me(db)
      const c = await child(db, g.id, no)
      const topics = (await consents(db, [c.link_id])).get(c.link_id) ?? {}
      const cards: Record<string, unknown> = {}
      if (topics.fees) {
        const plan = (await db.query(`SELECT id, payable_paise FROM fee_plan WHERE application_id = $1 AND status = 'active'`, [c.application_id])).rows[0]
        cards.fees = plan
          ? {
              payable_paise: plan.payable_paise,
              instalments: (await db.query(`SELECT seq, to_char(due_on, 'YYYY-MM-DD') AS due_on, amount_paise, paid_paise FROM fee_plan_instalment WHERE fee_plan_id = $1 ORDER BY seq`, [plan.id])).rows,
              receipts: (await db.query(`SELECT receipt_no, amount_paise, issued_at FROM receipt WHERE application_id = $1 AND status = 'issued' ORDER BY issued_at DESC`, [c.application_id])).rows,
            }
          : null
      }
      if (topics.timetable && c.section_id) {
        cards.timetable = (
          await db.query(
            `SELECT m.day, to_char(ts.starts_at, 'HH24:MI') AS starts, co.name AS course, g.code AS grp, g.whole_section, r.name AS room, v.number AS version
               FROM meeting m JOIN timetable_version v ON v.id = m.version_id AND v.status = 'published' JOIN teaching_group g ON g.id = m.teaching_group_id
               JOIN course co ON co.id = m.course_id LEFT JOIN room r ON r.id = m.room_id
               JOIN LATERAL (SELECT starts_at FROM time_slot t WHERE t.day = m.day ORDER BY starts_at OFFSET m.first_period - 1 LIMIT 1) ts ON true
              WHERE m.section_id = $1 ORDER BY m.day, m.first_period`,
            [c.section_id],
          )
        ).rows
      }
      // The notices: in the portal even when the email was delayed or held back (§6.3 I).
      const notices = (
        await db.query(
          `SELECT d.id, n.title, n.topic, d.subject, d.body, d.status, d.created_at, n.id AS notice_id FROM delivery d JOIN notice n ON n.id = d.notice_id
            WHERE d.guardian_id = $1 AND d.application_id = $2 AND d.status IN ('sent', 'queued', 'delayed', 'held_for_summary', 'failed') ORDER BY d.created_at DESC LIMIT 30`,
          [g.id, c.application_id],
        )
      ).rows
      return { child: { no: c.no, name: c.name, section: c.section, programme: c.programme }, language: g.language, topics, cards, notices }
    })
  })

  app.post('/api/v1/portal/children/:no/replies', { config: { access: 'guardian.portal' } }, async (req, reply) => {
    const { no } = No.parse(req.params)
    const body = z.object({ message: z.string().trim().min(1).max(1000), notice_id: z.string().uuid().optional() }).strict().parse(req.body)
    return idempotent(req, reply, async (db) => {
      const g = await me(db)
      const c = await child(db, g.id, no)
      const topic = body.notice_id ? (await db.query(`SELECT topic, title FROM notice WHERE id = $1`, [body.notice_id])).rows[0] : null
      const conv = (
        await db.query(
          `INSERT INTO conversation (guardian_id, application_id, notice_id, subject, office, due_at) VALUES ($1, $2, $3, $4, $5, now() + interval '2 days') RETURNING id, office, due_at`,
          [g.id, c.application_id, body.notice_id ?? null, topic ? `Re: ${topic.title}` : `Message about ${c.name}`, OFFICE[topic?.topic ?? 'general']],
        )
      ).rows[0]
      await db.query(`INSERT INTO conversation_message (conversation_id, from_guardian, body) VALUES ($1, true, $2)`, [conv.id, body.message])
      // The Reply Sorter may file it with a better office; staff can move it back with one click.
      await enqueue(db, 'conversation.sort', { conversation_id: conv.id })
      return { status: 201, body: { id: conv.id, message: `Sent to the ${conv.office}. They answer within two working days.` } }
    })
  })

  /** Change what I receive (§9.6): every change is a new consent row. */
  app.put('/api/v1/portal/children/:no/consents', { config: { access: 'guardian.portal' } }, async (req) => {
    const { no } = No.parse(req.params)
    const body = z.object({ topics: z.partialRecord(z.enum(TOPICS), z.boolean()).optional(), language: z.enum(['en', 'hi']).optional() }).strict().parse(req.body)
    return withTx(req.ctx(), async (db) => {
      const g = await me(db)
      const c = await child(db, g.id, no)
      const current = (await consents(db, [c.link_id])).get(c.link_id) ?? {}
      const changed: string[] = []
      for (const [topic, granted] of Object.entries(body.topics ?? {})) {
        if (!!current[topic] === granted) continue
        await db.query(`INSERT INTO guardian_consent (link_id, topic, granted, source) VALUES ($1, $2, $3, 'guardian')`, [c.link_id, topic, granted])
        changed.push(`${topic} ${granted ? 'on' : 'off'}`)
      }
      if (body.language && body.language !== g.language) {
        await db.query(`UPDATE guardian SET language = $2, version = version + 1 WHERE id = $1`, [g.id, body.language])
        changed.push(`language ${body.language === 'hi' ? 'Hindi' : 'English'}`)
      }
      if (changed.length) await audit(db, 'guardian_consent.change', { type: 'guardian_link', id: c.link_id }, { after: { changed } })
      return { message: changed.length ? `Saved: ${changed.join(', ')}` : 'Nothing changed' }
    })
  })
}

