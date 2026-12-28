import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { config } from '../../config.js'
import type { Db } from '../../db/pool.js'
import { ownerPool } from '../../db/pool.js'
import { systemUser } from '../../db/system-user.js'
import { withTx, type Ctx } from '../../db/tx.js'
import { ApiError, notFound, unprocessable } from '../../lib/errors.js'
import { idempotent } from '../../lib/idempotency.js'
import { ApplicationInput, createApplication, submit } from './applications.js'
import { applicantNextStep, checklist, currentDocs, docLabel, loadApp, requiredDocs, type AppRow } from './common.js'
import { addDocument, readUpload } from './documents.js'
import { acceptOffer } from './offers.js'

// The public application form (PRD CI-S10, §6.1 E). No staff session: the
// mobile number is proved with a one-time code, and the applicant then holds
// a private token for their own application only.

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const CODE_MINUTES = 10
const TOKEN_MINUTES = 30
const MAX_CODES = 3 // per mobile per 15 minutes
const MAX_ATTEMPTS = 5

const Org = z.object({ org: z.string().regex(/^[a-z0-9-]{2,40}$/) })

/** The organization from the address, acting as its system user. */
async function publicCtx(req: FastifyRequest): Promise<Ctx> {
  const { org } = Org.parse(req.params)
  const row = (await ownerPool.query(`SELECT id FROM organization WHERE slug = $1`, [org])).rows[0]
  if (!row) throw notFound('No such institution.')
  return { organizationId: row.id, actorId: await systemUser(row.id), requestId: req.id }
}

/** The applicant's own token, or 404: a wrong token looks like no application at all. */
async function ownApplication(db: Db, req: FastifyRequest, lock = false) {
  const { no } = z.object({ no: z.string().max(30) }).parse(req.params)
  const token = req.headers['x-applicant-token']
  const a = await loadApp(db, no, lock).catch(() => null)
  const stored = a ? (await db.query(`SELECT applicant_token_hash FROM application WHERE id = $1`, [a.id])).rows[0].applicant_token_hash : null
  if (!a || !stored || typeof token !== 'string') throw notFound('No application with this number.')
  const want = Buffer.from(stored)
  const got = Buffer.from(sha(token))
  if (want.length !== got.length || !timingSafeEqual(want, got)) throw notFound('No application with this number.')
  return a
}

/** What an applicant may see: no staff notes, owners or rule internals. */
async function applicantView(db: Db, a: AppRow) {
  const list = checklist(await requiredDocs(db, a.programme_id), await currentDocs(db, a.id))
  const names = (await db.query(`SELECT p.name AS programme, i.code AS intake FROM programme p, intake i WHERE p.id = $1 AND i.id = $2`, [a.programme_id, a.intake_id])).rows[0]
  const hold = (await db.query(`SELECT h.expires_at, s.code AS section FROM seat_hold h JOIN section s ON s.id = h.section_id WHERE h.application_id = $1 AND h.status = 'active'`, [a.id])).rows[0]
  const plan = (await db.query(`SELECT id, total_paise, scholarship_paise, payable_paise FROM fee_plan WHERE application_id = $1 AND status = 'active'`, [a.id])).rows[0]
  const instalments = plan ? (await db.query(`SELECT seq, to_char(due_on, 'YYYY-MM-DD') AS due, amount_paise, paid_paise FROM fee_plan_instalment WHERE fee_plan_id = $1 ORDER BY seq`, [plan.id])).rows : []
  return {
    application_no: a.application_no,
    full_name: a.full_name,
    ...names,
    status: a.status,
    next_step: applicantNextStep(a, list),
    checklist: list.map(({ kind, label, status, return_reason }) => ({ kind, label, status, return_reason })),
    offer: hold ? { section: hold.section, reply_by: hold.expires_at, fee_plan: plan ? { ...plan, id: undefined, instalments } : null } : null,
  }
}

export async function publicRoutes(app: FastifyInstance) {
  const pub = { config: { access: 'public' as const } }

  /** Programmes with open intakes and what each asks for. */
  app.get('/api/v1/public/:org', pub, async (req) => {
    const ctx = await publicCtx(req)
    return withTx(ctx, async (db) => {
      const org = (await db.query(`SELECT name FROM organization WHERE id = current_org()`)).rows[0]
      const { rows } = await db.query(
        `SELECT p.id, p.code, p.name, p.department, p.duration_months, p.required_documents,
                json_agg(json_build_object('code', i.code, 'starts_on', to_char(i.starts_on, 'YYYY-MM-DD'), 'closes_on', to_char(i.applications_close_on, 'YYYY-MM-DD')) ORDER BY i.code) AS intakes
           FROM programme p JOIN intake i ON i.programme_id = p.id
          WHERE p.status = 'active' AND i.status = 'open'
            AND (now() AT TIME ZONE 'Asia/Kolkata')::date BETWEEN i.applications_open_on AND i.applications_close_on
          GROUP BY p.id ORDER BY p.code`,
      )
      return { name: org?.name, programmes: rows.map((r) => ({ ...r, documents: r.required_documents.map((k: string) => ({ kind: k, label: docLabel(k) })) })) }
    })
  })

  /** Sends a one-time code. Until SMS arrives in Phase 7, development shows it in the response. */
  app.post('/api/v1/public/:org/mobile-codes', pub, async (req) => {
    const ctx = await publicCtx(req)
    const { mobile } = z.object({ mobile: ApplicationInput.shape.mobile }).strict().parse(req.body)
    return withTx(ctx, async (db) => {
      const recent = (await db.query(`SELECT count(*)::int AS n FROM mobile_verification WHERE mobile = $1 AND created_at > now() - interval '15 minutes'`, [mobile])).rows[0].n
      if (recent >= MAX_CODES) throw new ApiError(429, 'TOO_MANY_CODES', 'Too many codes for this number. Please wait 15 minutes.')
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
      const row = (await db.query(`INSERT INTO mobile_verification (mobile, code_hash, expires_at) VALUES ($1, 'pending', now() + make_interval(mins => $2)) RETURNING id`, [mobile, CODE_MINUTES])).rows[0]
      await db.query(`UPDATE mobile_verification SET code_hash = $2 WHERE id = $1`, [row.id, sha(`${row.id}:${code}`)])
      return { sent: true, expires_in: CODE_MINUTES * 60, ...(config.NODE_ENV !== 'production' || config.DEMO_SITE ? { dev_code: code } : {}) }
    })
  })

  /** A right code gives a mobile token for 30 minutes; five wrong tries end the code. */
  app.post('/api/v1/public/:org/mobile-codes/verify', pub, async (req) => {
    const ctx = await publicCtx(req)
    const body = z.object({ mobile: ApplicationInput.shape.mobile, code: z.string().regex(/^\d{6}$/) }).strict().parse(req.body)
    // Counting a wrong try must survive the error, so the outcome is decided after commit.
    const out = await withTx(ctx, async (db) => {
      const v = (await db.query(`SELECT id, code_hash, attempts FROM mobile_verification WHERE mobile = $1 AND used_at IS NULL AND expires_at > now() ORDER BY created_at DESC LIMIT 1 FOR UPDATE`, [body.mobile])).rows[0]
      if (!v) return { error: 'CODE_EXPIRED' as const }
      if (v.attempts >= MAX_ATTEMPTS) return { error: 'TOO_MANY_ATTEMPTS' as const }
      if (v.code_hash !== sha(`${v.id}:${body.code}`)) {
        await db.query(`UPDATE mobile_verification SET attempts = attempts + 1 WHERE id = $1`, [v.id])
        return { error: 'WRONG_CODE' as const, left: MAX_ATTEMPTS - v.attempts - 1 }
      }
      const token = randomBytes(24).toString('base64url')
      await db.query(`UPDATE mobile_verification SET used_at = now(), token_hash = $2, token_expires_at = now() + make_interval(mins => $3) WHERE id = $1`, [v.id, sha(token), TOKEN_MINUTES])
      return { mobile_token: token, expires_in: TOKEN_MINUTES * 60 }
    })
    if ('error' in out) {
      if (out.error === 'CODE_EXPIRED') throw unprocessable('CODE_EXPIRED', 'This code has expired. Ask for a new one.')
      if (out.error === 'TOO_MANY_ATTEMPTS') throw new ApiError(429, 'TOO_MANY_ATTEMPTS', 'Too many wrong codes. Ask for a new one.')
      throw unprocessable('WRONG_CODE', `That code is not right. ${out.left} tries left.`)
    }
    return out
  })

  /** Apply with a verified mobile (PRD §12.3). The applicant token is shown once. */
  app.post('/api/v1/public/:org/applications', pub, async (req, reply) => {
    const ctx = await publicCtx(req)
    const body = ApplicationInput.extend({ mobile_token: z.string().min(20).max(100) }).strict().parse(req.body)
    const { mobile_token, ...input } = body
    return idempotent(
      req,
      reply,
      async (db) => {
        const v = (await db.query(`SELECT id, mobile FROM mobile_verification WHERE token_hash = $1 AND token_expires_at > now() FOR UPDATE`, [sha(mobile_token)])).rows[0]
        if (!v || v.mobile !== input.mobile) throw unprocessable('MOBILE_NOT_VERIFIED', 'Verify this mobile number with a code first.', [{ name: 'mobile', problem: 'not verified' }])
        const created = await createApplication(db, input, 'public')
        const token = randomBytes(24).toString('base64url')
        await db.query(`UPDATE application SET applicant_token_hash = $2 WHERE id = $1`, [created.id, sha(token)])
        // One token, one application.
        await db.query(`UPDATE mobile_verification SET token_expires_at = now() WHERE id = $1`, [v.id])
        const { possible_duplicates: _d, id: _i, ...shown } = created
        return { status: 201, body: { ...shown, applicant_token: token } }
      },
      ctx,
    )
  })

  app.get('/api/v1/public/:org/applications/:no', pub, async (req) => {
    const ctx = await publicCtx(req)
    return withTx(ctx, async (db) => applicantView(db, await ownApplication(db, req)))
  })

  app.post('/api/v1/public/:org/applications/:no/documents', pub, async (req, reply) => {
    const ctx = await publicCtx(req)
    const up = await readUpload(req)
    const view = await withTx(ctx, async (db) => {
      const a = await ownApplication(db, req, true)
      await addDocument(db, a, up.kind, up.buf, up.filename)
      return applicantView(db, await loadApp(db, a.application_no))
    })
    return reply.status(201).send(view)
  })

  app.post('/api/v1/public/:org/applications/:no/submit', pub, async (req) => {
    const ctx = await publicCtx(req)
    return withTx(ctx, async (db) => {
      const a = await ownApplication(db, req, true)
      await submit(db, a)
      return applicantView(db, await loadApp(db, a.application_no))
    })
  })

  app.post('/api/v1/public/:org/applications/:no/accept', pub, async (req) => {
    const ctx = await publicCtx(req)
    return withTx(ctx, async (db) => {
      const a = await ownApplication(db, req, true)
      await acceptOffer(db, a)
      return applicantView(db, await loadApp(db, a.application_no))
    })
  })
}
