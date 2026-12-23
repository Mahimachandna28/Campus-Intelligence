import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Db } from '../../db/pool.js'
import { withTx } from '../../db/tx.js'
import { audit } from '../../lib/audit.js'
import { now } from '../../lib/clock.js'
import { toCsv } from '../../lib/csv.js'
import { conflict, notFound, unprocessable } from '../../lib/errors.js'
import { publish } from '../../lib/outbox.js'
import { ifMatch } from '../../lib/versioning.js'
import { istDate } from '../campus/core.js'
import { CONSENTED, FORBIDDEN_FIELDS, FORMULA, canonical, computeMatches, match } from './core.js'

const Id = z.object({ id: z.string().uuid() })
const Skill = z.object({ skill: z.string().trim().min(1).max(60), weight: z.number().int().min(1).max(5), must: z.boolean().default(false), min_level: z.number().int().min(1).max(4).default(1) }).strict()
const OpeningBody = z
  .object({
    employer_id: z.string().uuid(),
    title: z.string().trim().min(3).max(120),
    place: z.string().trim().min(2).max(80),
    positions: z.number().int().min(1).max(500),
    last_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    pay_min_rupees: z.number().int().min(1).max(100_000_000),
    pay_max_rupees: z.number().int().min(1).max(100_000_000),
    description: z.string().trim().max(4000).optional(),
    programme_codes: z.array(z.string().regex(/^[A-Z0-9-]{2,20}$/)).max(20).default([]),
    skills: z.array(Skill).min(1).max(15),
  })
  .strict()
/** Shared with the employer, and nothing else (§6.8 F7). */
const SHARED_FIELDS = ['student_no', 'name', 'programme', 'match_percent', 'skills'] as const

const MATCH_ROWS = `SELECT st.id AS student_id, st.student_no, st.full_name AS name, p.code AS programme, m.score::float AS score, m.must_ok, m.explanation, m.details, m.formula,
    ja.id AS application_id, ja.status AS application_status,
    (SELECT d.action FROM shortlist_decision d WHERE d.opening_id = m.opening_id AND d.student_id = st.id ORDER BY d.created_at DESC, d.id DESC LIMIT 1) AS shortlist,
    (SELECT d.reason FROM shortlist_decision d WHERE d.opening_id = m.opening_id AND d.student_id = st.id ORDER BY d.created_at DESC, d.id DESC LIMIT 1) AS shortlist_reason
  FROM placement_match m JOIN student st ON st.id = m.student_id JOIN programme p ON p.id = st.programme_id
  LEFT JOIN job_application ja ON ja.opening_id = m.opening_id AND ja.student_id = st.id
  WHERE m.opening_id = $1 AND m.active AND ${CONSENTED}`

async function loadOpening(db: Db, id: string, lock = false) {
  const o = (
    await db.query(
      `SELECT o.*, e.name AS employer, e.status AS employer_status, to_char(o.last_date, 'YYYY-MM-DD') AS last_date_text FROM job_opening o JOIN employer e ON e.id = o.employer_id WHERE o.id = $1 ${lock ? 'FOR UPDATE OF o' : ''}`,
      [id],
    )
  ).rows[0]
  if (!o) throw notFound('No such opening.')
  return o
}
const skillsOf = async (db: Db, id: string) => (await db.query(`SELECT skill, weight, must, min_level FROM job_skill WHERE opening_id = $1 ORDER BY weight DESC, skill`, [id])).rows

/** The student behind this sign-in, if they are an active student. */
async function me(db: Db) {
  const s = (await db.query(`SELECT st.id, st.student_no, st.full_name, st.programme_id, p.code AS programme FROM student st JOIN programme p ON p.id = st.programme_id WHERE st.user_id = current_actor() AND st.status = 'active'`)).rows[0]
  if (!s) throw notFound('No student record is linked to this sign-in.')
  return s
}

export async function placementRoutes(app: FastifyInstance) {
  // ---------- Employers ----------
  app.get('/api/v1/placement/employers', { config: { access: 'placement.manage' } }, async (req) =>
    withTx(req.ctx(), async (db) => ({ items: (await db.query(`SELECT id, name, city, contact_name, contact_email, status, version FROM employer ORDER BY status DESC, name`)).rows })),
  )
  /** The registrar's queue: employers waiting for approval, with the openings they drafted. */
  app.get('/api/v1/placement/employers/pending', { config: { access: 'employer.approve' } }, async (req) =>
    withTx(req.ctx(), async (db) => ({
      items: (
        await db.query(
          `SELECT e.id, e.name, e.city, e.contact_name, e.contact_email, e.status, e.version, u.full_name AS added_by,
                  coalesce((SELECT json_agg(o.title ORDER BY o.title) FROM job_opening o WHERE o.employer_id = e.id), '[]') AS openings
             FROM employer e LEFT JOIN app_user u ON u.id = e.created_by WHERE e.status = 'pending' ORDER BY e.created_at`,
        )
      ).rows,
    })),
  )
  app.post('/api/v1/placement/employers', { config: { access: 'placement.manage' } }, async (req, reply) => {
    const b = z.object({ name: z.string().trim().min(2).max(160), city: z.string().trim().min(2).max(80), contact_name: z.string().trim().min(2).max(120), contact_email: z.string().email() }).strict().parse(req.body)
    const out = await withTx(req.ctx(), async (db) => {
      const row = (await db.query(`INSERT INTO employer (name, city, contact_name, contact_email) VALUES ($1, $2, $3, $4) RETURNING id, version`, [b.name, b.city, b.contact_name, b.contact_email])).rows[0]
      await audit(db, 'employer.create', { type: 'employer', id: row.id }, { after: { name: b.name } })
      await publish(db, 'employer_pending', { type: 'employer', id: row.id }, { name: b.name })
      return { ...row, status: 'pending', message: `${b.name} is added. The registrar approves new employers before their openings are published.` }
    })
    return reply.code(201).send(out)
  })
  app.post('/api/v1/placement/employers/:id/decision', { config: { access: 'employer.approve' } }, async (req) => {
    const { id } = Id.parse(req.params)
    const { decision } = z.object({ decision: z.enum(['approve', 'reject']) }).strict().parse(req.body)
    const version = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const e = (await db.query(`SELECT * FROM employer WHERE id = $1 FOR UPDATE`, [id])).rows[0]
      if (!e) throw notFound('No such employer.')
      if (e.version !== version) throw conflict('VERSION_CONFLICT', 'Someone changed this employer. Reload it.', { current_version: e.version })
      const status = decision === 'approve' ? 'approved' : 'rejected'
      await db.query(`UPDATE employer SET status = $2, approved_by = current_actor(), version = version + 1 WHERE id = $1`, [id, status])
      await audit(db, `employer.${decision}`, { type: 'employer', id }, { before: { status: e.status }, after: { status } })
      return { message: `${e.name} is ${status}.` }
    })
  })

  // ---------- Openings (officer) ----------
  app.get('/api/v1/placement/openings', { config: { access: 'placement.manage' } }, async (req) =>
    withTx(req.ctx(), async (db) => ({
      items: (
        await db.query(
          `SELECT o.id, o.title, o.place, o.positions, to_char(o.last_date, 'YYYY-MM-DD') AS last_date, o.pay_min_paise, o.pay_max_paise, o.status, o.version, e.name AS employer, e.status AS employer_status,
                  (SELECT count(*) FROM placement_match m JOIN student st ON st.id = m.student_id WHERE m.opening_id = o.id AND m.active AND ${CONSENTED})::int AS matched,
                  (SELECT count(*) FROM placement_match m JOIN student st ON st.id = m.student_id WHERE m.opening_id = o.id AND m.active AND m.must_ok AND ${CONSENTED})::int AS ready,
                  (SELECT count(*) FROM job_application a WHERE a.opening_id = o.id AND a.status <> 'withdrawn')::int AS applied,
                  (SELECT count(*) FROM job_application a WHERE a.opening_id = o.id AND a.status IN ('shortlisted', 'interview', 'offer', 'accepted'))::int AS shortlisted
             FROM job_opening o JOIN employer e ON e.id = o.employer_id ORDER BY o.status = 'closed', o.last_date`,
        )
      ).rows,
    })),
  )

  /**
   * A new opening as a draft. Skills are joined through the equal-terms list.
   * The form has no field for photo or age; asking for one gets the reason (§6.8 I).
   */
  app.post('/api/v1/placement/openings', { config: { access: 'placement.manage' } }, async (req, reply) => {
    const raw = (req.body ?? {}) as Record<string, unknown>
    const asked = Object.keys(raw).filter((k) => FORBIDDEN_FIELDS[k])
    if (asked.length)
      throw unprocessable('FIELD_NOT_ALLOWED', `An opening cannot ask for ${FORBIDDEN_FIELDS[asked[0]]}. Placement compares skills only, so that nobody is chosen or passed over for who they are. Tell the employer it is not collected.`, asked.map((k) => ({ name: k, problem: 'not collected' })))
    const b = OpeningBody.parse(raw)
    if (b.last_date <= istDate(now())) throw unprocessable('INVALID', 'The last date must be in the future.', [{ name: 'last_date', problem: 'in the future' }])
    if (b.pay_min_rupees > b.pay_max_rupees) throw unprocessable('INVALID', 'The minimum pay is above the maximum.', [{ name: 'pay_min_rupees', problem: 'at most pay_max_rupees' }])
    const out = await withTx(req.ctx(), async (db) => {
      const e = (await db.query(`SELECT id, status FROM employer WHERE id = $1`, [b.employer_id])).rows[0]
      if (!e) throw unprocessable('INVALID', 'Choose an employer.', [{ name: 'employer_id', problem: 'unknown' }])
      const progs = b.programme_codes.length ? (await db.query(`SELECT id, code FROM programme WHERE code = ANY($1)`, [b.programme_codes])).rows : []
      if (progs.length !== b.programme_codes.length) throw unprocessable('INVALID', 'A programme code is unknown.', [{ name: 'programme_codes', problem: 'unknown code' }])
      const o = (
        await db.query(
          `INSERT INTO job_opening (employer_id, title, place, positions, last_date, pay_min_paise, pay_max_paise, description, programme_ids) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id, version`,
          [b.employer_id, b.title, b.place, b.positions, b.last_date, b.pay_min_rupees * 100, b.pay_max_rupees * 100, b.description ?? null, progs.map((p) => p.id)],
        )
      ).rows[0]
      const seen = new Set<string>()
      for (const s of b.skills) {
        const name = await canonical(db, s.skill)
        if (seen.has(name.toLowerCase())) throw unprocessable('DUPLICATE_SKILL', `${s.skill} is the same skill as ${name}. List it once.`, [{ name: 'skills', problem: 'duplicate' }])
        seen.add(name.toLowerCase())
        await db.query(`INSERT INTO job_skill (opening_id, skill, weight, must, min_level) VALUES ($1, $2, $3, $4, $5)`, [o.id, name, s.weight, s.must, s.min_level])
      }
      await audit(db, 'opening.create', { type: 'job_opening', id: o.id }, { after: { title: b.title, positions: b.positions } })
      return { ...o, skills: await skillsOf(db, o.id), message: 'Saved as a draft.' }
    })
    return reply.code(201).send(out)
  })

  app.post('/api/v1/placement/openings/:id/publish', { config: { access: 'placement.manage' } }, async (req) => {
    const { id } = Id.parse(req.params)
    const version = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const o = await loadOpening(db, id, true)
      if (o.version !== version) throw conflict('VERSION_CONFLICT', 'Someone changed this opening. Reload it.', { current_version: o.version })
      if (o.status !== 'draft') throw conflict('NOT_DRAFT', `This opening is already ${o.status}.`)
      if (o.employer_status !== 'approved') throw conflict('EMPLOYER_NOT_APPROVED', `${o.employer} is not approved yet. The registrar approves new employers.`)
      await db.query(`UPDATE job_opening SET status = 'published', published_at = now(), version = version + 1 WHERE id = $1`, [id])
      const n = await computeMatches(db, id)
      await audit(db, 'opening.publish', { type: 'job_opening', id }, { after: { status: 'published', matched: n } })
      await publish(db, 'opening_published', { type: 'job_opening', id }, { title: o.title })
      return { message: `Published. ${n} students who agreed to placement use are matched.` }
    })
  })

  app.post('/api/v1/placement/openings/:id/close', { config: { access: 'placement.manage' } }, async (req) => {
    const { id } = Id.parse(req.params)
    return withTx(req.ctx(), async (db) => {
      const o = await loadOpening(db, id, true)
      if (o.status !== 'published') throw conflict('NOT_PUBLISHED', 'Only a published opening can be closed.')
      await db.query(`UPDATE job_opening SET status = 'closed', version = version + 1 WHERE id = $1`, [id])
      await audit(db, 'opening.close', { type: 'job_opening', id }, { before: { status: 'published' }, after: { status: 'closed' } })
      await publish(db, 'opening_closed', { type: 'job_opening', id }, { title: o.title })
      return { message: 'Closed. Students who applied are told.' }
    })
  })

  app.post('/api/v1/placement/openings/:id/rematch', { config: { access: 'placement.manage' } }, async (req) => {
    const { id } = Id.parse(req.params)
    return withTx(req.ctx(), async (db) => {
      await loadOpening(db, id)
      return { message: `Recalculated for ${await computeMatches(db, id)} students.` }
    })
  })

  /** The officer's table: match, missing skills and evidence (§6.8 J). Consent is checked on every read. */
  app.get('/api/v1/placement/openings/:id', { config: { access: 'placement.manage' } }, async (req) => {
    const { id } = Id.parse(req.params)
    return withTx(req.ctx(), async (db) => {
      const o = await loadOpening(db, id)
      const rows = (await db.query(`${MATCH_ROWS} ORDER BY m.must_ok DESC, m.score DESC, st.student_no`, [id])).rows
      const shares = (await db.query(`SELECT created_at, cardinality(student_ids) AS students, fields FROM employer_share WHERE opening_id = $1 ORDER BY created_at DESC`, [id])).rows
      return { ...o, last_date: o.last_date_text, formula: FORMULA, skills: await skillsOf(db, id), matches: rows, shares }
    })
  })

  /** Add to or remove from the shortlist, always with a reason (§6.8 F6, AC3). Only applicants can be shortlisted. */
  app.post('/api/v1/placement/openings/:id/shortlist', { config: { access: 'placement.manage' } }, async (req) => {
    const { id } = Id.parse(req.params)
    const b = z.object({ student_id: z.string().uuid(), action: z.enum(['add', 'remove']), reason: z.string().trim().max(300).optional() }).strict().parse(req.body)
    if (!b.reason || b.reason.length < 5) throw unprocessable('REASON_REQUIRED', `Say why you ${b.action === 'add' ? 'add' : 'remove'} this student, in at least a few words.`, [{ name: 'reason', problem: 'required' }])
    return withTx(req.ctx(), async (db) => {
      const o = await loadOpening(db, id)
      if (o.status !== 'published') throw conflict('NOT_PUBLISHED', 'Shortlists are built while an opening is published.')
      const a = (await db.query(`SELECT ja.id, ja.status, st.full_name FROM job_application ja JOIN student st ON st.id = ja.student_id WHERE ja.opening_id = $1 AND ja.student_id = $2 AND ${CONSENTED} FOR UPDATE OF ja`, [id, b.student_id])).rows[0]
      if (!a) throw conflict('NOT_APPLIED', 'Only students who applied, and still agree to placement use, can be shortlisted.')
      if (b.action === 'add' && a.status !== 'applied') throw conflict('ALREADY_SHORTLISTED', `${a.full_name} is already ${a.status}.`)
      if (b.action === 'remove' && a.status !== 'shortlisted') throw conflict('NOT_SHORTLISTED', `${a.full_name} is not on the shortlist.`)
      await db.query(`INSERT INTO shortlist_decision (opening_id, student_id, action, reason) VALUES ($1, $2, $3, $4)`, [id, b.student_id, b.action, b.reason])
      await db.query(`UPDATE job_application SET status = $2, version = version + 1 WHERE id = $1`, [a.id, b.action === 'add' ? 'shortlisted' : 'applied'])
      await audit(db, `shortlist.${b.action}`, { type: 'job_application', id: a.id }, { after: { reason: b.reason } })
      return { message: b.action === 'add' ? `${a.full_name} is on the shortlist.` : `${a.full_name} is off the shortlist. The reason is kept.` }
    })
  })

  /** Interview, offer, accepted, declined (§6.8 F8): steps, never a promise. */
  app.post('/api/v1/placement/applications/:id/result', { config: { access: 'placement.manage' } }, async (req) => {
    const { id } = Id.parse(req.params)
    const { status } = z.object({ status: z.enum(['interview', 'offer', 'accepted', 'declined']) }).strict().parse(req.body)
    return withTx(req.ctx(), async (db) => {
      const a = (await db.query(`SELECT * FROM job_application WHERE id = $1 FOR UPDATE`, [id])).rows[0]
      if (!a) throw notFound('No such application.')
      const from: Record<string, string[]> = { interview: ['shortlisted'], offer: ['interview', 'shortlisted'], accepted: ['offer'], declined: ['offer', 'interview', 'shortlisted'] }
      if (!from[status].includes(a.status)) throw conflict('WRONG_STATUS', `From ${a.status}, the next step cannot be ${status}.`)
      await db.query(`UPDATE job_application SET status = $2, version = version + 1 WHERE id = $1`, [id, status])
      await audit(db, 'placement.result', { type: 'job_application', id }, { before: { status: a.status }, after: { status } })
      return { message: `Recorded: ${status}.` }
    })
  })

  /**
   * Group totals (§6.8 G): if one programme or gender is rarely shortlisted, a
   * person looks for the cause. Totals only; no names.
   */
  app.get('/api/v1/placement/openings/:id/fairness', { config: { access: 'placement.manage' } }, async (req) => {
    const { id } = Id.parse(req.params)
    return withTx(req.ctx(), async (db) => {
      await loadOpening(db, id)
      const rows = (
        await db.query(
          `SELECT p.code AS programme, coalesce(pp.gender, 'not stated') AS gender, count(*)::int AS applied,
                  count(*) FILTER (WHERE ja.status IN ('shortlisted', 'interview', 'offer', 'accepted'))::int AS shortlisted
             FROM job_application ja JOIN student st ON st.id = ja.student_id JOIN programme p ON p.id = st.programme_id LEFT JOIN placement_profile pp ON pp.student_id = st.id
            WHERE ja.opening_id = $1 AND ja.status <> 'withdrawn' GROUP BY 1, 2`,
          [id],
        )
      ).rows
      const total = rows.reduce((s, r) => s + r.applied, 0)
      const listed = rows.reduce((s, r) => s + r.shortlisted, 0)
      const overall = total ? listed / total : 0
      const group = (key: 'programme' | 'gender') =>
        Object.values(
          rows.reduce<Record<string, { group: string; applied: number; shortlisted: number }>>((m, r) => {
            const g = (m[r[key]] ??= { group: r[key], applied: 0, shortlisted: 0 })
            g.applied += r.applied
            g.shortlisted += r.shortlisted
            return m
          }, {}),
        ).map((g) => ({ ...g, rate: g.applied ? Math.round((g.shortlisted / g.applied) * 100) : 0, look: listed >= 3 && g.applied >= 3 && g.shortlisted / g.applied < overall / 2 }))
      return { applied: total, shortlisted: listed, rate: Math.round(overall * 100), by_programme: group('programme'), by_gender: group('gender') }
    })
  })

  /** The employer's list: shortlisted students who still agree, with the agreed fields only (§6.8 F7). */
  app.post('/api/v1/placement/openings/:id/share', { config: { access: 'placement.manage' } }, async (req) => {
    const { id } = Id.parse(req.params)
    return withTx(req.ctx(), async (db) => {
      const o = await loadOpening(db, id)
      const rows = (await db.query(`${MATCH_ROWS} AND ja.status IN ('shortlisted', 'interview') ORDER BY m.score DESC`, [id])).rows
      if (!rows.length) throw conflict('EMPTY_SHORTLIST', 'Nobody is on the shortlist yet.')
      await db.query(`INSERT INTO employer_share (opening_id, fields, student_ids) VALUES ($1, $2, $3)`, [id, [...SHARED_FIELDS], rows.map((r) => r.student_id)])
      await audit(db, 'placement.share', { type: 'job_opening', id }, { after: { employer: o.employer, students: rows.length, fields: SHARED_FIELDS } })
      const csv = toCsv(
        SHARED_FIELDS,
        rows.map((r) => ({
          student_no: r.student_no,
          name: r.name,
          programme: r.programme,
          match_percent: String(Math.round(r.score)),
          skills: (r.details.lines as { skill: string; level: number; evidence: string | null }[]).filter((l) => l.level > 0).map((l) => `${l.skill} ${l.level}/4${l.evidence === 'verified' ? ' (verified)' : ''}`).join('; '),
        })),
      )
      return { csv, students: rows.length, fields: SHARED_FIELDS, message: `${rows.length} students shared with ${o.employer}, with ${SHARED_FIELDS.length} fields. The date is kept.` }
    })
  })

  // ---------- The student ----------
  /** "You have 2 of 2 required skills. To improve: Python" (§6.8 J). */
  app.get('/api/v1/placement/me', { config: { access: 'placement.self' } }, async (req) =>
    withTx(req.ctx(), async (db) => {
      const s = await me(db)
      const consent = (await db.query(`SELECT to_char(valid_until, 'YYYY-MM-DD') AS valid_until, withdrawn_at, given_at FROM placement_consent WHERE student_id = $1`, [s.id])).rows[0] ?? null
      const active = !!consent && !consent.withdrawn_at && consent.valid_until >= istDate(now())
      const skills = (await db.query(`SELECT skill, level, evidence FROM student_skill WHERE student_id = $1 ORDER BY skill`, [s.id])).rows
      const openings = active
        ? (
            await db.query(
              `SELECT o.id, o.title, o.place, o.positions, to_char(o.last_date, 'YYYY-MM-DD') AS last_date, o.pay_min_paise, o.pay_max_paise, o.status, e.name AS employer, ja.status AS application_status
                 FROM job_opening o JOIN employer e ON e.id = o.employer_id LEFT JOIN job_application ja ON ja.opening_id = o.id AND ja.student_id = $1
                WHERE (o.status = 'published' OR ja.id IS NOT NULL) AND (cardinality(o.programme_ids) = 0 OR $2 = ANY(o.programme_ids)) ORDER BY o.last_date`,
              [s.id, s.programme_id],
            )
          ).rows
        : []
      for (const o of openings) {
        const m = match(await skillsOf(db, o.id), skills)
        Object.assign(o, { score: m.score, must_ok: m.must_ok, summary: m.summary, explanation: m.explanation, lines: m.lines })
      }
      return { student: { student_no: s.student_no, name: s.full_name, programme: s.programme }, consent: consent && { ...consent, active }, skills, openings }
    }),
  )

  app.put('/api/v1/placement/me/consent', { config: { access: 'placement.self' } }, async (req) => {
    const b = z.object({ agree: z.boolean(), valid_until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).strict().parse(req.body)
    return withTx(req.ctx(), async (db) => {
      const s = await me(db)
      if (b.agree) {
        if (!b.valid_until || b.valid_until <= istDate(now())) throw unprocessable('INVALID', 'Choose until when the placement office may use your skills.', [{ name: 'valid_until', problem: 'a future date' }])
        await db.query(
          `INSERT INTO placement_consent (student_id, valid_until) VALUES ($1, $2)
           ON CONFLICT (student_id) DO UPDATE SET valid_until = EXCLUDED.valid_until, given_at = now(), withdrawn_at = NULL, version = placement_consent.version + 1`,
          [s.id, b.valid_until],
        )
      } else {
        await db.query(`UPDATE placement_consent SET withdrawn_at = now(), version = version + 1 WHERE student_id = $1 AND withdrawn_at IS NULL`, [s.id])
        // Out of every list at once (§6.8 I); lists already sent keep their date.
        await db.query(`UPDATE placement_match SET active = false, version = version + 1 WHERE student_id = $1 AND active`, [s.id])
      }
      await audit(db, b.agree ? 'placement.consent' : 'placement.consent_withdrawn', { type: 'student', id: s.id }, { after: { valid_until: b.valid_until ?? null } })
      if (b.agree) for (const o of (await db.query(`SELECT id FROM job_opening WHERE status = 'published'`)).rows) await computeMatches(db, o.id)
      return { message: b.agree ? `Thank you. The placement office may use your skills until ${b.valid_until}.` : 'Withdrawn. You are out of every match list now.' }
    })
  })

  /** A student's own statement of a skill: trusted half as much as a verified one. */
  app.put('/api/v1/placement/me/skills', { config: { access: 'placement.self' } }, async (req) => {
    const b = z.object({ skills: z.array(z.object({ skill: z.string().trim().min(1).max(60), level: z.number().int().min(0).max(4) }).strict()).max(30) }).strict().parse(req.body)
    return withTx(req.ctx(), async (db) => {
      const s = await me(db)
      for (const k of b.skills) {
        const name = await canonical(db, k.skill)
        const cur = (await db.query(`SELECT level, evidence FROM student_skill WHERE student_id = $1 AND lower(skill) = lower($2)`, [s.id, name])).rows[0]
        if (cur && cur.evidence === 'verified' && cur.level === k.level) continue
        await db.query(
          `INSERT INTO student_skill (student_id, skill, level, evidence) VALUES ($1, $2, $3, 'self')
           ON CONFLICT (student_id, skill) DO UPDATE SET level = EXCLUDED.level, evidence = 'self', evidence_note = NULL, version = student_skill.version + 1`,
          [s.id, name, k.level],
        )
      }
      for (const o of (await db.query(`SELECT id FROM job_opening WHERE status = 'published'`)).rows) await computeMatches(db, o.id)
      return { message: 'Saved. Skills you state yourself count half until a teacher verifies them.' }
    })
  })

  app.post('/api/v1/placement/openings/:id/apply', { config: { access: 'placement.self' } }, async (req, reply) => {
    const { id } = Id.parse(req.params)
    const out = await withTx(req.ctx(), async (db) => {
      const s = await me(db)
      const o = await loadOpening(db, id)
      if (!(await db.query(`SELECT 1 FROM student st WHERE st.id = $1 AND ${CONSENTED}`, [s.id])).rowCount) throw conflict('NO_CONSENT', 'Agree to placement use first: the office needs your permission to share your skills.')
      if (o.status !== 'published' || o.last_date_text < istDate(now())) throw conflict('OPENING_CLOSED', 'This opening is closed. Your draft is kept.')
      if (o.programme_ids.length && !o.programme_ids.includes(s.programme_id)) throw notFound('No such opening.')
      const row = (
        await db.query(`INSERT INTO job_application (opening_id, student_id) VALUES ($1, $2) ON CONFLICT (opening_id, student_id) DO UPDATE SET status = 'applied', version = job_application.version + 1 WHERE job_application.status = 'withdrawn' RETURNING id`, [id, s.id])
      ).rows[0]
      if (!row) throw conflict('ALREADY_APPLIED', 'You have already applied.')
      await audit(db, 'placement.apply', { type: 'job_application', id: row.id }, { after: { opening: o.title } })
      return { id: row.id, message: `Applied to ${o.title} at ${o.employer}. The placement office shortlists from applicants.` }
    })
    return reply.code(201).send(out)
  })

  app.post('/api/v1/placement/openings/:id/withdraw', { config: { access: 'placement.self' } }, async (req) => {
    const { id } = Id.parse(req.params)
    return withTx(req.ctx(), async (db) => {
      const s = await me(db)
      const r = await db.query(`UPDATE job_application SET status = 'withdrawn', version = version + 1 WHERE opening_id = $1 AND student_id = $2 AND status IN ('applied', 'shortlisted') RETURNING id`, [id, s.id])
      if (!r.rowCount) throw conflict('NOT_APPLIED', 'There is no application to withdraw.')
      return { message: 'Withdrawn.' }
    })
  })
}
