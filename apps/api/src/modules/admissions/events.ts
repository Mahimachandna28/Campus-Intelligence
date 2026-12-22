import { audit } from '../../lib/audit.js'
import { ApiError } from '../../lib/errors.js'
import { publish } from '../../lib/outbox.js'
import { on } from '../../worker/registry.js'
import { loadApp } from './common.js'
import { acceptOffer, enroll } from './offers.js'

/**
 * Admissions waits for Campus Finance (PRD §6.4 H): when the first instalment
 * is paid, an accepted offer becomes a student. Paying the first instalment
 * of an offer that was not yet accepted counts as accepting it. If the seat
 * is gone (withdrawn, expired), nobody is enrolled and finance is told, so
 * the money can be refunded or moved.
 */
on('first_instalment_paid', async (db, e) => {
  if (!e.aggregate_id) return
  const no = (await db.query(`SELECT application_no FROM application WHERE id = $1`, [e.aggregate_id])).rows[0]?.application_no
  if (!no) return
  const a = await loadApp(db, no, true)
  try {
    if (a.status === 'offered') await acceptOffer(db, a)
    if (a.status === 'accepted') {
      const s = await enroll(db, a.id)
      await audit(db, 'student.enroll_on_payment', { type: 'application', id: a.id }, { after: { student_no: s.student_no, receipt_no: e.payload.receipt_no ?? null } })
      return
    }
    if (a.status === 'enrolled') return
    throw new ApiError(409, 'WRONG_STATUS', `The application is ${a.status.replace('_', ' ')}.`)
  } catch (err) {
    if (!(err instanceof ApiError)) throw err
    await publish(db, 'payment_needs_attention', { type: 'application', id: a.id }, { application_no: no, reason: err.message, receipt_no: e.payload.receipt_no ?? null })
    await audit(db, 'student.enroll_blocked', { type: 'application', id: a.id }, { after: { reason: err.message } })
  }
})
