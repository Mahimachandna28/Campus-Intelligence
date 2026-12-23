import type { FastifyInstance } from 'fastify'
import { can, type Permission } from '../../auth/permissions.js'
import type { Db } from '../../db/pool.js'
import { withTx } from '../../db/tx.js'

type Stuck = { id: string; kind: string; who: string; office: string; owner: string | null; days: number; next: string; href: string }
type Approval = {
  id: string
  kind: string
  title: string
  detail: string
  href: string
  /** How to decide from the overview; absent when the decision needs the full screen. */
  decide?: { path: string; version: number | null; reject: boolean }
  /** The current user asked for it: someone else must decide. */
  own: boolean
}

const STAGES = [
  { stage: 'New', statuses: ['draft', 'submitted'], hue: '#8F93A3' },
  { stage: 'Documents', statuses: ['in_review'], hue: '#3DDBD9' },
  { stage: 'Review', statuses: ['eligible', 'not_eligible'], hue: '#B79CFF' },
  { stage: 'Offered', statuses: ['offered', 'accepted'], hue: '#FFB020' },
  { stage: 'Enrolled', statuses: ['enrolled'], hue: '#7EE081' },
]
const NEXT: Record<string, string> = {
  submitted: 'Start the document check',
  in_review: 'Documents still to check',
  eligible: 'Recommend or decide on an offer',
  not_eligible: 'Registrar to confirm or ask for more',
  offered: 'Waiting for the reply and first instalment',
  accepted: 'First instalment not yet matched',
}

const days = (d: string | Date) => Math.max(0, Math.floor((Date.now() - new Date(d).getTime()) / 86_400_000))

/**
 * The registrar's overview (CI-S1), built from live records. Each part
 * appears only for roles that may see it, so the same screen serves every office.
 */
export async function overview(db: Db, roles: string[], userId: string) {
  const may = (p: Permission) => can(roles, p)
  const out: { pipeline?: unknown; seats?: unknown; unmatched?: unknown; stuck: Stuck[]; approvals: Approval[]; reports: Record<string, unknown> } = { stuck: [], approvals: [], reports: {} }

  if (may('application.read')) {
    const counts = Object.fromEntries((await db.query(`SELECT status, count(*)::int AS n FROM application GROUP BY status`)).rows.map((r) => [r.status, r.n]))
    const people = (
      await db.query(
        `SELECT status, application_no AS no, full_name AS name, status_changed_at FROM (
           SELECT a.*, row_number() OVER (PARTITION BY a.status ORDER BY a.status_changed_at) AS k FROM application a) x WHERE k <= 6`,
      )
    ).rows
    out.pipeline = STAGES.map((s) => ({
      stage: s.stage,
      hue: s.hue,
      count: s.statuses.reduce((a, x) => a + (counts[x] ?? 0), 0),
      people: people.filter((p) => s.statuses.includes(p.status)).slice(0, 6).map((p) => ({ no: p.no, name: p.name, days: days(p.status_changed_at) })),
    }))
    // Free seats = capacity − enrolled − active holds (PRD CI-M1 G).
    out.seats = (
      await db.query(
        `SELECT s.code, s.capacity,
                (SELECT count(*) FROM student st WHERE st.section_id = s.id AND st.status = 'active')::int AS enrolled,
                (SELECT count(*) FROM seat_hold h WHERE h.section_id = s.id AND h.status = 'active' AND h.expires_at > now())::int AS holds
           FROM section s JOIN intake i ON i.id = s.intake_id WHERE i.status = 'open' ORDER BY s.code`,
      )
    ).rows
    const apps = (
      await db.query(
        `SELECT a.application_no, a.full_name, a.status, a.status_changed_at, u.full_name AS owner,
                (SELECT count(*)::int FROM application_document d WHERE d.application_id = a.id AND d.status = 'returned') AS returned
           FROM application a LEFT JOIN app_user u ON u.id = a.owner_id
          WHERE a.status IN ('submitted', 'in_review', 'eligible', 'not_eligible', 'offered', 'accepted') AND a.status_changed_at < now() - interval '3 days'
          ORDER BY a.status_changed_at LIMIT 8`,
      )
    ).rows
    for (const a of apps)
      out.stuck.push({ id: a.application_no, kind: 'application', who: a.full_name, office: 'Admissions', owner: a.owner, days: days(a.status_changed_at), next: a.returned ? `${a.returned} document${a.returned > 1 ? 's' : ''} returned, waiting for a new copy` : NEXT[a.status], href: `/app/admissions/${a.application_no}` })
    const won = (await db.query(`SELECT count(*) FILTER (WHERE status = 'enrolled')::int AS enrolled, count(*) FILTER (WHERE status NOT IN ('draft'))::int AS applied FROM application`)).rows[0]
    out.reports.admissions = { applied: won.applied, enrolled: won.enrolled, conversion: won.applied ? Math.round((won.enrolled / won.applied) * 1000) / 10 : 0 }
  }
  if (may('offer.approve')) {
    const recs = (
      await db.query(
        `SELECT a.application_no, a.full_name, a.version, a.eligibility, p.code AS programme, a.recommended_by
           FROM application a JOIN programme p ON p.id = a.programme_id WHERE a.status = 'eligible' AND a.recommended_by IS NOT NULL ORDER BY a.recommended_at LIMIT 10`,
      )
    ).rows
    for (const a of recs)
      out.approvals.push({ id: `offer:${a.application_no}`, kind: 'Offer', title: `${a.full_name} · ${a.programme}`, detail: 'Recommended for an offer: choose the section and fee plan', href: `/app/admissions/${a.application_no}`, own: a.recommended_by === userId })
  }

  if (may('payment.read')) {
    const pays = (
      await db.query(`SELECT id, bank_reference, amount_paise, payer_name, best_score, status_changed_at FROM payment WHERE status = 'queued' AND status_changed_at < now() - interval '1 day' ORDER BY status_changed_at LIMIT 6`)
    ).rows
    out.unmatched = (
      await db.query(
        `SELECT b.label, coalesce(sum(p.amount_paise), 0)::bigint AS paise, count(p.id)::int AS n
           FROM (VALUES (1, '0–2 days', 0, 3), (2, '3–7 days', 3, 8), (3, '8–30 days', 8, 31), (4, '30+ days', 31, 100000)) b(k, label, lo, hi)
           LEFT JOIN payment p ON p.status = 'queued' AND (current_date - p.value_date) >= b.lo AND (current_date - p.value_date) < b.hi
          GROUP BY b.k, b.label ORDER BY b.k`,
      )
    ).rows.map((r) => ({ label: r.label, paise: Number(r.paise), n: r.n }))
    for (const p of pays)
      out.stuck.push({ id: p.bank_reference, kind: 'payment', who: `₹${(Number(p.amount_paise) / 100).toLocaleString('en-IN')} · ${p.payer_name ?? 'unknown payer'}`, office: 'Accounts', owner: null, days: days(p.status_changed_at), next: p.best_score != null && p.best_score >= 50 ? `Uncertain match · score ${p.best_score}` : `No likely student${p.best_score != null ? ` · best score ${p.best_score}` : ''}`, href: '/app/finance' })
  }
  if (may('report.collection')) {
    const c = (
      await db.query(
        `SELECT coalesce(sum(amount_paise) FILTER (WHERE issued_at >= date_trunc('month', now())), 0)::bigint AS month, coalesce(sum(amount_paise) FILTER (WHERE issued_at >= current_date - 29), 0)::bigint AS total, count(*)::int AS receipts
           FROM receipt WHERE status = 'issued'`,
      )
    ).rows[0]
    const due = (await db.query(`SELECT coalesce(sum(amount_paise - paid_paise), 0)::bigint AS due FROM fee_plan_instalment i JOIN fee_plan f ON f.id = i.fee_plan_id WHERE f.status = 'active' AND i.due_on <= current_date AND i.paid_paise < i.amount_paise`)).rows[0]
    const series = (
      await db.query(
        `SELECT to_char(d, 'DD Mon') AS day, coalesce((SELECT sum(amount_paise) FROM receipt r WHERE r.status = 'issued' AND (r.issued_at AT TIME ZONE 'Asia/Kolkata')::date = d::date), 0)::bigint AS paise
           FROM generate_series(current_date - 29, current_date, interval '1 day') d ORDER BY d`,
      )
    ).rows.map((r) => ({ day: r.day, paise: Number(r.paise) }))
    out.reports.collection = { month_paise: Number(c.month), total_paise: Number(c.total), receipts: c.receipts, overdue_paise: Number(due.due), series }
  }
  if (may('finance.approve') || may('finance.propose')) {
    const reqs = (
      await db.query(
        `SELECT r.id, r.kind, r.amount_paise, r.reason, r.version, r.created_by, a.full_name
           FROM finance_request r
           LEFT JOIN fee_plan_instalment i ON i.id = r.instalment_id LEFT JOIN fee_plan f ON f.id = i.fee_plan_id
           LEFT JOIN payment p ON p.id = r.payment_id
           LEFT JOIN application a ON a.id = coalesce(r.application_id, f.application_id, p.best_application_id)
          WHERE r.status = 'pending' ORDER BY r.created_at LIMIT 10`,
      )
    ).rows
    for (const r of reqs) {
      const own = r.created_by === userId
      if (!may('finance.approve') && !own) continue
      out.approvals.push({
        id: `finance:${r.id}`,
        kind: r.kind[0].toUpperCase() + r.kind.slice(1),
        title: `${r.full_name ?? 'Payment'}${r.amount_paise ? ` · ₹${(Number(r.amount_paise) / 100).toLocaleString('en-IN')}` : ''}`,
        detail: r.reason,
        href: '/app/finance',
        decide: may('finance.approve') && !own ? { path: `/finance-requests/${r.id}/decision`, version: r.version, reject: true } : undefined,
        own,
      })
    }
  }

  if (may('timetable.draft') || may('timetable.approve')) {
    const vs = (
      await db.query(
        `SELECT v.id, v.number, v.status, v.label, v.hard_conflicts, v.unplaced_h, v.version, v.submitted_by, v.submitted_at, v.updated_at, v.checked, i.code AS intake
           FROM timetable_version v JOIN intake i ON i.id = v.intake_id WHERE v.status IN ('draft', 'submitted') ORDER BY v.number`,
      )
    ).rows
    for (const v of vs) {
      if (v.status === 'draft' && may('timetable.draft') && (v.hard_conflicts > 0 || v.unplaced_h > 0))
        out.stuck.push({ id: `TT-v${v.number}`, kind: 'timetable', who: `${v.intake} · version ${v.number}`, office: 'Timetable', owner: null, days: days(v.updated_at), next: `${v.hard_conflicts} hard conflict${v.hard_conflicts === 1 ? '' : 's'}${v.unplaced_h ? `, ${v.unplaced_h} h not placed` : ''}`, href: '/app/timetable' })
      if (v.status === 'submitted' && (may('timetable.approve') || v.submitted_by === userId)) {
        const changed = (v.checked?.changed_ids ?? []).length
        out.approvals.push({
          id: `timetable:${v.id}`,
          kind: 'Timetable',
          title: `${v.intake} · version ${v.number}`,
          detail: `${v.hard_conflicts} hard conflicts · ${changed} of ${v.checked?.meetings ?? '?'} meetings changed`,
          href: '/app/timetable',
          decide: may('timetable.approve') && v.submitted_by !== userId ? { path: `/timetables/${v.id}/decision`, version: v.version, reject: true } : undefined,
          own: v.submitted_by === userId,
        })
      }
    }
  }

  if (may('workload.read') || may('workload.exception.approve')) {
    const ex = (
      await db.query(
        `SELECT e.id, e.extra_hours, e.reason, e.version, e.created_by, t.full_name FROM load_exception e JOIN teacher t ON t.id = e.teacher_id WHERE e.status = 'pending' ORDER BY e.created_at`,
      )
    ).rows
    for (const e of ex)
      out.approvals.push({
        id: `exception:${e.id}`,
        kind: 'Load exception',
        title: `${e.full_name} · +${e.extra_hours} h`,
        detail: e.reason,
        href: '/app/faculty',
        decide: may('workload.exception.approve') && e.created_by !== userId ? { path: `/load-exceptions/${e.id}/decision`, version: e.version, reject: true } : undefined,
        own: e.created_by === userId,
      })
    const reps = (await db.query(`SELECT r.id, r.message, r.created_at, t.full_name FROM workload_report r JOIN teacher t ON t.id = r.teacher_id WHERE r.status = 'open' ORDER BY r.created_at LIMIT 5`)).rows
    for (const r of reps) out.stuck.push({ id: `WL-${String(r.id).slice(0, 4)}`, kind: 'workload', who: r.full_name, office: 'Faculty', owner: null, days: days(r.created_at), next: `Teacher reported: ${r.message.slice(0, 60)}`, href: '/app/faculty' })
  }

  if (may('notice.send') || may('notice.approve')) {
    const ns = (await db.query(`SELECT id, title, sent_by, counts, status, created_at FROM notice WHERE status IN ('needs_approval', 'sending') ORDER BY created_at`)).rows
    for (const n of ns) {
      if (n.status === 'needs_approval' && (may('notice.approve') || n.sent_by === userId)) {
        const own = n.sent_by === userId
        out.approvals.push({ id: `notice:${n.id}`, kind: 'Notice', title: n.title, detail: 'More than 100 guardians, or urgent', href: '/app/parents', decide: may('notice.approve') && !own ? { path: `/notices/${n.id}/approve`, version: null, reject: false } : undefined, own })
      }
      const bad = (n.counts?.delayed ?? 0) + (n.counts?.failed ?? 0)
      if (n.status === 'sending' && bad) out.stuck.push({ id: `N-${String(n.id).slice(0, 4)}`, kind: 'notice', who: n.title, office: 'Communication', owner: null, days: days(n.created_at), next: `${bad} e-mail${bad > 1 ? 's' : ''} delayed: guardians see it in the portal`, href: '/app/parents' })
    }
  }
  if (may('guardian_contact.read')) {
    const cs = (await db.query(`SELECT c.id, c.subject, c.office, c.due_at, g.full_name FROM conversation c LEFT JOIN guardian g ON g.id = c.guardian_id WHERE c.status = 'open' AND c.due_at < now() ORDER BY c.due_at LIMIT 5`)).rows
    for (const c of cs) out.stuck.push({ id: `C-${String(c.id).slice(0, 4)}`, kind: 'conversation', who: c.full_name ?? c.subject, office: c.office.replace(' office', ''), owner: null, days: days(c.due_at), next: `Answer overdue: ${c.subject.slice(0, 50)}`, href: '/app/parents' })
  }

  out.stuck.sort((a, b) => b.days - a.days)
  // What this person can decide right here first, then what needs its screen, then their own requests.
  const rank = (a: Approval) => (a.own ? 2 : a.decide ? 0 : 1)
  out.approvals.sort((a, b) => rank(a) - rank(b))
  return out
}

export async function overviewRoutes(app: FastifyInstance) {
  app.get('/api/v1/overview', { config: { access: 'overview.read' } }, async (req) => withTx(req.ctx(), (db) => overview(db, req.auth!.roles, req.auth!.userId)))
}
