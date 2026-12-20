import { animate, AnimatePresence, motion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { BadgeCheck, Loader2, Minus, Plus, Save, Snowflake } from 'lucide-react'
import { api, ApiError, newIdempotencyKey } from '../../lib/api'
import { useSession } from '../../lib/session'
import type { Page } from './kinds'
import { useLabels } from './useRecords'

type Head = { code: string; name: string; amount: number; refundable: boolean }
type Inst = { percent: number; due_kind: 'at_admission' | 'on_date'; due_on: string | null }
type Plan = {
  total_paise: number
  scholarship_paise: number
  payable_paise: number
  refundable_paise: number
  instalments: { seq: number; percent: number; due: string; amount_paise: number }[]
}
type Structure = { id: string; programme_id: string; intake_id: string; name: string; status: 'draft' | 'approved' | 'retired'; version: number; created_by: string; total_paise: number; created_at: string }

const INR = (paise: number) => `₹${Math.round(paise / 100).toLocaleString('en-IN')}`
const HUES = ['#FFB020', '#3DDBD9', '#B79CFF', '#7EE081', '#FF8A5B', '#8EC5FF']

// PRD §3.2: the DCA fee structure, so the builder opens on a real example.
const START = {
  name: 'DCA January 2027',
  source: '',
  heads: [
    { code: 'tuition', name: 'Tuition', amount: 48000, refundable: false },
    { code: 'laboratory', name: 'Laboratory', amount: 9000, refundable: false },
    { code: 'examination', name: 'Examination', amount: 3000, refundable: false },
    { code: 'library_deposit', name: 'Library deposit', amount: 2000, refundable: true },
  ] as Head[],
  instalments: [
    { percent: 50, due_kind: 'at_admission', due_on: null },
    { percent: 25, due_kind: 'on_date', due_on: '2027-04-01' },
    { percent: 25, due_kind: 'on_date', due_on: '2027-07-01' },
  ] as Inst[],
}

/** Rupees that glide from the old value to the new one. */
function Money({ paise, className = '' }: { paise: number; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const prev = useRef(0)
  useEffect(() => {
    const c = animate(prev.current, paise, {
      duration: 0.6,
      ease: [0.16, 1, 0.3, 1],
      onUpdate: (v) => {
        if (ref.current) ref.current.textContent = INR(v)
      },
    })
    prev.current = paise
    return () => c.stop()
  }, [paise])
  return <span ref={ref} className={`tabular-nums ${className}`} />
}

/** Fee structures (PRD §6.4): build with a live plan, save a draft, approve as a second person. */
export function FeesTab({ flash }: { flash: (t: string, tone?: 'ok' | 'bad') => void }) {
  const { can, session } = useSession()
  const [heads, setHeads] = useState<Head[]>(START.heads)
  const [inst, setInst] = useState<Inst[]>(START.instalments)
  const [name, setName] = useState(START.name)
  const [source, setSource] = useState(START.source)
  const [scholarship, setScholarship] = useState(10)
  const [admission, setAdmission] = useState('2026-12-12')
  const [programme, setProgramme] = useState('')
  const [intake, setIntake] = useState('')
  const [plan, setPlan] = useState<Plan | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [list, setList] = useState<Structure[] | null>(null)
  const labels = useLabels(['programmes', 'intakes'])
  const saveKey = useRef(newIdempotencyKey())

  const loadList = () => api<Page<Structure>>('/fee-structures?page_size=50').then((p) => setList(p.items)).catch(() => setList([]))
  useEffect(() => {
    loadList()
  }, [])

  // The plan follows every keystroke, after a short pause.
  useEffect(() => {
    const c = new AbortController()
    const t = setTimeout(async () => {
      try {
        const p = await api<Plan>('/fee-plans/preview', {
          method: 'POST',
          signal: c.signal,
          body: { heads: heads.filter((h) => h.amount > 0), instalments: inst, scholarship_percent: scholarship, scholarship_head: 'tuition', admission_date: admission },
        })
        setPlan(p)
        setProblem(null)
      } catch (e) {
        if ((e as Error).name !== 'AbortError') setProblem((e as ApiError).message)
      }
    }, 180)
    return () => {
      clearTimeout(t)
      c.abort()
    }
  }, [heads, inst, scholarship, admission])

  const percentSum = inst.reduce((s, i) => s + i.percent, 0)
  const setHead = (i: number, h: Partial<Head>) => setHeads((hs) => hs.map((x, j) => (j === i ? { ...x, ...h } : x)))
  const setI = (i: number, v: Partial<Inst>) => setInst((xs) => xs.map((x, j) => (j === i ? { ...x, ...v } : x)))

  const save = async () => {
    setSaving(true)
    try {
      await api('/fee-structures', {
        method: 'POST',
        idempotencyKey: saveKey.current,
        body: { programme_id: programme, intake_id: intake, name, ...(source ? { source } : {}), heads, instalments: inst },
      })
      saveKey.current = newIdempotencyKey()
      flash('Draft saved. The finance head can approve it.')
      loadList()
    } catch (e) {
      const err = e as ApiError
      flash(err.fields[0] ? `${err.fields[0].name}: ${err.fields[0].problem}` : err.message, 'bad')
    } finally {
      setSaving(false)
    }
  }

  const approve = async (s: Structure) => {
    try {
      await api(`/fee-structures/${s.id}/approve`, { method: 'POST', version: s.version })
      flash(`${s.name} approved. Older versions for this intake retire.`)
      loadList()
    } catch (e) {
      flash((e as ApiError).message, 'bad')
    }
  }

  const field = 'h-10 rounded-xl border hairline bg-ink px-3 text-sm outline-none focus:border-paper/40'

  return (
    <div className="grid gap-6 lg:grid-cols-[1.1fr_0.9fr]">
      {/* Builder */}
      <div className="rounded-[24px] border hairline bg-ink-2/60 p-5 md:p-6">
        <p className="font-mono text-[10px] uppercase tracking-[0.3em] text-mute">Fee heads</p>
        <ul className="mt-3 flex flex-col gap-2">
          <AnimatePresence initial={false}>
            {heads.map((h, i) => (
              <motion.li key={i} layout initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} className="grid grid-cols-[10px_1fr_110px_auto_auto] items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: HUES[i % HUES.length] }} />
                <input aria-label="Fee head" className={field} value={h.name} onChange={(e) => setHead(i, { name: e.target.value, code: e.target.value.toLowerCase().trim().replace(/[^a-z]+/g, '_').replace(/^_|_$/g, '') })} />
                <input aria-label={`${h.name} amount in rupees`} className={`${field} text-right tabular-nums`} type="number" min={0} step={100} value={h.amount} onChange={(e) => setHead(i, { amount: Math.max(0, Math.round(Number(e.target.value))) })} />
                <button
                  type="button"
                  onClick={() => setHead(i, { refundable: !h.refundable })}
                  title="Refundable deposit"
                  className={`flex h-10 items-center gap-1 rounded-xl px-2 text-[11px] transition-colors ${h.refundable ? 'bg-teal/15 text-teal' : 'text-mute hover:text-paper'}`}
                >
                  <Snowflake size={13} /> <span className="hidden sm:inline">deposit</span>
                </button>
                <button type="button" aria-label={`Remove ${h.name}`} onClick={() => setHeads((hs) => hs.filter((_, j) => j !== i))} disabled={heads.length === 1} className="flex h-10 w-8 items-center justify-center rounded-xl text-mute hover:text-coral disabled:opacity-30">
                  <Minus size={14} />
                </button>
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>
        <button type="button" onClick={() => setHeads((hs) => [...hs, { code: `other_${'abcdefghijklmnopqrst'[hs.length]}`, name: `Other ${hs.length + 1}`, amount: 1000, refundable: false }])} className="mt-2 flex items-center gap-1.5 text-xs text-mute hover:text-paper">
          <Plus size={13} /> Add a fee head
        </button>

        <div className="mt-7 flex items-baseline justify-between">
          <p className="font-mono text-[10px] uppercase tracking-[0.3em] text-mute">Instalments</p>
          <motion.span key={percentSum} initial={{ scale: 1.3 }} animate={{ scale: 1 }} className={`font-mono text-xs ${percentSum === 100 ? 'text-leaf' : 'text-coral'}`}>
            {percentSum}% of 100%
          </motion.span>
        </div>
        <ul className="mt-3 flex flex-col gap-3">
          {inst.map((x, i) => (
            <li key={i} className="grid grid-cols-[1fr_auto] items-center gap-3 sm:grid-cols-[1fr_150px_auto]">
              <label className="flex items-center gap-3">
                <input aria-label={`Instalment ${i + 1} percent`} type="range" min={5} max={100} step={5} value={x.percent} onChange={(e) => setI(i, { percent: Number(e.target.value) })} className="flex-1 accent-marigold" />
                <span className="w-10 text-right font-mono text-sm tabular-nums">{x.percent}%</span>
              </label>
              {i === 0 ? (
                <span className="text-xs text-mute sm:text-right">at admission</span>
              ) : (
                <input aria-label={`Instalment ${i + 1} due date`} type="date" className={field} value={x.due_on ?? ''} onChange={(e) => setI(i, { due_kind: 'on_date', due_on: e.target.value || null })} />
              )}
              <button type="button" aria-label="Remove instalment" disabled={inst.length === 1 || i === 0} onClick={() => setInst((xs) => xs.filter((_, j) => j !== i))} className="hidden h-10 w-8 items-center justify-center rounded-xl text-mute hover:text-coral disabled:opacity-30 sm:flex">
                <Minus size={14} />
              </button>
            </li>
          ))}
        </ul>
        <button type="button" onClick={() => setInst((xs) => [...xs, { percent: 10, due_kind: 'on_date', due_on: '2027-10-01' }])} className="mt-2 flex items-center gap-1.5 text-xs text-mute hover:text-paper">
          <Plus size={13} /> Add an instalment
        </button>

        <div className="mt-7 grid gap-3 sm:grid-cols-2">
          <label className="text-xs text-paper/70">
            Try a scholarship on tuition: <span className="font-mono text-marigold">{scholarship}%</span>
            <input type="range" min={0} max={50} step={5} value={scholarship} onChange={(e) => setScholarship(Number(e.target.value))} className="mt-2 w-full accent-marigold" />
          </label>
          <label className="text-xs text-paper/70">
            Admission date
            <input type="date" value={admission} onChange={(e) => setAdmission(e.target.value)} className={`${field} mt-1 w-full`} />
          </label>
        </div>

        {can('fee_structure.manage') && (
          <div className="mt-7 border-t hairline pt-5">
            <p className="font-mono text-[10px] uppercase tracking-[0.3em] text-mute">Save as a draft</p>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              <select aria-label="Programme" className={field} value={programme} onChange={(e) => setProgramme(e.target.value)}>
                <option value="">Programme…</option>
                {Object.entries(labels.programmes ?? {}).map(([id, t]) => (
                  <option key={id} value={id}>
                    {t}
                  </option>
                ))}
              </select>
              <select aria-label="Intake" className={field} value={intake} onChange={(e) => setIntake(e.target.value)}>
                <option value="">Intake…</option>
                {Object.entries(labels.intakes ?? {}).map(([id, t]) => (
                  <option key={id} value={id}>
                    {t}
                  </option>
                ))}
              </select>
              <input aria-label="Name" className={field} value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" />
              <input aria-label="Source" className={field} value={source} onChange={(e) => setSource(e.target.value)} placeholder="Source, e.g. fee committee minutes" />
            </div>
            <motion.button whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.98 }} disabled={saving || !programme || !intake || percentSum !== 100} onClick={save} className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-2xl bg-marigold text-sm font-medium text-ink disabled:opacity-40">
              {saving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />} Save draft
            </motion.button>
            <p className="mt-2 text-xs text-mute">Another person, the finance head, approves it. Approved structures are frozen.</p>
          </div>
        )}
      </div>

      {/* Live plan */}
      <div className="flex flex-col gap-6">
        <div className="relative overflow-hidden rounded-[24px] border hairline bg-ink-2/60 p-6">
          <div className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-marigold/10 blur-3xl" />
          <p className="font-mono text-[10px] uppercase tracking-[0.3em] text-mute">The plan, live</p>
          {plan && (
            <>
              <dl className="mt-4 space-y-2 text-sm">
                <div className="flex justify-between">
                  <dt className="text-paper/60">Total of fee heads</dt>
                  <dd><Money paise={plan.total_paise} /></dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-paper/60">Scholarship ({scholarship}% of tuition)</dt>
                  <dd className="text-leaf">−<Money paise={plan.scholarship_paise} /></dd>
                </div>
                <div className="flex items-baseline justify-between border-t hairline pt-3">
                  <dt>Payable</dt>
                  <dd className="font-display text-4xl text-marigold"><Money paise={plan.payable_paise} /></dd>
                </div>
                {plan.refundable_paise > 0 && (
                  <p className="text-xs text-teal">
                    Includes a refundable deposit of {INR(plan.refundable_paise)}, held, not earned.
                  </p>
                )}
              </dl>
              {/* Instalments as one bar, each part sized by its amount. */}
              <div className="mt-6 flex h-4 overflow-hidden rounded-full bg-ink">
                {plan.instalments.map((x, i) => (
                  <motion.span key={i} layout animate={{ flexGrow: x.amount_paise }} transition={{ type: 'spring', stiffness: 200, damping: 26 }} style={{ background: HUES[i % HUES.length], flexBasis: 0 }} className="border-r-2 border-ink-2 last:border-0" />
                ))}
              </div>
              <ol className="mt-4 space-y-2">
                {plan.instalments.map((x, i) => (
                  <motion.li key={i} layout initial={{ opacity: 0, x: 10 }} animate={{ opacity: 1, x: 0 }} className="flex items-center justify-between text-sm">
                    <span className="flex items-center gap-2">
                      <span className="h-2 w-2 rounded-full" style={{ background: HUES[i % HUES.length] }} />
                      {new Date(`${x.due}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                      <span className="font-mono text-[11px] text-mute">{x.percent}%</span>
                    </span>
                    <Money paise={x.amount_paise} />
                  </motion.li>
                ))}
              </ol>
              <p className="mt-4 text-xs text-mute">Whole rupees. The last instalment takes any rounding difference.</p>
            </>
          )}
          <AnimatePresence>
            {problem && (
              <motion.p initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} role="alert" className="mt-4 rounded-xl bg-coral/10 px-3 py-2 text-sm text-coral">
                {problem}
              </motion.p>
            )}
          </AnimatePresence>
        </div>

        <div className="rounded-[24px] border hairline bg-ink-2/60 p-5">
          <p className="font-mono text-[10px] uppercase tracking-[0.3em] text-mute">Fee structures</p>
          {list === null && <div className="mt-3 h-14 animate-pulse rounded-xl bg-paper/[0.03]" />}
          {list?.length === 0 && <p className="mt-3 text-sm text-mute">None yet.</p>}
          <ul className="mt-2">
            {list?.map((s, i) => (
              <motion.li key={s.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: s.status === 'retired' ? 0.5 : 1, y: 0 }} transition={{ delay: i * 0.04 }} className="flex items-center justify-between gap-3 border-b hairline py-3 last:border-0">
                <div className="min-w-0">
                  <p className="truncate text-sm">{s.name}</p>
                  <p className="font-mono text-[11px] text-mute">
                    {INR(s.total_paise)} · {labels.intakes?.[s.intake_id] ?? ''}
                  </p>
                </div>
                {s.status === 'draft' && can('fee_structure.approve') && s.created_by !== session?.me.user.id ? (
                  <motion.button whileHover={{ scale: 1.05 }} whileTap={{ scale: 0.95 }} onClick={() => approve(s)} className="flex shrink-0 items-center gap-1.5 rounded-full bg-leaf/15 px-3 py-1.5 text-xs text-leaf">
                    <BadgeCheck size={13} /> Approve
                  </motion.button>
                ) : (
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${s.status === 'approved' ? 'bg-leaf/15 text-leaf' : s.status === 'draft' ? 'bg-marigold/15 text-marigold' : 'text-mute'}`}>{s.status}</span>
                )}
              </motion.li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  )
}
