import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { Db } from '../../db/pool.js'
import { ownerPool } from '../../db/pool.js'
import { withTx } from '../../db/tx.js'
import { audit } from '../../lib/audit.js'
import { ApiError, conflict, notFound, unprocessable } from '../../lib/errors.js'
import { publish } from '../../lib/outbox.js'
import { ifMatch } from '../../lib/versioning.js'
import { FeePlanError, feePlan } from '../fees/plan.js'
import { applicationView } from './applications.js'
import { checkVersion, loadApp, setStatus, todayIST, type AppRow } from './common.js'
import { assertDocumentsVerified } from './review.js'

/**
 * Free seats = capacity − enrolled − active seat holds (PRD §6.1 G)
 *            = 40 − 33 − 4 = 3
 * A hold past its reply time no longer counts, even before the sweep ends it.
 */
export async function seats(db: Db, sectionId: string) {
  const { rows } = await db.query(
    `SELECT s.id, s.code, s.capacity,
            (SELECT count(*) FROM student st WHERE st.section_id = s.id AND st.status = 'active')::int AS enrolled,
            (SELECT count(*) FROM seat_hold h WHERE h.section_id = s.id AND h.status = 'active' AND h.expires_at > now())::int AS held
       FROM section s WHERE s.id = $1`,
    [sectionId],
  )
  if (!rows[0]) throw notFound('No such section.')
  const r = rows[0]
  return { ...r, free: Math.max(0, r.capacity - r.enrolled - r.held) }
}

/** India's calendar day of an instant: the first instalment is due on the reply date. */
const istDate = (d: Date) => todayIST(d)

async function offerView(db: Db, a: AppRow) {
  const v = await applicationView(db, a)
  return { status: v.status, section: v.seat_hold?.section, seat_hold_expires_at: v.seat_hold?.expires_at, fee_plan: v.fee_plan, application: v }
}

/** Turns an accepted applicant with a paid first instalment into a student (PRD §6.1 F9). */
export async function enroll(db: Db, applicationId: string) {
  const a = (await db.query(`SELECT application_no FROM application WHERE id = $1`, [applicationId])).rows[0]
  const app = await loadApp(db, a.application_no, true)
  if (app.status === 'enrolled') return (await db.query(`SELECT student_no FROM student WHERE application_id = $1`, [app.id])).rows[0]
  if (app.status !== 'accepted') throw conflict('WRONG_STATUS', 'Only an accepted offer can be enrolled.')
  const first = (await db.query(`SELECT i.amount_paise, i.paid_paise FROM fee_plan p JOIN fee_plan_instalment i ON i.fee_plan_id = p.id WHERE p.application_id = $1 AND p.status = 'active' AND i.seq = 1`, [app.id])).rows[0]
  if (!first || first.paid_paise < first.amount_paise) throw unprocessable('FIRST_INSTALMENT_UNPAID', 'The first instalment is not paid yet.')
  const hold = (await db.query(`SELECT id, section_id FROM seat_hold WHERE application_id = $1 AND status = 'active' FOR UPDATE`, [app.id])).rows[0]
  if (!hold) throw conflict('NO_SEAT', 'This applicant has no seat held.')
  const intake = (await db.query(`SELECT code FROM intake WHERE id = $1`, [app.intake_id])).rows[0].code as string
  const yy = intake.slice(2, 4)
  const n = (await db.query(`SELECT next_number($1) AS n`, [`student:${yy}`])).rows[0].n
  const studentNo = `STU-${yy}-${String(n).padStart(4, '0')}`
  const st = (
    await db.query(
      `INSERT INTO student (student_no, application_id, full_name, date_of_birth, programme_id, intake_id, section_id) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [studentNo, app.id, app.full_name, app.date_of_birth, app.programme_id, app.intake_id, hold.section_id],
    )
  ).rows[0]
  await db.query(`UPDATE seat_hold SET status = 'used', version = version + 1 WHERE id = $1`, [hold.id])
  await setStatus(db, app, 'enrolled', ['accepted'])
  const size = await seats(db, hold.section_id)
  await audit(db, 'student.enroll', { type: 'student', id: st.id }, { after: { student_no: studentNo, application_no: app.application_no, section: size.code } })
  // TimeTable uses section size; ParentConnect welcomes the family.
  await publish(db, 'student_enrolled', { type: 'student', id: st.id }, { student_no: studentNo, section_id: hold.section_id, section: size.code, enrolled: size.enrolled })
  return { student_no: studentNo }
}

/** Ends holds past their reply time (PRD §6.1 K: every 5 minutes). Returns how many ended. */
export async function expireHolds(db: Db) {
  const { rows } = await db.query(
    `UPDATE seat_hold h SET status = 'expired', version = h.version + 1
      FROM application a
     WHERE a.id = h.application_id AND h.status = 'active' AND h.expires_at <= now() AND a.status = 'offered'
     RETURNING h.id, h.section_id, a.id AS application_id, a.application_no`,
  )
  for (const h of rows) {
    await db.query(`UPDATE application SET status = 'expired', status_changed_at = now(), decision_reason = 'No reply before the reply date', version = version + 1 WHERE id = $1`, [h.application_id])
    await db.query(`UPDATE fee_plan SET status = 'cancelled', version = version + 1 WHERE application_id = $1 AND status = 'active'`, [h.application_id])
    await audit(db, 'seat_hold.expire', { type: 'seat_hold', id: h.id }, { before: { status: 'active' }, after: { status: 'expired', application_no: h.application_no } })
    // The officer sees a suggestion for the next person; nobody is invited automatically.
    await publish(db, 'seat_released', { type: 'section', id: h.section_id }, { application_no: h.application_no, reason: 'expired' })
  }
  return rows.length
}

/** Sweeps every organization with expired holds, each in its own tenant. */
export async function sweepExpiredHolds(systemActor: (orgId: string) => Promise<string>) {
  const { rows } = await ownerPool.query(`SELECT DISTINCT organization_id FROM seat_hold WHERE status = 'active' AND expires_at <= now()`)
  let n = 0
  for (const r of rows) {
    const actorId = await systemActor(r.organization_id)
    n += await withTx({ organizationId: r.organization_id, actorId, requestId: 'sweep_holds' }, expireHolds)
  }
  return n
}

export async function acceptOffer(db: Db, a: AppRow) {
  const hold = (await db.query(`SELECT id, expires_at FROM seat_hold WHERE application_id = $1 AND status = 'active' FOR UPDATE`, [a.id])).rows[0]
  if (a.status === 'offered' && (!hold || new Date(hold.expires_at) <= new Date())) throw conflict('OFFER_EXPIRED', 'The reply date has passed and the seat was released.')
  await setStatus(db, a, 'accepted', ['offered'])
  await audit(db, 'offer.accept', { type: 'application', id: a.id }, { before: { status: 'offered' }, after: { status: 'accepted' } })
  await publish(db, 'offer_accepted', { type: 'application', id: a.id }, { application_no: a.application_no })
}

export async function offerRoutes(app: FastifyInstance) {
  app.get('/api/v1/sections/:id/seats', { config: { access: 'application.read' } }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params)
    return withTx(req.ctx(), (db) => seats(db, id))
  })

  /**
   * Approve an offer and hold a seat (PRD §12.3). The section row is locked
   * while seats are counted, so two registrars can never sell the last seat
   * twice: the second gets 409 NO_SEAT (AC1). A repeated call returns the
   * first offer.
   */
  app.post('/api/v1/applications/:no/offer', { config: { access: 'offer.approve' } }, async (req) => {
    const { no } = z.object({ no: z.string().max(30) }).parse(req.params)
    const body = z
      .object({
        section_id: z.string().uuid(),
        reply_by: z.string().datetime({ offset: true }),
        fee_structure_id: z.string().uuid(),
        scholarship_code: z.string().trim().toUpperCase().max(30).optional(),
      })
      .strict()
      .parse(req.body)
    const seen = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const a = await loadApp(db, no, true)
      if (a.status === 'offered' || a.status === 'accepted') return offerView(db, a)
      checkVersion(a, seen)
      await assertDocumentsVerified(db, a)
      if (a.status !== 'eligible') throw conflict('WRONG_STATUS', 'Only an eligible application can get an offer.')
      if (!a.recommended_by) throw conflict('NOT_RECOMMENDED', 'The admissions officer has not recommended this application yet.')
      const replyBy = new Date(body.reply_by)
      if (replyBy <= new Date()) throw unprocessable('INVALID', 'The reply date must be in the future.', [{ name: 'reply_by', problem: 'in the past' }])

      const section = (await db.query(`SELECT s.id, s.code, s.status, i.id AS intake_id FROM section s JOIN intake i ON i.id = s.intake_id WHERE s.id = $1 FOR UPDATE OF s`, [body.section_id])).rows[0]
      if (!section || section.intake_id !== a.intake_id) throw unprocessable('INVALID', 'Choose a section of this intake.', [{ name: 'section_id', problem: 'not a section of the applied intake' }])
      if (section.status !== 'active') throw conflict('NO_SEAT', `Section ${section.code} is closed.`)
      const s = await seats(db, section.id)
      if (s.free < 1) throw new ApiError(409, 'NO_SEAT', `No seat is free in ${s.code}. The registrar may choose the waiting list.`, [], { seats: s })

      const fs = (await db.query(`SELECT id, programme_id, intake_id, status FROM fee_structure WHERE id = $1`, [body.fee_structure_id])).rows[0]
      if (!fs || fs.status !== 'approved' || fs.programme_id !== a.programme_id || fs.intake_id !== a.intake_id) {
        throw unprocessable('INVALID', 'Choose the approved fee structure for this intake.', [{ name: 'fee_structure_id', problem: 'not approved for this programme and intake' }])
      }
      const heads = (await db.query(`SELECT code, name, amount_paise, refundable FROM fee_head WHERE fee_structure_id = $1 ORDER BY position`, [fs.id])).rows
      const rules = (await db.query(`SELECT seq, percent, due_kind, to_char(due_on, 'YYYY-MM-DD') AS due_on FROM instalment_rule WHERE fee_structure_id = $1 ORDER BY seq`, [fs.id])).rows
      const admissionDate = istDate(replyBy)
      let scholarships: { code: string; name: string; percent: number; applies_to_head: string }[] = []
      if (body.scholarship_code) {
        scholarships = (
          await db.query(
            `SELECT code, name, percent, applies_to_head FROM scholarship_rule
              WHERE code = $1 AND status = 'approved' AND (programme_id IS NULL OR programme_id = $2)
                AND valid_from <= $3::date AND (valid_to IS NULL OR valid_to >= $3::date)`,
            [body.scholarship_code, a.programme_id, todayIST()],
          )
        ).rows
        if (!scholarships.length) throw unprocessable('NO_SUCH_SCHOLARSHIP', `No approved scholarship ${body.scholarship_code} applies today.`)
      }
      let plan
      try {
        plan = feePlan({ heads, instalments: rules, scholarships, admissionDate })
      } catch (e) {
        if (e instanceof FeePlanError) throw unprocessable('INVALID_FEE_PLAN', e.message)
        throw e
      }

      // Hold, plan and status change commit together, or not at all.
      await db.query(`INSERT INTO seat_hold (section_id, application_id, expires_at) VALUES ($1, $2, $3)`, [section.id, a.id, replyBy])
      const fp = (
        await db.query(
          `INSERT INTO fee_plan (application_id, fee_structure_id, scholarship_code, total_paise, scholarship_paise, payable_paise, refundable_paise)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [a.id, fs.id, body.scholarship_code ?? null, plan.total_paise, plan.scholarship_paise, plan.payable_paise, plan.refundable_paise],
        )
      ).rows[0]
      for (const i of plan.instalments) {
        await db.query(`INSERT INTO fee_plan_instalment (fee_plan_id, seq, due_on, amount_paise) VALUES ($1, $2, $3, $4)`, [fp.id, i.seq, i.due, i.amount_paise])
      }
      await setStatus(db, a, 'offered', ['eligible'])
      await audit(db, 'offer.approve', { type: 'application', id: a.id }, {
        before: { status: 'eligible' },
        after: { status: 'offered', section: section.code, reply_by: body.reply_by, payable_paise: plan.payable_paise, scholarship: body.scholarship_code ?? null },
      })
      await publish(db, 'offer_made', { type: 'application', id: a.id }, { application_no: a.application_no, section: section.code, reply_by: body.reply_by })
      return offerView(db, await loadApp(db, no))
    })
  })

  app.post('/api/v1/applications/:no/accept', { config: { access: 'application.write' } }, async (req) => {
    const { no } = z.object({ no: z.string().max(30) }).parse(req.params)
    const seen = ifMatch(req)
    return withTx(req.ctx(), async (db) => {
      const a = await loadApp(db, no, true)
      checkVersion(a, seen)
      await acceptOffer(db, a)
      return applicationView(db, await loadApp(db, no))
    })
  })

  /** Normally called by Campus Finance when the first instalment is paid (Phase 4). */
  app.post('/api/v1/applications/:no/enroll', { config: { access: 'offer.approve' } }, async (req) => {
    const { no } = z.object({ no: z.string().max(30) }).parse(req.params)
    return withTx(req.ctx(), async (db) => {
      const a = await loadApp(db, no)
      await enroll(db, a.id)
      return applicationView(db, await loadApp(db, no))
    })
  })
}
