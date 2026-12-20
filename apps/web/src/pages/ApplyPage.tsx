import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { ArrowRight, Check, Loader2, RotateCcw, ShieldCheck, Upload } from 'lucide-react'
import { api, ApiError, newIdempotencyKey, upload } from '../lib/api'

type Programme = { id: string; code: string; name: string; department: string; duration_months: number; intakes: { code: string; starts_on: string; closes_on: string }[]; documents: { kind: string; label: string }[] }
type Institution = { name: string; programmes: Programme[] }
type Status = 'draft' | 'submitted' | 'in_review' | 'eligible' | 'not_eligible' | 'offered' | 'accepted' | 'enrolled' | 'rejected' | 'withdrawn' | 'expired'
type Mine = {
  application_no: string
  full_name: string
  programme: string
  intake: string
  status: Status
  next_step: string
  checklist: { kind: string; label: string; status: 'missing' | 'uploaded' | 'verified' | 'returned'; return_reason: string | null }[]
  offer: { section: string; reply_by: string; fee_plan: { total_paise: number; scholarship_paise: number; payable_paise: number; instalments: { seq: number; due: string; amount_paise: number; paid_paise: number }[] } | null } | null
}
type Saved = { no: string; token: string; name: string }

const STEPS = ['Programme', 'Mobile', 'Details', 'Documents'] as const
const inr = (p: number) => `₹${Math.round(p / 100).toLocaleString('en-IN')}`
const longDate = (d: string) => new Date(d.length === 10 ? `${d}T00:00:00+05:30` : d).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' })

// The applicant token stays on this device only; it is the key to the application.
const store = (org: string) => ({
  all: (): Saved[] => {
    try {
      return JSON.parse(localStorage.getItem(`ci-apply:${org}`) ?? '[]')
    } catch {
      return []
    }
  },
  add(s: Saved) {
    localStorage.setItem(`ci-apply:${org}`, JSON.stringify([s, ...this.all().filter((x) => x.no !== s.no)]))
  },
})

/**
 * The public application form (PRD CI-S10). No sign-in: a code sent to the
 * mobile proves it is theirs, and the page then shows one next step at a time.
 * Built phone-first, since most applicants apply from a phone.
 */
export default function ApplyPage() {
  const { org = '' } = useParams()
  const saved = store(org)
  const [inst, setInst] = useState<Institution | null>(null)
  const [fatal, setFatal] = useState<string | null>(null)
  const [step, setStep] = useState(0)
  const [choice, setChoice] = useState<{ programme: Programme; intake: string } | null>(null)
  const [mobile, setMobile] = useState<{ number: string; token: string } | null>(null)
  const [open, setOpen] = useState<Saved | null>(() => saved.all()[0] ?? null)

  useEffect(() => {
    api<Institution>(`/public/${org}`)
      .then(setInst)
      .catch((e) => setFatal((e as ApiError).status === 404 ? 'We could not find this institution. Check the link.' : (e as Error).message))
  }, [org])

  return (
    <div className="relative min-h-[100dvh] overflow-hidden">
      <div className="absolute inset-0 -z-10 grid-bg [mask-image:radial-gradient(ellipse_at_top,#000_10%,transparent_70%)]" />
      <motion.div aria-hidden className="absolute -right-32 -top-32 -z-10 h-96 w-96 rounded-full bg-teal blur-[140px]" animate={{ opacity: [0.12, 0.22, 0.12] }} transition={{ repeat: Infinity, duration: 6 }} />
      <div className="mx-auto max-w-xl px-5 pb-24 pt-10">
        <p className="font-mono text-[11px] uppercase tracking-[0.3em] text-teal">Apply online</p>
        <h1 className="font-display mt-3 text-4xl leading-[1.05] md:text-5xl">{inst?.name ?? (fatal ? 'Application form' : '…')}</h1>
        {fatal && <p className="mt-6 text-coral">{fatal}</p>}

        {open ? (
          <MyApplication
            org={org}
            saved={open}
            onClose={() => setOpen(null)}
            others={saved.all().filter((s) => s.no !== open.no)}
            onSwitch={setOpen}
          />
        ) : (
          inst && (
            <>
              <Progress step={step} />
              <AnimatePresence mode="wait">
                {step === 0 && (
                  <ChooseProgramme
                    key="p"
                    inst={inst}
                    onChoose={(programme, intake) => {
                      setChoice({ programme, intake })
                      setStep(mobile ? 2 : 1)
                    }}
                  />
                )}
                {step === 1 && (
                  <VerifyMobile
                    key="m"
                    org={org}
                    onVerified={(number, token) => {
                      setMobile({ number, token })
                      setStep(2)
                    }}
                    onBack={() => setStep(0)}
                  />
                )}
                {step === 2 && choice && mobile && (
                  <Details
                    key="d"
                    org={org}
                    choice={choice}
                    mobile={mobile}
                    onBack={() => setStep(0)}
                    onTokenSpent={() => setMobile(null)}
                    onCreated={(s) => {
                      saved.add(s)
                      setOpen(s)
                      setStep(0)
                    }}
                  />
                )}
              </AnimatePresence>
              {saved.all().length > 0 && (
                <button onClick={() => setOpen(saved.all()[0])} className="mt-10 text-sm text-mute underline-offset-4 hover:text-paper hover:underline">
                  Open the application I already started on this phone
                </button>
              )}
            </>
          )
        )}
      </div>
    </div>
  )
}

function Progress({ step }: { step: number }) {
  return (
    <ol className="mt-8 flex items-center gap-2" aria-label="Steps">
      {STEPS.map((s, i) => (
        <li key={s} className="flex flex-1 flex-col gap-1.5">
          <div className="h-1 overflow-hidden rounded-full bg-paper/10">
            <motion.div className="h-full bg-teal" initial={false} animate={{ width: i < step ? '100%' : i === step ? '50%' : '0%' }} transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] }} />
          </div>
          <span className={`font-mono text-[10px] uppercase tracking-[0.15em] ${i === step ? 'text-teal' : 'text-mute'}`}>{s}</span>
        </li>
      ))}
    </ol>
  )
}

const slide = { initial: { opacity: 0, x: 40 }, animate: { opacity: 1, x: 0 }, exit: { opacity: 0, x: -40 }, transition: { type: 'spring' as const, stiffness: 260, damping: 28 } }

function ChooseProgramme({ inst, onChoose }: { inst: Institution; onChoose: (p: Programme, intake: string) => void }) {
  if (!inst.programmes.length) return <motion.p {...slide} className="mt-8 text-paper/70">Applications are closed for now. Please check again later.</motion.p>
  return (
    <motion.div {...slide} className="mt-8 flex flex-col gap-3">
      <p className="text-paper/70">Choose what you want to study.</p>
      {inst.programmes.map((p, i) =>
        p.intakes.map((intake) => (
          <motion.button
            key={`${p.id}-${intake.code}`}
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.1 + i * 0.06 }}
            whileHover={{ y: -3 }}
            whileTap={{ scale: 0.98 }}
            onClick={() => onChoose(p, intake.code)}
            className="group rounded-3xl border hairline bg-ink-2 p-5 text-left transition-colors hover:border-teal/50"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-mono text-[11px] text-teal">{p.code}</p>
                <p className="font-display mt-1 text-2xl leading-tight">{p.name}</p>
                <p className="mt-2 text-sm text-mute">
                  {p.duration_months} months · starts {longDate(intake.starts_on)}
                </p>
              </div>
              <ArrowRight className="mt-2 shrink-0 text-mute transition-transform group-hover:translate-x-1 group-hover:text-teal" />
            </div>
            <p className="mt-3 text-xs text-paper/55">
              Apply by {longDate(intake.closes_on)} · You will upload: {p.documents.map((d) => d.label.toLowerCase()).join(', ')}
            </p>
          </motion.button>
        )),
      )}
    </motion.div>
  )
}

function VerifyMobile({ org, onVerified, onBack }: { org: string; onVerified: (mobile: string, token: string) => void; onBack: () => void }) {
  const [number, setNumber] = useState('')
  const [sent, setSent] = useState<{ dev_code?: string } | null>(null)
  const [digits, setDigits] = useState(['', '', '', '', '', ''])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ text: string; n: number } | null>(null)
  const boxes = useRef<(HTMLInputElement | null)[]>([])

  const fail = (e: unknown) => setError((p) => ({ text: (e as ApiError).fields?.[0]?.problem ? `Mobile: ${(e as ApiError).fields[0].problem}` : (e as Error).message, n: (p?.n ?? 0) + 1 }))
  const send = async () => {
    setBusy(true)
    setError(null)
    try {
      setSent(await api(`/public/${org}/mobile-codes`, { method: 'POST', body: { mobile: number } }))
      setTimeout(() => boxes.current[0]?.focus(), 50)
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }
  const check = async (code: string) => {
    setBusy(true)
    setError(null)
    try {
      const r = await api<{ mobile_token: string }>(`/public/${org}/mobile-codes/verify`, { method: 'POST', body: { mobile: number, code } })
      onVerified(number, r.mobile_token)
    } catch (e) {
      fail(e)
      setDigits(['', '', '', '', '', ''])
      boxes.current[0]?.focus()
    } finally {
      setBusy(false)
    }
  }
  const type = (i: number, v: string) => {
    let clean = v.replace(/\D/g, '')
    // Typing over a filled box keeps the new digit.
    if (clean.length === 2) clean = clean.slice(-1)
    if (clean.length > 1) {
      // A pasted code fills every box.
      const all = clean.slice(0, 6).split('')
      const next = [...all, ...Array(6 - all.length).fill('')]
      setDigits(next)
      if (all.length === 6) check(all.join(''))
      return
    }
    const next = digits.map((d, j) => (j === i ? clean : d))
    setDigits(next)
    if (clean && i < 5) boxes.current[i + 1]?.focus()
    if (next.every(Boolean)) check(next.join(''))
  }

  return (
    <motion.div {...slide} className="mt-8">
      {!sent ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            send()
          }}
        >
          <p className="text-paper/70">We send a six-digit code to your mobile to keep your application safe.</p>
          <label className="mt-5 flex items-center gap-2 rounded-2xl border hairline bg-ink-2 px-4 focus-within:border-teal">
            <span className="font-mono text-mute">+91</span>
            <input value={number} onChange={(e) => setNumber(e.target.value)} inputMode="tel" autoComplete="tel-national" placeholder="98260 12345" className="w-full bg-transparent py-4 font-mono text-lg tracking-wider outline-none" aria-label="Mobile number" autoFocus />
          </label>
          <Buttons busy={busy} label="Send the code" onBack={onBack} />
        </form>
      ) : (
        <div>
          <p className="text-paper/70">
            Type the code we sent to <span className="font-mono text-paper">{number}</span>.
          </p>
          {sent.dev_code && (
            <motion.p initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} className="mt-3 rounded-xl bg-marigold/10 px-3 py-2 font-mono text-xs text-marigold">
              Test system: SMS is not connected yet. Your code is {sent.dev_code}.
            </motion.p>
          )}
          <motion.div className="mt-5 flex justify-between gap-2" animate={error ? { x: [0, -10, 10, -6, 6, 0] } : {}} key={error?.n ?? 0}>
            {digits.map((d, i) => (
              <motion.input
                key={i}
                ref={(el) => {
                  boxes.current[i] = el
                }}
                value={d}
                onChange={(e) => type(i, e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Backspace' && !d && i > 0) boxes.current[i - 1]?.focus()
                }}
                inputMode="numeric"
                autoComplete={i === 0 ? 'one-time-code' : 'off'}
                maxLength={6}
                aria-label={`Digit ${i + 1}`}
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0, borderColor: d ? '#3DDBD9' : 'rgba(242,235,221,0.12)' }}
                transition={{ delay: i * 0.04 }}
                className="h-14 w-full min-w-0 rounded-2xl border bg-ink-2 text-center font-mono text-2xl outline-none focus:border-teal"
              />
            ))}
          </motion.div>
          {busy && <Loader2 className="mx-auto mt-4 animate-spin text-teal" />}
          <button onClick={() => setSent(null)} className="mt-5 text-sm text-mute hover:text-paper">
            Change the number or send again
          </button>
        </div>
      )}
      {error && <p className="mt-4 text-sm text-coral">{error.text}</p>}
    </motion.div>
  )
}

function Details({ org, choice, mobile, onBack, onCreated, onTokenSpent }: { org: string; choice: { programme: Programme; intake: string }; mobile: { number: string; token: string }; onBack: () => void; onCreated: (s: Saved) => void; onTokenSpent: () => void }) {
  const [v, setV] = useState<Record<string, string>>({ state: 'Madhya Pradesh', relation: 'father' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const key = useRef(newIdempotencyKey())
  const set = (k: string) => (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value }))
  const problem = (n: string) => error?.fields.find((f) => f.name === n)?.problem
  const age = v.date_of_birth ? Math.floor((Date.now() - new Date(v.date_of_birth).getTime()) / (365.25 * 86_400_000)) : null
  const minor = age !== null && age < 18

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      const r = await api<{ application_no: string; applicant_token: string }>(`/public/${org}/applications`, {
        method: 'POST',
        idempotencyKey: key.current,
        body: {
          programme_id: choice.programme.id,
          intake: choice.intake,
          full_name: v.full_name ?? '',
          date_of_birth: v.date_of_birth ?? '',
          mobile: mobile.number,
          mobile_token: mobile.token,
          address: { line1: v.line1 ?? '', city: v.city ?? '', state: v.state ?? '', pin_code: v.pin_code ?? '' },
          ...(v.class_12_percent ? { class_12_percent: Number(v.class_12_percent) } : {}),
          ...(v.identity_last4 ? { identity_last4: v.identity_last4 } : {}),
          ...(minor ? { guardian: { full_name: v.guardian_name ?? '', relation: v.relation, mobile: v.guardian_mobile ?? '' } } : {}),
        },
      })
      onCreated({ no: r.application_no, token: r.applicant_token, name: v.full_name ?? '' })
    } catch (e) {
      const err = e as ApiError
      setError(err)
      if (err.code === 'MOBILE_NOT_VERIFIED') onTokenSpent()
      key.current = newIdempotencyKey()
    } finally {
      setBusy(false)
    }
  }

  return (
    <motion.form
      {...slide}
      onSubmit={(e) => {
        e.preventDefault()
        save()
      }}
      className="mt-8 flex flex-col gap-4"
    >
      <p className="flex items-center gap-2 text-sm text-leaf">
        <ShieldCheck size={15} /> {mobile.number} verified · {choice.programme.code} {choice.intake}
      </p>
      <Field label="Full name, as on your mark sheet" value={v.full_name} onChange={set('full_name')} problem={problem('full_name')} autoComplete="name" required />
      <Field label="Date of birth" type="date" value={v.date_of_birth} onChange={set('date_of_birth')} problem={problem('date_of_birth')} required />
      <Field label="House, street and area" value={v.line1} onChange={set('line1')} problem={problem('address.line1')} autoComplete="street-address" required />
      <div className="grid grid-cols-2 gap-3">
        <Field label="City" value={v.city} onChange={set('city')} problem={problem('address.city')} required />
        <Field label="PIN code" value={v.pin_code} onChange={set('pin_code')} problem={problem('address.pin_code')} inputMode="numeric" maxLength={6} required />
      </div>
      <Field label="State" value={v.state} onChange={set('state')} problem={problem('address.state')} />
      <div className="grid grid-cols-2 gap-3">
        <Field label="Class 12 result (%)" value={v.class_12_percent} onChange={set('class_12_percent')} problem={problem('class_12_percent')} inputMode="decimal" />
        <Field label="Aadhaar: last 4 digits only" value={v.identity_last4} onChange={set('identity_last4')} problem={problem('identity_last4')} inputMode="numeric" maxLength={4} />
      </div>
      <AnimatePresence>
        {minor && (
          <motion.fieldset initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} className="flex flex-col gap-3 overflow-hidden rounded-3xl border border-lilac/30 bg-lilac/5 p-4">
            <legend className="px-1 text-sm text-lilac">You are under 18: add a parent or guardian</legend>
            <Field label="Their full name" value={v.guardian_name} onChange={set('guardian_name')} problem={problem('guardian.full_name')} required />
            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="text-xs text-paper/70">Relation</span>
                <select value={v.relation} onChange={set('relation')} className="mt-1 w-full rounded-2xl border hairline bg-ink-2 px-3 py-3 text-sm outline-none">
                  {['father', 'mother', 'guardian', 'other'].map((r) => (
                    <option key={r} value={r}>
                      {r[0].toUpperCase() + r.slice(1)}
                    </option>
                  ))}
                </select>
              </label>
              <Field label="Their mobile" value={v.guardian_mobile} onChange={set('guardian_mobile')} problem={problem('guardian.mobile')} inputMode="tel" required />
            </div>
          </motion.fieldset>
        )}
      </AnimatePresence>
      {error && !error.fields.length && (
        <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="rounded-2xl bg-coral/10 p-3 text-sm text-coral">
          {error.message}
          {error.code === 'MOBILE_NOT_VERIFIED' && ' Go back and verify your mobile again.'}
        </motion.p>
      )}
      <Buttons busy={busy} label="Save and continue" onBack={onBack} />
    </motion.form>
  )
}

function MyApplication({ org, saved, onClose, others, onSwitch }: { org: string; saved: Saved; onClose: () => void; others: Saved[]; onSwitch: (s: Saved) => void }) {
  const [mine, setMine] = useState<Mine | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const headers = { 'x-applicant-token': saved.token }
  const base = `/public/${org}/applications/${saved.no}`

  const load = useCallback(() => {
    api<Mine>(base, { headers: { 'x-applicant-token': saved.token } })
      .then((m) => {
        setMine(m)
        setError(null)
      })
      .catch((e) => setError((e as Error).message))
  }, [base, saved.token])
  useEffect(load, [load])

  const run = async (label: string, work: () => Promise<Mine>) => {
    setBusy(label)
    setError(null)
    try {
      setMine(await work())
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  if (!mine) {
    return (
      <div className="mt-10">
        {error ? <p className="text-coral">{error}</p> : <Loader2 className="animate-spin text-mute" />}
        <button onClick={onClose} className="mt-6 text-sm text-mute hover:text-paper">
          Start a new application
        </button>
      </div>
    )
  }

  const draft = mine.status === 'draft'
  const canUpload = ['draft', 'submitted', 'in_review'].includes(mine.status)
  const ready = mine.checklist.every((c) => c.status !== 'missing' && c.status !== 'returned')
  return (
    <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="mt-8" data-testid="my-application">
      <div className="rounded-3xl border border-teal/30 bg-teal/5 p-5">
        <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-teal">
          {mine.application_no} · {mine.programme}
        </p>
        <p className="font-display mt-2 text-2xl">{mine.full_name}</p>
        <AnimatePresence mode="wait">
          <motion.p key={mine.next_step} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} className="mt-3 text-lg leading-snug" data-testid="next-step">
            {mine.next_step}
          </motion.p>
        </AnimatePresence>
      </div>

      <ul className="mt-6 flex flex-col gap-2.5">
        {mine.checklist.map((c, i) => (
          <DocRow key={c.kind} item={c} i={i} canUpload={canUpload && c.status !== 'verified'} busy={busy === c.kind} onFile={(f) => run(c.kind, () => upload<Mine>(`${base}/documents`, c.kind, f, headers))} />
        ))}
      </ul>

      {draft && (
        <motion.button
          whileTap={{ scale: 0.97 }}
          disabled={!ready || busy === 'submit'}
          onClick={() => run('submit', () => api<Mine>(`${base}/submit`, { method: 'POST', headers }))}
          className="mt-6 flex w-full items-center justify-center gap-2 rounded-full bg-teal py-4 font-medium text-ink disabled:opacity-40"
        >
          {busy === 'submit' && <Loader2 size={16} className="animate-spin" />} Submit my application
        </motion.button>
      )}

      {mine.offer && (
        <motion.div initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} className="mt-6 rounded-3xl border border-leaf/40 bg-leaf/5 p-5">
          <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-leaf">Your offer</p>
          <p className="font-display mt-2 text-3xl">Section {mine.offer.section}</p>
          <p className="mt-1 text-sm text-paper/70">Reply by {longDate(mine.offer.reply_by)}</p>
          {mine.offer.fee_plan && (
            <div className="mt-4 text-sm">
              <p>
                Fee {inr(mine.offer.fee_plan.total_paise)}
                {mine.offer.fee_plan.scholarship_paise > 0 && <span className="text-lilac"> − scholarship {inr(mine.offer.fee_plan.scholarship_paise)}</span>} = <span className="text-leaf">{inr(mine.offer.fee_plan.payable_paise)}</span>
              </p>
              <ol className="mt-2 flex flex-col gap-1 text-paper/70">
                {mine.offer.fee_plan.instalments.map((i) => (
                  <li key={i.seq}>
                    {i.seq}. {inr(i.amount_paise)} by {longDate(i.due)}
                  </li>
                ))}
              </ol>
            </div>
          )}
          {mine.status === 'offered' && (
            <motion.button whileTap={{ scale: 0.97 }} onClick={() => run('accept', () => api<Mine>(`${base}/accept`, { method: 'POST', headers }))} className="mt-5 flex w-full items-center justify-center gap-2 rounded-full bg-leaf py-4 font-medium text-ink">
              {busy === 'accept' && <Loader2 size={16} className="animate-spin" />} Accept the offer
            </motion.button>
          )}
        </motion.div>
      )}

      {error && <p className="mt-4 text-sm text-coral">{error}</p>}
      <div className="mt-10 flex flex-wrap gap-x-5 gap-y-2 text-sm text-mute">
        <button onClick={load} className="hover:text-paper">
          Refresh
        </button>
        {others.map((o) => (
          <button key={o.no} onClick={() => onSwitch(o)} className="hover:text-paper">
            Open {o.no}
          </button>
        ))}
        <button onClick={onClose} className="hover:text-paper">
          Start another application
        </button>
      </div>
    </motion.div>
  )
}

const ROW = {
  missing: { hue: '#8F93A3', word: 'Upload' },
  uploaded: { hue: '#FFB020', word: 'Being checked' },
  verified: { hue: '#7EE081', word: 'Accepted' },
  returned: { hue: '#FF5D5D', word: 'Upload again' },
}

function DocRow({ item, i, canUpload, busy, onFile }: { item: Mine['checklist'][number]; i: number; canUpload: boolean; busy: boolean; onFile: (f: File) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const s = ROW[item.status]
  return (
    <motion.li initial={{ opacity: 0, x: -14 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.06 }} className="rounded-2xl border hairline bg-ink-2 p-4">
      <div className="flex items-center gap-3">
        <motion.span key={item.status} initial={{ scale: 0, rotate: -120 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: 'spring', stiffness: 300, damping: 14 }} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full" style={{ background: `${s.hue}22`, color: s.hue }}>
          {item.status === 'verified' ? <Check size={15} /> : item.status === 'returned' ? <RotateCcw size={14} /> : item.status === 'uploaded' ? <Loader2 size={14} className="animate-spin [animation-duration:2.5s]" /> : <Upload size={14} />}
        </motion.span>
        <div className="min-w-0 flex-1">
          <p className="text-sm">{item.label}</p>
          <p className="text-xs" style={{ color: s.hue }}>
            {s.word}
          </p>
        </div>
        {canUpload && (
          <>
            <input ref={input} type="file" accept="application/pdf,image/jpeg,image/png" capture={item.kind === 'photo' ? 'user' : undefined} className="hidden" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} data-testid={`upload-${item.kind}`} />
            <button onClick={() => input.current?.click()} disabled={busy} className="flex items-center gap-1.5 rounded-full border border-teal/40 px-3 py-1.5 text-xs text-teal hover:bg-teal/10">
              {busy ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />} {item.status === 'missing' ? 'Choose file' : 'Replace'}
            </button>
          </>
        )}
      </div>
      {item.return_reason && item.status === 'returned' && <p className="mt-2 rounded-xl bg-coral/10 p-2.5 text-xs text-coral">{item.return_reason}</p>}
    </motion.li>
  )
}

function Field({ label, problem, value, ...rest }: { label: string; problem?: string; value?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="block">
      <span className="text-xs text-paper/70">{label}</span>
      <input {...rest} value={value ?? ''} className={`mt-1 w-full rounded-2xl border bg-ink-2 px-4 py-3 outline-none transition-colors focus:border-teal ${problem ? 'border-coral' : 'hairline'}`} />
      <AnimatePresence>
        {problem && (
          <motion.span initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="mt-1 block text-xs text-coral">
            {problem}
          </motion.span>
        )}
      </AnimatePresence>
    </label>
  )
}

function Buttons({ busy, label, onBack }: { busy: boolean; label: string; onBack: () => void }) {
  return (
    <div className="mt-6 flex items-center gap-3">
      <motion.button whileTap={{ scale: 0.97 }} disabled={busy} className="flex flex-1 items-center justify-center gap-2 rounded-full bg-teal py-4 font-medium text-ink disabled:opacity-60">
        {busy ? <Loader2 size={16} className="animate-spin" /> : null} {label} {!busy && <ArrowRight size={16} />}
      </motion.button>
      <button type="button" onClick={onBack} className="px-4 text-sm text-mute hover:text-paper">
        Back
      </button>
    </div>
  )
}
