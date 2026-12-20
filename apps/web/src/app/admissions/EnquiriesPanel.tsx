import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowRight, CalendarClock, Loader2, Phone, Plus, X } from 'lucide-react'
import { api, ApiError, newIdempotencyKey } from '../../lib/api'
import { shortDate } from './types'

type Enquiry = {
  id: string
  full_name: string
  mobile: string
  date_of_birth: string | null
  programme_id: string | null
  source: 'form' | 'phone' | 'walk_in'
  next_contact_on: string | null
  note: string | null
  status: 'open' | 'converted' | 'closed'
  version: number
  created_at: string
}
type Programme = { id: string; code: string; name: string }
type Intake = { id: string; programme_id: string; code: string; status: string }

const SOURCE = { form: 'Form', phone: 'Phone', walk_in: 'Walk-in' } as const
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

/**
 * Enquiries (PRD §6.1 F1–F2): calls and walk-ins before they apply. The person
 * who takes the call owns it; converting makes an application with the same owner.
 */
export function EnquiriesPanel({ open, onClose, canWrite, onConverted }: { open: boolean; onClose: () => void; canWrite: boolean; onConverted: () => void }) {
  const [items, setItems] = useState<Enquiry[] | null>(null)
  const [mode, setMode] = useState<{ kind: 'list' } | { kind: 'add' } | { kind: 'convert'; e: Enquiry }>({ kind: 'list' })
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    api<{ items: Enquiry[] }>('/enquiries?status=open&page_size=100')
      .then((r) => setItems(r.items))
      .catch((e) => setError((e as Error).message))
  }, [])

  useEffect(() => {
    if (open) {
      setMode({ kind: 'list' })
      load()
    }
  }, [open, load])

  const close = async (e: Enquiry) => {
    try {
      await api(`/enquiries/${e.id}`, { method: 'PATCH', body: { status: 'closed' }, version: e.version })
      setItems((xs) => xs && xs.filter((x) => x.id !== e.id))
    } catch (err) {
      setError((err as Error).message)
    }
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-[60] flex justify-end" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <motion.div className="absolute inset-0 bg-ink/60 backdrop-blur-sm" onClick={onClose} />
          <motion.aside
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'spring', stiffness: 260, damping: 30 }}
            className="relative flex h-full w-full max-w-[480px] flex-col overflow-y-auto border-l hairline bg-ink-2 p-7"
            aria-label="Enquiries"
          >
            <div className="flex items-start justify-between">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.3em] text-teal">Before the form</p>
                <h2 className="font-display mt-2 text-3xl">{mode.kind === 'add' ? 'New enquiry' : mode.kind === 'convert' ? 'Start the application' : 'Enquiries'}</h2>
              </div>
              <button type="button" onClick={onClose} aria-label="Close" className="rounded-full p-2 text-mute hover:bg-paper/10 hover:text-paper">
                <X size={18} />
              </button>
            </div>
            {error && <p className="mt-4 text-sm text-coral">{error}</p>}

            <AnimatePresence mode="wait">
              {mode.kind === 'list' && (
                <motion.div key="list" initial={{ opacity: 0, x: -20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} className="mt-6 flex flex-col gap-3">
                  {canWrite && (
                    <button onClick={() => setMode({ kind: 'add' })} className="flex items-center justify-center gap-2 rounded-2xl border border-dashed border-teal/40 py-3 text-sm text-teal hover:bg-teal/5">
                      <Plus size={15} /> Add an enquiry
                    </button>
                  )}
                  {!items && <Loader2 className="mx-auto mt-6 animate-spin text-mute" />}
                  {items?.length === 0 && <p className="py-8 text-center text-sm text-mute">No open enquiries.</p>}
                  {items?.map((e, i) => {
                    const due = e.next_contact_on && e.next_contact_on <= today()
                    return (
                      <motion.div key={e.id} layout initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.05 }} className="rounded-2xl border hairline bg-ink p-4">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <p className="font-medium">{e.full_name}</p>
                            <p className="mt-0.5 flex items-center gap-1.5 font-mono text-[11px] text-mute">
                              <Phone size={11} /> {e.mobile} · {SOURCE[e.source]}
                            </p>
                          </div>
                          {e.next_contact_on && (
                            <span className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] ${due ? 'bg-marigold/15 text-marigold' : 'bg-paper/5 text-paper/60'}`}>
                              <CalendarClock size={11} /> {due ? (e.next_contact_on < today() ? 'Overdue' : 'Call today') : shortDate(e.next_contact_on)}
                            </span>
                          )}
                        </div>
                        {e.note && <p className="mt-2 text-sm text-paper/65">{e.note}</p>}
                        {canWrite && (
                          <div className="mt-3 flex gap-2">
                            <button onClick={() => setMode({ kind: 'convert', e })} className="flex items-center gap-1.5 rounded-full bg-teal px-3 py-1.5 text-xs font-medium text-ink">
                              Start application <ArrowRight size={12} />
                            </button>
                            <button onClick={() => close(e)} className="rounded-full px-3 py-1.5 text-xs text-mute hover:bg-paper/5 hover:text-paper">
                              Close
                            </button>
                          </div>
                        )}
                      </motion.div>
                    )
                  })}
                </motion.div>
              )}
              {mode.kind === 'add' && (
                <AddForm
                  key="add"
                  onCancel={() => setMode({ kind: 'list' })}
                  onSaved={() => {
                    setMode({ kind: 'list' })
                    load()
                  }}
                />
              )}
              {mode.kind === 'convert' && <ConvertForm key="convert" enquiry={mode.e} onCancel={() => setMode({ kind: 'list' })} onConverted={onConverted} />}
            </AnimatePresence>
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

function useForm() {
  const [values, setValues] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const key = useRef(newIdempotencyKey())
  const set = (k: string) => (e: { target: { value: string } }) => setValues((v) => ({ ...v, [k]: e.target.value }))
  const problem = (name: string) => error?.fields.find((f) => f.name === name)?.problem
  return { values, set, busy, setBusy, error, setError, key, problem }
}

function Input({ label, problem, ...rest }: { label: string; problem?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="block">
      <span className="text-xs text-paper/70">{label}</span>
      <input {...rest} className={`mt-1 w-full rounded-xl border bg-ink px-3 py-2.5 text-sm outline-none transition-colors focus:border-teal ${problem ? 'border-coral' : 'hairline'}`} />
      {problem && <span className="mt-1 block text-xs text-coral">{problem}</span>}
    </label>
  )
}

function AddForm({ onCancel, onSaved }: { onCancel: () => void; onSaved: () => void }) {
  const f = useForm()
  const [repeats, setRepeats] = useState<{ kind: string; ref: string; full_name: string; status: string }[]>([])
  const save = async () => {
    f.setBusy(true)
    f.setError(null)
    try {
      const v = f.values
      const r = await api<{ possible_repeats: typeof repeats }>('/enquiries', {
        method: 'POST',
        idempotencyKey: f.key.current,
        body: { full_name: v.full_name, mobile: v.mobile, source: v.source ?? 'phone', ...(v.next_contact_on ? { next_contact_on: v.next_contact_on } : {}), ...(v.note ? { note: v.note } : {}) },
      })
      if (r.possible_repeats.length) {
        setRepeats(r.possible_repeats)
        setTimeout(onSaved, 2600)
      } else onSaved()
    } catch (e) {
      f.setError(e as ApiError)
    } finally {
      f.setBusy(false)
    }
  }
  return (
    <motion.form
      initial={{ opacity: 0, x: 20 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 20 }}
      onSubmit={(e) => {
        e.preventDefault()
        save()
      }}
      className="mt-6 flex flex-col gap-4"
    >
      <Input label="Full name" value={f.values.full_name ?? ''} onChange={f.set('full_name')} problem={f.problem('full_name')} required />
      <Input label="Mobile" inputMode="tel" placeholder="98xxxxxxxx" value={f.values.mobile ?? ''} onChange={f.set('mobile')} problem={f.problem('mobile')} required />
      <div className="flex gap-2" role="group" aria-label="How they reached us">
        {(['phone', 'walk_in', 'form'] as const).map((s) => (
          <button type="button" key={s} onClick={() => f.set('source')({ target: { value: s } })} className={`flex-1 rounded-xl border py-2 text-xs ${(f.values.source ?? 'phone') === s ? 'border-teal bg-teal/10 text-teal' : 'hairline text-paper/60'}`}>
            {SOURCE[s]}
          </button>
        ))}
      </div>
      <Input label="Call back on" type="date" value={f.values.next_contact_on ?? ''} onChange={f.set('next_contact_on')} problem={f.problem('next_contact_on')} />
      <Input label="Note" value={f.values.note ?? ''} onChange={f.set('note')} placeholder="Asked about the DCA fee" />
      {f.error && !f.error.fields.length && <p className="text-sm text-coral">{f.error.message}</p>}
      <AnimatePresence>
        {repeats.length > 0 && (
          <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} className="rounded-xl border border-marigold/40 bg-marigold/10 p-3 text-sm text-marigold">
            Saved. This person may have been here before: {repeats.map((r) => `${r.full_name} (${r.kind === 'application' ? r.ref : 'enquiry'}, ${r.status})`).join('; ')}.
          </motion.div>
        )}
      </AnimatePresence>
      <div className="mt-2 flex gap-2">
        <button type="submit" disabled={f.busy} className="flex flex-1 items-center justify-center gap-2 rounded-full bg-teal py-3 text-sm font-medium text-ink disabled:opacity-60">
          {f.busy && <Loader2 size={15} className="animate-spin" />} Save enquiry
        </button>
        <button type="button" onClick={onCancel} className="rounded-full px-5 text-sm text-mute hover:text-paper">
          Back
        </button>
      </div>
    </motion.form>
  )
}

function ConvertForm({ enquiry, onCancel, onConverted }: { enquiry: Enquiry; onCancel: () => void; onConverted: () => void }) {
  const f = useForm()
  const navigate = useNavigate()
  const [programmes, setProgrammes] = useState<Programme[]>([])
  const [intakes, setIntakes] = useState<Intake[]>([])
  useEffect(() => {
    api<{ items: Programme[] }>('/masters/programmes?page_size=100').then((r) => setProgrammes(r.items)).catch(() => {})
    api<{ items: Intake[] }>('/masters/intakes?page_size=100').then((r) => setIntakes(r.items.filter((i) => i.status === 'open'))).catch(() => {})
  }, [])
  const programme = f.values.programme_id ?? enquiry.programme_id ?? programmes[0]?.id
  const open = intakes.filter((i) => i.programme_id === programme)
  const intake = f.values.intake ?? open[0]?.code

  const save = async () => {
    f.setBusy(true)
    f.setError(null)
    const v = f.values
    try {
      const r = await api<{ application_no: string }>(`/enquiries/${enquiry.id}/convert`, {
        method: 'POST',
        idempotencyKey: f.key.current,
        body: {
          programme_id: programme,
          intake,
          date_of_birth: v.date_of_birth ?? enquiry.date_of_birth ?? '',
          address: { line1: v.line1 ?? '', city: v.city ?? '', state: v.state ?? 'Madhya Pradesh', pin_code: v.pin_code ?? '' },
          ...(v.class_12_percent ? { class_12_percent: Number(v.class_12_percent) } : {}),
        },
      })
      onConverted()
      navigate(`/app/admissions/${r.application_no}`)
    } catch (e) {
      f.setError(e as ApiError)
    } finally {
      f.setBusy(false)
    }
  }
  const sel = 'mt-1 w-full rounded-xl border hairline bg-ink px-3 py-2.5 text-sm outline-none focus:border-teal'
  return (
    <motion.form
      initial={{ opacity: 0, x: 20 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 20 }}
      onSubmit={(e) => {
        e.preventDefault()
        save()
      }}
      className="mt-6 flex flex-col gap-4"
    >
      <p className="text-sm text-paper/65">
        For <span className="text-paper">{enquiry.full_name}</span> · {enquiry.mobile}
      </p>
      <div className="grid grid-cols-2 gap-3">
        <label className="block">
          <span className="text-xs text-paper/70">Programme</span>
          <select value={programme ?? ''} onChange={f.set('programme_id')} className={sel}>
            {programmes.map((p) => (
              <option key={p.id} value={p.id}>
                {p.code}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="text-xs text-paper/70">Intake</span>
          <select value={intake ?? ''} onChange={f.set('intake')} className={sel}>
            {open.map((i) => (
              <option key={i.id} value={i.code}>
                {i.code}
              </option>
            ))}
          </select>
        </label>
      </div>
      <Input label="Date of birth" type="date" value={f.values.date_of_birth ?? enquiry.date_of_birth ?? ''} onChange={f.set('date_of_birth')} problem={f.problem('date_of_birth')} required />
      <Input label="Address" value={f.values.line1 ?? ''} onChange={f.set('line1')} problem={f.problem('address.line1')} required />
      <div className="grid grid-cols-3 gap-3">
        <Input label="City" value={f.values.city ?? ''} onChange={f.set('city')} problem={f.problem('address.city')} required />
        <Input label="State" value={f.values.state ?? 'Madhya Pradesh'} onChange={f.set('state')} problem={f.problem('address.state')} />
        <Input label="PIN code" inputMode="numeric" value={f.values.pin_code ?? ''} onChange={f.set('pin_code')} problem={f.problem('address.pin_code')} required />
      </div>
      <Input label="Class 12 % (from the form; the mark sheet decides)" inputMode="decimal" value={f.values.class_12_percent ?? ''} onChange={f.set('class_12_percent')} problem={f.problem('class_12_percent')} />
      {f.error && <p className="text-sm text-coral">{f.error.message}</p>}
      <div className="mt-2 flex gap-2">
        <button type="submit" disabled={f.busy} className="flex flex-1 items-center justify-center gap-2 rounded-full bg-teal py-3 text-sm font-medium text-ink disabled:opacity-60">
          {f.busy && <Loader2 size={15} className="animate-spin" />} Create application
        </button>
        <button type="button" onClick={onCancel} className="rounded-full px-5 text-sm text-mute hover:text-paper">
          Back
        </button>
      </div>
    </motion.form>
  )
}
