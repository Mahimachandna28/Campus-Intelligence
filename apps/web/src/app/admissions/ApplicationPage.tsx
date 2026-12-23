import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { AlertTriangle, ArrowLeft, Check, CircleDashed, FileWarning, Loader2, RotateCcw, Upload, X } from 'lucide-react'
import { api, ApiError, upload } from '../../lib/api'
import { useSession } from '../../lib/session'
import { PATH, STATUS_LABEL, type Application, type ChecklistItem, type Doc } from './types'
import { DocumentDesk, type ReadResult } from './DocumentDesk'
import { OfferPanel } from './OfferPanel'
import { Action, Panel } from './ui'

/**
 * One application (PRD CI-S2): the document beside the facts, the rules with
 * their results, and the next step for whoever is looking: the officer checks
 * and recommends, the registrar offers a seat or decides.
 */
export default function ApplicationPage() {
  const { no = '' } = useParams()
  const { can } = useSession()
  const [app, setApp] = useState<Application | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'bad' } | null>(null)

  const load = useCallback(async () => {
    try {
      const a = await api<Application>(`/applications/${encodeURIComponent(no)}`)
      setApp(a)
      setError(null)
    } catch (e) {
      setError(e as ApiError)
    }
  }, [no])

  useEffect(() => {
    load()
  }, [load])

  // Show the first document that needs someone, else the first one.
  useEffect(() => {
    if (!app || (selected && app.checklist.some((c) => c.kind === selected))) return
    const first = app.checklist.find((c) => c.status === 'uploaded') ?? app.checklist.find((c) => c.status === 'returned') ?? app.checklist[0]
    setSelected(first?.kind ?? null)
  }, [app, selected])

  const flash = (text: string, tone: 'ok' | 'bad' = 'ok') => {
    setToast({ text, tone })
    setTimeout(() => setToast(null), 3800)
  }

  /** Every action returns the whole application; a stale version reloads it. */
  const act = async (label: string, run: () => Promise<Application>, done?: string) => {
    setBusy(label)
    try {
      const next = await run()
      setApp(next)
      if (done) flash(done)
      return next
    } catch (e) {
      const err = e as ApiError
      flash(err.message, 'bad')
      if (err.code === 'VERSION_CHANGED') load()
      throw err
    } finally {
      setBusy(null)
    }
  }
  const post = (path: string, body?: unknown, version = app?.version) => api<Application>(`/applications/${encodeURIComponent(no)}${path}`, { method: 'POST', body, version })

  if (error && !app) {
    return (
      <div className="mx-auto max-w-3xl px-6 py-24 text-center">
        <FileWarning className="mx-auto text-coral" size={40} />
        <p className="font-display mt-4 text-3xl">{error.status === 404 ? 'No application with this number' : 'Could not open this application'}</p>
        <p className="mt-2 text-mute">{error.message}</p>
        <Link to="/app/admissions" className="mt-6 inline-flex items-center gap-2 text-teal">
          <ArrowLeft size={15} /> Back to the board
        </Link>
      </div>
    )
  }
  if (!app) return <Loader2 className="mx-auto mt-32 animate-spin text-mute" />

  const officer = can('application.write')
  const verifier = can('document.verify')
  const registrar = can('offer.approve')
  const open = !['enrolled', 'rejected', 'withdrawn', 'expired'].includes(app.status)
  const doc = app.documents.find((d) => d.kind === selected) ?? null
  const item = app.checklist.find((c) => c.kind === selected) ?? null
  const allVerified = app.checklist.every((c) => c.status === 'verified')

  return (
    <div className="mx-auto max-w-[1500px] px-5 py-8 md:px-8">
      <Link to="/app/admissions" className="inline-flex items-center gap-2 text-sm text-mute hover:text-paper">
        <ArrowLeft size={14} /> Board
      </Link>

      <div className="mt-4 flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.3em] text-mute">
            {app.application_no} · {app.programme} · intake {app.intake}
          </p>
          <motion.h1 key={app.full_name} initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} className="font-display mt-2 text-4xl leading-none md:text-6xl">
            {app.full_name}
          </motion.h1>
          <AnimatePresence mode="wait">
            <motion.p key={app.next_action} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 8 }} className="mt-3 text-lg text-teal" data-testid="next-action">
              {app.next_action}
            </motion.p>
          </AnimatePresence>
        </div>
        {app.student_no && (
          <motion.div initial={{ scale: 0.6, rotate: -8, opacity: 0 }} animate={{ scale: 1, rotate: -3, opacity: 1 }} transition={{ type: 'spring', stiffness: 200, damping: 12 }} className="rounded-2xl border-2 border-leaf px-5 py-3 text-leaf">
            <p className="font-mono text-[10px] uppercase tracking-[0.3em]">Student</p>
            <p className="font-display text-3xl">{app.student_no}</p>
          </motion.div>
        )}
      </div>

      <StatusThread status={app.status} />

      <div className="mt-8 grid gap-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <div className="flex flex-col gap-4">
          <Checklist items={app.checklist} selected={selected} onSelect={setSelected} />
          <DocumentDesk
            key={doc?.id ?? selected ?? 'none'}
            app={app}
            item={item}
            doc={doc}
            canVerify={verifier && ['submitted', 'in_review'].includes(app.status)}
            canUpload={officer && ['draft', 'submitted', 'in_review'].includes(app.status)}
            busy={busy}
            onVerify={(d: Doc, fields) =>
              act('verify', () => api<Application>(`/applications/${encodeURIComponent(no)}/documents/${d.id}/verify`, { method: 'POST', body: { fields }, version: d.version })).then((a) => {
                if (a.name_differs) flash('Verified. The name on the document differs from the application: check it is the same person.', 'bad')
                else flash(`${d.label} verified`)
              })
            }
            onReturn={(d: Doc, reason) => act('return', () => api<Application>(`/applications/${encodeURIComponent(no)}/documents/${d.id}/return`, { method: 'POST', body: { reason }, version: d.version }), `${d.label} returned to the applicant`)}
            onRead={async (d: Doc) => {
              setBusy('read')
              try {
                const r = await api<ReadResult>(`/ai/applications/${encodeURIComponent(no)}/documents/${d.id}/read`, { method: 'POST' })
                await load()
                return r
              } catch (e) {
                flash((e as ApiError).message, 'bad')
                return null
              } finally {
                setBusy(null)
              }
            }}
            onUpload={(kind, file) =>
              // The upload answers with the document alone; reload the application around it.
              act('upload', async () => {
                await upload<Doc>(`/applications/${encodeURIComponent(no)}/documents`, kind, file)
                return api<Application>(`/applications/${encodeURIComponent(no)}`)
              }, 'File uploaded')
            }
          />
        </div>

        <div className="flex flex-col gap-4">
          {open && officer && (
            <Panel title="Next step" hue="#3DDBD9">
              <div className="flex flex-wrap gap-2">
                {app.status === 'draft' && <Action label="Submit for review" busy={busy === 'submit'} onClick={() => act('submit', () => post('/submit'), 'Submitted').catch(() => {})} />}
                {['submitted', 'in_review'].includes(app.status) && (
                  <Action label="Check eligibility" busy={busy === 'eligibility'} disabled={!allVerified} hint={allVerified ? undefined : 'Verify every document first'} onClick={() => act('eligibility', () => post('/check-eligibility')).catch(() => {})} />
                )}
                {app.status === 'eligible' && !app.recommended_by && <Action label="Recommend an offer" busy={busy === 'recommend'} onClick={() => act('recommend', () => post('/recommend'), 'Recommended to the registrar').catch(() => {})} />}
                {app.status === 'eligible' && app.recommended_by && <p className="text-sm text-paper/60">Recommended. The registrar decides on the offer.</p>}
                {app.status === 'offered' && <Action label="Applicant accepts the offer" busy={busy === 'accept'} onClick={() => act('accept', () => post('/accept'), 'Offer accepted').catch(() => {})} />}
                {app.status === 'accepted' && <p className="text-sm text-paper/60">Waiting for the first instalment. Campus Finance confirms the payment.</p>}
              </div>
              <Withdraw busy={busy === 'withdraw'} onWithdraw={(reason) => act('withdraw', () => post('/withdraw', { reason }), 'Application withdrawn').catch(() => {})} />
            </Panel>
          )}

          {registrar && (
            <OfferPanel
              app={app}
              busy={busy}
              onOffer={(body) => act('offer', async () => (await api<{ application: Application }>(`/applications/${encodeURIComponent(no)}/offer`, { method: 'POST', body, version: app.version })).application, 'Offer made. The seat is held until the reply date.')}
              onDecide={(decision, reason) => act('decide', () => post('/decide', { decision, reason }), 'Decision saved')}
              onEnroll={() => act('enroll', () => post('/enroll', undefined, undefined), 'Enrolled')}
            />
          )}

          {app.fee_plan && <FeePlan plan={app.fee_plan} hold={app.seat_hold} />}
          <Eligibility app={app} />
          <Facts app={app} />
        </div>
      </div>

      <AnimatePresence>
        {toast && (
          <motion.div
            initial={{ opacity: 0, y: 30, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20 }}
            role="status"
            className={`fixed bottom-24 left-1/2 z-[70] max-w-[90vw] -translate-x-1/2 rounded-full px-5 py-3 text-sm font-medium shadow-2xl md:bottom-8 ${toast.tone === 'ok' ? 'bg-leaf text-ink' : 'bg-coral text-ink'}`}
          >
            {toast.text}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/** The path from draft to enrolled as one thread; the bead slides to where the application is. */
function StatusThread({ status }: { status: Application['status'] }) {
  const at = PATH.indexOf(status)
  const off = at === -1
  return (
    <div className="mt-8 overflow-x-auto pb-2">
      <div className="relative flex min-w-[640px] items-center justify-between px-3">
        <div className="absolute left-3 right-3 top-[7px] h-px bg-paper/15" />
        <motion.div className="absolute left-3 top-[7px] h-px bg-teal" initial={{ width: 0 }} animate={{ width: off ? 0 : `calc(${(at / (PATH.length - 1)) * 100}% - ${(at / (PATH.length - 1)) * 24}px)` }} transition={{ duration: 1, ease: [0.16, 1, 0.3, 1] }} />
        {PATH.map((s, i) => (
          <div key={s} className="relative flex flex-col items-center gap-2">
            <motion.span
              className="h-[15px] w-[15px] rounded-full border-2"
              animate={{ background: !off && i <= at ? '#3DDBD9' : '#0A0B10', borderColor: !off && i <= at ? '#3DDBD9' : 'rgba(242,235,221,0.25)', scale: i === at ? 1.35 : 1 }}
              transition={{ delay: 0.08 * i }}
            />
            {i === at && <motion.span layoutId="thread-bead" className="absolute -top-1 h-[23px] w-[23px] rounded-full border border-teal/60" animate={{ scale: [1, 1.5, 1], opacity: [0.8, 0, 0.8] }} transition={{ repeat: Infinity, duration: 2 }} />}
            <span className={`font-mono text-[10px] uppercase tracking-[0.15em] ${i === at ? 'text-teal' : 'text-mute'}`}>{STATUS_LABEL[s]}</span>
          </div>
        ))}
      </div>
      {off && (
        <p className="mt-3 flex items-center gap-2 text-sm text-coral">
          <AlertTriangle size={14} /> {STATUS_LABEL[status]}
        </p>
      )}
    </div>
  )
}

const ITEM_STYLE: Record<ChecklistItem['status'], { hue: string; icon: typeof Check; word: string }> = {
  verified: { hue: '#7EE081', icon: Check, word: 'Verified' },
  uploaded: { hue: '#FFB020', icon: CircleDashed, word: 'To check' },
  returned: { hue: '#FF5D5D', icon: RotateCcw, word: 'Returned' },
  missing: { hue: '#8F93A3', icon: Upload, word: 'Missing' },
  replaced: { hue: '#8F93A3', icon: RotateCcw, word: 'Replaced' },
}

function Checklist({ items, selected, onSelect }: { items: ChecklistItem[]; selected: string | null; onSelect: (k: string) => void }) {
  return (
    <div className="grid grid-cols-2 gap-2 md:grid-cols-(--cols)" style={{ '--cols': `repeat(${items.length}, minmax(0, 1fr))` } as React.CSSProperties} role="tablist" aria-label="Documents">
      {items.map((c, i) => {
        const s = ITEM_STYLE[c.status]
        const on = selected === c.kind
        return (
          <motion.button
            key={c.kind}
            role="tab"
            aria-selected={on}
            onClick={() => onSelect(c.kind)}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: i * 0.05 }}
            className={`relative rounded-2xl border p-3 text-left transition-colors ${on ? 'border-paper/40 bg-ink-2' : 'hairline hover:bg-ink-2/60'}`}
          >
            {on && <motion.span layoutId="doc-tab" className="absolute inset-x-3 -bottom-px h-[2px] rounded-full" style={{ background: s.hue }} />}
            <span className="flex items-center gap-1.5 text-[11px]" style={{ color: s.hue }}>
              <motion.span key={c.status} initial={{ scale: 0, rotate: -90 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: 'spring', stiffness: 300, damping: 15 }}>
                <s.icon size={12} />
              </motion.span>
              {s.word}
            </span>
            <span className="mt-1 block text-sm leading-tight">{c.label}</span>
          </motion.button>
        )
      })}
    </div>
  )
}

function Facts({ app }: { app: Application }) {
  const rows: [string, string][] = [
    ['Date of birth', new Date(`${app.date_of_birth}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })],
    ['Mobile', app.mobile],
    ['Address', `${app.address.line1}, ${app.address.city}, ${app.address.state} ${app.address.pin_code}`],
    ['Class 12', app.class_12_percent === null ? 'Not yet from a verified mark sheet' : `${app.class_12_percent}%`],
    ['Identity', app.identity_last4 ? `ending ${app.identity_last4}` : '—'],
  ]
  if (app.guardian) rows.push(['Guardian', `${app.guardian.full_name} (${app.guardian.relation}) · ${app.guardian.mobile}`])
  return (
    <Panel title="Applicant" hue="#F2EBDD">
      <dl className="grid grid-cols-[110px_1fr] gap-x-4 gap-y-2.5 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-mute">{k}</dt>
            <dd className="text-paper/90">{v}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  )
}

function Eligibility({ app }: { app: Application }) {
  const e = app.eligibility
  const tone = !e ? '#8F93A3' : e.outcome === 'eligible' ? '#7EE081' : e.outcome === 'rule_failed' ? '#FF5D5D' : '#FFB020'
  return (
    <Panel title="Rules" hue={tone}>
      {!e && <p className="text-sm text-mute">Not checked yet. The rules run once every document is verified.</p>}
      {e && (
        <>
          <p className="mb-3 text-sm" style={{ color: tone }}>
            {e.outcome === 'eligible' ? 'Meets every rule.' : e.outcome === 'rule_failed' ? 'A rule failed. A person decides; the system never rejects alone.' : 'Some facts are missing.'}
            {e.rules_found === 0 && ' No approved rules were found for today.'}
          </p>
          <ul className="flex flex-col gap-2">
            {e.results.map((r, i) => (
              <motion.li key={r.kind} initial={{ opacity: 0, x: -12 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.1 + i * 0.12 }} className="flex items-start gap-3 rounded-xl bg-ink p-3">
                <motion.span
                  initial={{ scale: 0 }}
                  animate={{ scale: 1 }}
                  transition={{ delay: 0.25 + i * 0.12, type: 'spring', stiffness: 400, damping: 14 }}
                  className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-ink"
                  style={{ background: r.passed === null ? '#FFB020' : r.passed ? '#7EE081' : '#FF5D5D' }}
                >
                  {r.passed ? <Check size={12} /> : r.passed === null ? '?' : <X size={12} />}
                </motion.span>
                <div>
                  <p className="text-sm">{r.explanation}</p>
                  <p className="mt-0.5 text-[11px] text-mute">Source: {r.source}</p>
                </div>
              </motion.li>
            ))}
          </ul>
        </>
      )}
      {app.decision_reason && <p className="mt-3 text-sm text-paper/60">Last decision: {app.decision_reason}</p>}
    </Panel>
  )
}

function FeePlan({ plan, hold }: { plan: NonNullable<Application['fee_plan']>; hold: Application['seat_hold'] }) {
  const inr = (p: number) => `₹${Math.round(p / 100).toLocaleString('en-IN')}`
  return (
    <Panel title="Fee plan" hue="#7EE081">
      {hold && (
        <p className="mb-3 text-sm text-paper/70">
          Seat in <span className="text-paper">{hold.section}</span> {hold.status === 'active' ? `held until ${new Date(hold.expires_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })}` : hold.status}
        </p>
      )}
      <div className="grid grid-cols-3 gap-2 text-center">
        {[
          ['Total', plan.total_paise, '#F2EBDD'],
          [plan.scholarship_code ?? 'Scholarship', -plan.scholarship_paise, '#B79CFF'],
          ['Payable', plan.payable_paise, '#7EE081'],
        ].map(([k, v, hue]) => (
          <div key={String(k)} className="rounded-xl bg-ink p-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.15em] text-mute">{k}</p>
            <p className="font-display mt-1 text-xl" style={{ color: String(hue) }}>
              {Number(v) < 0 ? `−${inr(-Number(v))}` : inr(Number(v))}
            </p>
          </div>
        ))}
      </div>
      <ol className="mt-3 flex flex-col gap-1.5">
        {plan.instalments.map((i) => (
          <li key={i.seq} className="flex items-center justify-between rounded-lg px-3 py-2 text-sm odd:bg-ink">
            <span className="text-paper/70">
              {i.seq}. due {new Date(`${i.due}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
            </span>
            <span className={i.paid_paise >= i.amount_paise ? 'text-leaf' : ''}>
              {inr(i.amount_paise)}
              {i.paid_paise >= i.amount_paise && ' · paid'}
            </span>
          </li>
        ))}
      </ol>
    </Panel>
  )
}

function Withdraw({ busy, onWithdraw }: { busy: boolean; onWithdraw: (reason: string) => void }) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  return (
    <div className="mt-4 border-t hairline pt-3">
      {!open ? (
        <button onClick={() => setOpen(true)} className="text-xs text-mute hover:text-coral">
          The applicant wants to withdraw
        </button>
      ) : (
        <motion.form
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: 'auto' }}
          onSubmit={(e) => {
            e.preventDefault()
            onWithdraw(reason)
          }}
          className="flex flex-col gap-2"
        >
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why, in their words" className="rounded-xl border hairline bg-ink px-3 py-2 text-sm outline-none focus:border-coral" aria-label="Reason for withdrawing" />
          <div className="flex gap-2">
            <button disabled={busy || reason.trim().length < 3} className="rounded-full bg-coral px-4 py-2 text-xs font-medium text-ink disabled:opacity-45">
              Withdraw and free any seat
            </button>
            <button type="button" onClick={() => setOpen(false)} className="text-xs text-mute">
              Cancel
            </button>
          </div>
        </motion.form>
      )}
    </div>
  )
}
