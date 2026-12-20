import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { Lock } from 'lucide-react'
import { api, ApiError } from '../../lib/api'
import { Action, Panel } from './ui'
import { INR, type Application, type Seats } from './types'

type Section = { id: string; code: string; capacity: number; status: string }
type Structure = { id: string; name: string; total_paise: number }
type Scholarship = { code: string; name: string; percent: number; programme_id: string | null; status: string; valid_from: string; valid_to: string | null }
type Plan = { total_paise: number; scholarship_paise: number; payable_paise: number; instalments: { seq: number; due: string; amount_paise: number }[] }

const istDay = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
const inAWeek = () => istDay(new Date(Date.now() + 7 * 86_400_000))

/**
 * The registrar's desk (PRD §6.1 F8, G): choose a section while watching its
 * free seats, a reply date, the fee structure and any scholarship. The plan is
 * worked out live; saving holds the seat and fixes the plan in one step.
 */
export function OfferPanel({
  app,
  busy,
  onOffer,
  onDecide,
  onEnroll,
}: {
  app: Application
  busy: string | null
  onOffer: (body: { section_id: string; reply_by: string; fee_structure_id: string; scholarship_code?: string }) => Promise<unknown>
  onDecide: (decision: 'reject' | 'more_info' | 'not_eligible', reason: string) => Promise<unknown>
  onEnroll: () => Promise<unknown>
}) {
  const offerable = app.status === 'eligible' && !!app.recommended_by
  const decisions = (
    [
      ['not_eligible', 'Confirm not eligible', app.status === 'in_review' && app.eligibility?.outcome === 'rule_failed'],
      ['more_info', 'Send back for more information', ['eligible', 'not_eligible'].includes(app.status)],
      ['reject', 'Reject', ['submitted', 'in_review', 'eligible', 'not_eligible'].includes(app.status)],
    ] as const
  ).filter(([, , show]) => show)

  if (!offerable && !decisions.length && app.status !== 'accepted') {
    if (app.status === 'eligible') return <Panel title="Registrar" hue="#B79CFF"><p className="text-sm text-mute">Waiting for the admissions officer to recommend an offer.</p></Panel>
    return null
  }

  return (
    <Panel title="Registrar" hue="#B79CFF">
      {offerable && <OfferForm app={app} busy={busy === 'offer'} onOffer={onOffer} />}
      {app.status === 'accepted' && (
        <div>
          <p className="mb-3 text-sm text-paper/65">The offer is accepted. Enrolment needs the first instalment paid; Campus Finance records it.</p>
          <Action label="Enrol now" tone="leaf" busy={busy === 'enroll'} onClick={() => onEnroll().catch(() => {})} />
        </div>
      )}
      {decisions.length > 0 && <Decide options={decisions.map(([d, label]) => ({ d, label }))} busy={busy === 'decide'} onDecide={onDecide} />}
    </Panel>
  )
}

function OfferForm({ app, busy, onOffer }: { app: Application; busy: boolean; onOffer: (body: { section_id: string; reply_by: string; fee_structure_id: string; scholarship_code?: string }) => Promise<unknown> }) {
  const [sections, setSections] = useState<Section[]>([])
  const [structures, setStructures] = useState<Structure[]>([])
  const [scholarships, setScholarships] = useState<Scholarship[]>([])
  const [section, setSection] = useState('')
  const [structure, setStructure] = useState('')
  const [scholarship, setScholarship] = useState('')
  const [replyBy, setReplyBy] = useState(inAWeek())
  const [seats, setSeats] = useState<Seats | null>(null)
  const [plan, setPlan] = useState<Plan | null>(null)
  const [planError, setPlanError] = useState<string | null>(null)
  const [noSeat, setNoSeat] = useState<string | null>(null)

  useEffect(() => {
    api<{ items: Section[] }>(`/masters/sections?intake_id=${app.intake_id}&status=active&page_size=100`).then((r) => {
      setSections(r.items)
      setSection((s) => s || r.items[0]?.id || '')
    })
    api<{ items: Structure[] }>(`/fee-structures?programme_id=${app.programme_id}&intake_id=${app.intake_id}&status=approved&page_size=100`).then((r) => {
      setStructures(r.items)
      setStructure((s) => s || r.items[0]?.id || '')
    })
    const today = istDay(new Date())
    api<{ items: Scholarship[] }>('/masters/scholarship-rules?page_size=100')
      .then((r) => setScholarships(r.items.filter((s) => s.status === 'approved' && (!s.programme_id || s.programme_id === app.programme_id) && s.valid_from <= today && (!s.valid_to || s.valid_to >= today))))
      .catch(() => {})
  }, [app.intake_id, app.programme_id])

  // The counter follows the section live, so two registrars see the same free seats.
  useEffect(() => {
    if (!section) return
    let live = true
    const tick = () => api<Seats>(`/sections/${section}/seats`).then((s) => live && setSeats(s)).catch(() => {})
    tick()
    const t = setInterval(tick, 5000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [section])

  useEffect(() => {
    if (!structure || !replyBy) return
    const q = new URLSearchParams({ admission_date: replyBy, ...(scholarship ? { scholarship_code: scholarship } : {}) })
    api<Plan>(`/fee-structures/${structure}/plan?${q}`)
      .then((p) => {
        setPlan(p)
        setPlanError(null)
      })
      .catch((e) => setPlanError((e as Error).message))
  }, [structure, scholarship, replyBy])

  const save = async () => {
    setNoSeat(null)
    try {
      // The reply is due at the end of that day in India.
      await onOffer({ section_id: section, reply_by: `${replyBy}T23:59:00+05:30`, fee_structure_id: structure, ...(scholarship ? { scholarship_code: scholarship } : {}) })
    } catch (e) {
      const err = e as ApiError
      if (err.code === 'NO_SEAT') {
        setNoSeat(err.message)
        if (err.extra.seats) setSeats(err.extra.seats as Seats)
      }
    }
  }

  const sel = 'mt-1 w-full rounded-xl border hairline bg-ink px-3 py-2.5 text-sm outline-none focus:border-lilac'
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3">
        <label className="block">
          <span className="text-xs text-paper/70">Section</span>
          <select value={section} onChange={(e) => setSection(e.target.value)} className={sel} aria-label="Section">
            {sections.map((s) => (
              <option key={s.id} value={s.id}>
                {s.code}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="text-xs text-paper/70">Reply by</span>
          <input type="date" value={replyBy} min={istDay(new Date(Date.now() + 86_400_000))} onChange={(e) => setReplyBy(e.target.value)} className={sel} aria-label="Reply by" />
        </label>
      </div>

      {seats && <SeatCounter seats={seats} />}

      <div className="grid grid-cols-2 gap-3">
        <label className="block">
          <span className="text-xs text-paper/70">Fee structure</span>
          <select value={structure} onChange={(e) => setStructure(e.target.value)} className={sel} aria-label="Fee structure">
            {structures.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="text-xs text-paper/70">Scholarship</span>
          <select value={scholarship} onChange={(e) => setScholarship(e.target.value)} className={sel} aria-label="Scholarship">
            <option value="">None</option>
            {scholarships.map((s) => (
              <option key={s.code} value={s.code}>
                {s.code} · {s.percent}%
              </option>
            ))}
          </select>
        </label>
      </div>
      {!structures.length && <p className="text-xs text-coral">No approved fee structure for this intake yet. Finance approves it in Setup.</p>}

      {plan && (
        <div className="rounded-2xl bg-ink p-4">
          <div className="flex items-baseline justify-between">
            <span className="text-xs text-mute">Payable</span>
            <motion.span key={plan.payable_paise} initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} className="font-display text-3xl text-leaf" data-testid="offer-payable">
              {INR(plan.payable_paise)}
            </motion.span>
          </div>
          <p className="mt-1 text-right text-xs text-mute">
            {INR(plan.total_paise)} {plan.scholarship_paise > 0 && <span className="text-lilac">− {INR(plan.scholarship_paise)} scholarship</span>}
          </p>
          <div className="mt-3 flex gap-1">
            {plan.instalments.map((i) => (
              <motion.div key={i.seq} layout className="h-1.5 rounded-full bg-leaf/70" style={{ flex: i.amount_paise }} title={`${i.seq}: ${INR(i.amount_paise)} due ${i.due}`} />
            ))}
          </div>
          <p className="mt-2 text-xs text-mute">
            {plan.instalments.length} instalments · first {INR(plan.instalments[0]?.amount_paise ?? 0)} due {plan.instalments[0]?.due}
          </p>
        </div>
      )}
      {planError && <p className="text-xs text-coral">{planError}</p>}

      <AnimatePresence>
        {noSeat && (
          <motion.p initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: [0, -8, 8, -5, 5, 0] }} exit={{ opacity: 0 }} className="rounded-xl bg-coral/15 p-3 text-sm text-coral">
            {noSeat}
          </motion.p>
        )}
      </AnimatePresence>
      <Action label="Make the offer and hold the seat" busy={busy} disabled={!section || !structure || !!planError || seats?.free === 0} onClick={save} />
    </div>
  )
}

/** One dot per seat: enrolled, held, free. A held seat counts until its reply date. */
function SeatCounter({ seats }: { seats: Seats }) {
  const dots = Array.from({ length: seats.capacity }, (_, i) => (i < seats.enrolled ? 'enrolled' : i < seats.enrolled + seats.held ? 'held' : 'free'))
  const hue = { enrolled: '#7EE081', held: '#3DDBD9', free: 'rgba(242,235,221,0.14)' }
  return (
    <div className="rounded-2xl border hairline p-4" data-testid="seat-counter">
      <div className="flex items-end justify-between">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-mute">{seats.code} · free seats</p>
          <AnimatePresence mode="popLayout">
            <motion.p key={seats.free} initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -20, opacity: 0 }} className={`font-display text-5xl ${seats.free ? 'text-paper' : 'text-coral'}`} data-testid="seats-free">
              {seats.free}
            </motion.p>
          </AnimatePresence>
        </div>
        <div className="text-right text-xs leading-relaxed text-mute">
          <p>
            <span className="text-leaf">{seats.enrolled}</span> enrolled
          </p>
          <p>
            <span className="text-teal">{seats.held}</span> held
          </p>
          <p>{seats.capacity} seats</p>
        </div>
      </div>
      <div className="mt-3 grid grid-cols-[repeat(20,minmax(0,1fr))] gap-1">
        {dots.map((d, i) => (
          <motion.span key={i} className="aspect-square rounded-full" initial={{ scale: 0 }} animate={{ scale: 1, background: hue[d as keyof typeof hue] }} transition={{ delay: i * 0.008 }} />
        ))}
      </div>
      {seats.free === 0 && (
        <p className="mt-3 flex items-center gap-1.5 text-xs text-coral">
          <Lock size={12} /> Full. Choose another section or wait for a hold to end.
        </p>
      )}
    </div>
  )
}

function Decide({ options, busy, onDecide }: { options: { d: 'reject' | 'more_info' | 'not_eligible'; label: string }[]; busy: boolean; onDecide: (d: 'reject' | 'more_info' | 'not_eligible', reason: string) => Promise<unknown> }) {
  const [choice, setChoice] = useState<(typeof options)[number]['d'] | null>(null)
  const [reason, setReason] = useState('')
  return (
    <div className="mt-5 border-t hairline pt-4">
      <p className="mb-2 text-xs text-mute">Other decisions</p>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <button key={o.d} onClick={() => setChoice(o.d)} className={`rounded-full border px-3 py-1.5 text-xs ${choice === o.d ? (o.d === 'more_info' ? 'border-marigold text-marigold' : 'border-coral text-coral') : 'hairline text-paper/65 hover:text-paper'}`}>
            {o.label}
          </button>
        ))}
      </div>
      <AnimatePresence>
        {choice && (
          <motion.form
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            onSubmit={(e) => {
              e.preventDefault()
              onDecide(choice, reason)
                .then(() => {
                  setChoice(null)
                  setReason('')
                })
                .catch(() => {})
            }}
            className="mt-3 flex flex-col gap-2 overflow-hidden"
          >
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} placeholder="The reason, as the applicant will read it" className="rounded-xl border hairline bg-ink px-3 py-2 text-sm outline-none focus:border-coral" aria-label="Decision reason" />
            <button disabled={busy || reason.trim().length < 5} className="self-start rounded-full bg-paper px-4 py-2 text-xs font-medium text-ink disabled:opacity-45">
              Save decision
            </button>
          </motion.form>
        )}
      </AnimatePresence>
    </div>
  )
}
