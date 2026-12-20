import type { Db } from '../../db/pool.js'
import { conflict, notFound } from '../../lib/errors.js'
import { signedUrl } from '../../lib/storage.js'

// Status path (PRD §6.1 G): draft → submitted → in_review → eligible or
// not_eligible → offered → accepted → enrolled. Side exits: withdrawn, expired
// (and rejected, a registrar's decision).
export const STATUSES = ['draft', 'submitted', 'in_review', 'eligible', 'not_eligible', 'offered', 'accepted', 'enrolled', 'rejected', 'withdrawn', 'expired'] as const
export type Status = (typeof STATUSES)[number]
export const CLOSED: readonly Status[] = ['enrolled', 'rejected', 'withdrawn', 'expired']

export const DOCUMENT_LABELS: Record<string, string> = {
  class_12_marksheet: 'Class 12 mark sheet',
  photo: 'Photo',
  identity: 'Identity document',
  transfer_certificate: 'Transfer certificate',
}
export const docLabel = (k: string) => DOCUMENT_LABELS[k] ?? k.replace(/_/g, ' ')

/** Today in India, as YYYY-MM-DD: dates in rules and fee plans are Indian calendar days. */
export const todayIST = (now = new Date()) => new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10)

export const APP_COLUMNS = `a.id, a.application_no, a.enquiry_id, a.programme_id, a.intake_id, a.full_name,
  to_char(a.date_of_birth, 'YYYY-MM-DD') AS date_of_birth, a.mobile, a.address, a.class_12_percent, a.identity_last4,
  a.guardian, a.status, a.status_changed_at, a.channel, a.owner_id, to_char(a.next_contact_on, 'YYYY-MM-DD') AS next_contact_on,
  a.eligibility, a.recommended_by, a.recommended_at, a.decision_reason, a.version, a.created_at, a.updated_at`

export type AppRow = {
  id: string
  application_no: string
  programme_id: string
  intake_id: string
  full_name: string
  date_of_birth: string
  mobile: string
  class_12_percent: number | null
  guardian: Record<string, unknown> | null
  status: Status
  status_changed_at: Date
  owner_id: string | null
  eligibility: { outcome: string; checked_at: string; results: { passed: boolean | null; explanation: string }[] } | null
  recommended_by: string | null
  decision_reason: string | null
  version: number
  [k: string]: unknown
}

export type DocRow = { id: string; kind: string; status: 'uploaded' | 'verified' | 'returned' | 'replaced'; return_reason: string | null; [k: string]: unknown }

/** Loads by number (APP-2026-0187); FOR UPDATE when the caller is about to change it. */
export async function loadApp(db: Db, no: string, lock = false): Promise<AppRow> {
  const { rows } = await db.query(`SELECT ${APP_COLUMNS} FROM application a WHERE a.application_no = $1 ${lock ? 'FOR UPDATE' : ''}`, [no])
  if (!rows[0]) throw notFound('No application with this number.')
  return rows[0]
}

export async function currentDocs(db: Db, applicationId: string): Promise<DocRow[]> {
  const { rows } = await db.query(
    `SELECT id, kind, status, return_reason, mime, size_bytes, original_name, sha256, file_key, suggested, fields,
            verified_by, verified_at, version, created_at
       FROM application_document WHERE application_id = $1 AND status <> 'replaced' ORDER BY created_at`,
    [applicationId],
  )
  return rows
}

export async function requiredDocs(db: Db, programmeId: string): Promise<string[]> {
  return (await db.query('SELECT required_documents FROM programme WHERE id = $1', [programmeId])).rows[0]?.required_documents ?? []
}

/** The checklist: every required kind with its state, plus any extra uploads. */
export function checklist(required: string[], docs: DocRow[]) {
  const byKind = new Map(docs.map((d) => [d.kind, d]))
  return required.map((kind) => {
    const d = byKind.get(kind)
    return { kind, label: docLabel(kind), status: (d?.status ?? 'missing') as DocRow['status'] | 'missing', return_reason: d?.return_reason ?? null, document_id: d?.id ?? null }
  })
}

/** The one line a board card shows: what someone must do next (PRD §6.1 J). */
export function nextAction(app: AppRow, list: ReturnType<typeof checklist>, extra: { reply_by?: string | null; student_no?: string | null } = {}) {
  const missing = list.filter((c) => c.status === 'missing')
  const returned = list.filter((c) => c.status === 'returned')
  const waiting = list.filter((c) => c.status === 'uploaded')
  switch (app.status) {
    case 'draft':
      return missing.length ? `Waiting for: ${missing.map((m) => m.label).join(', ')}` : 'Ready to submit'
    case 'submitted':
    case 'in_review':
      if (returned.length) return `${returned.map((r) => r.label).join(', ')} returned`
      if (waiting.length) return `Verify ${waiting.length} document${waiting.length > 1 ? 's' : ''}`
      if (missing.length) return `Waiting for: ${missing.map((m) => m.label).join(', ')}`
      if (app.eligibility?.outcome === 'rule_failed') return 'A rule failed: confirm or ask for more information'
      return 'Check eligibility'
    case 'eligible':
      return app.recommended_by ? 'Registrar decides on the offer' : 'Recommend an offer'
    case 'not_eligible':
      return `Not eligible: ${app.decision_reason ?? 'see rule results'}`
    case 'offered':
      return extra.reply_by ? `Reply due by ${new Date(extra.reply_by).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })}` : 'Waiting for a reply'
    case 'accepted':
      return 'First instalment due'
    case 'enrolled':
      return extra.student_no ? `Enrolled as ${extra.student_no}` : 'Enrolled'
    default:
      return app.decision_reason ? `Closed: ${app.decision_reason}` : 'Closed'
  }
}

/** What the applicant sees at the top of their page (PRD §6.1 J). */
export function applicantNextStep(app: AppRow, list: ReturnType<typeof checklist>) {
  const returned = list.filter((c) => c.status === 'returned')
  const missing = list.filter((c) => c.status === 'missing')
  if (returned.length) return `Please upload a clearer ${returned[0].label.toLowerCase()}: ${returned[0].return_reason}`
  if (app.status === 'draft') return missing.length ? `Upload your ${missing.map((m) => m.label.toLowerCase()).join(', ')}.` : 'Everything is here. Submit your application.'
  if (['submitted', 'in_review'].includes(app.status)) return missing.length ? `Upload your ${missing.map((m) => m.label.toLowerCase()).join(', ')}.` : 'We are checking your documents. Nothing to do for now.'
  if (app.status === 'eligible') return 'You meet the rules. The registrar will decide on your offer soon.'
  if (app.status === 'offered') return 'You have an offer. Accept it before the reply date to keep your seat.'
  if (app.status === 'accepted') return 'Pay the first instalment to confirm your seat.'
  if (app.status === 'enrolled') return 'Welcome! You are enrolled.'
  if (app.status === 'not_eligible') return `Your application does not meet a rule: ${app.decision_reason ?? ''}`.trim()
  return 'This application is closed.'
}

/** Moves along the status path; any other move is a 409 the screen can explain. */
export async function setStatus(db: Db, app: AppRow, to: Status, allowedFrom: readonly Status[], extra: Record<string, unknown> = {}) {
  if (!allowedFrom.includes(app.status)) {
    throw conflict('WRONG_STATUS', `This application is ${app.status.replace('_', ' ')}, so it cannot become ${to.replace('_', ' ')}.`, { status: app.status })
  }
  const cols = Object.keys(extra)
  const sets = cols.map((c, i) => `${c} = $${i + 3}`)
  await db.query(
    `UPDATE application SET status = $2, status_changed_at = now(), version = version + 1${sets.length ? ', ' + sets.join(', ') : ''} WHERE id = $1`,
    [app.id, to, ...cols.map((c) => extra[c])],
  )
  app.status = to
  app.version += 1
}

/** Document as staff see it, with a five-minute link to the file. */
export const docView = (d: DocRow) => ({
  id: d.id,
  kind: d.kind,
  label: docLabel(d.kind),
  status: d.status,
  mime: d.mime,
  size_bytes: d.size_bytes,
  original_name: d.original_name,
  suggested: d.suggested,
  fields: d.fields,
  return_reason: d.return_reason,
  verified_by: d.verified_by,
  verified_at: d.verified_at,
  version: d.version,
  uploaded_at: d.created_at,
  url: signedUrl(String(d.file_key), String(d.mime)),
})

/** The If-Match version must be the one on the row, or someone else saved first. */
export function checkVersion(app: { version: number }, seen: number) {
  if (app.version !== seen) {
    throw conflict('VERSION_CHANGED', 'Someone else changed this application. Reload to see their change.', { current_version: app.version })
  }
}
