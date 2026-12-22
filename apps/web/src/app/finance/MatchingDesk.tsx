import { AnimatePresence, LayoutGroup, motion } from 'motion/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Ban, CheckCircle2, Filter, Phone, Scissors, Search, Sparkles, Upload, X } from 'lucide-react'
import { api, ApiError, newIdempotencyKey } from '../../lib/api'
import { useSession } from '../../lib/session'
import { shortDate } from '../admissions/types'
import { ImportDrawer } from './ImportDrawer'
import { Receipt } from './Receipt'
import { SIGNALS, rupees, type Allocated, type Candidate, type Candidates, type Payment } from './types'

type Page = { items: Payment[]; next_cursor: string | null }
const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'big', label: '≥ ₹10,000' },
  { id: 'old', label: 'Older than 3 days' },
  { id: 'low', label: 'Score below 50' },
] as const

/**
 * Payment matching, CI-S3 (PRD §6.4, §3.3). Bank lines on the left, the
 * students they might belong to in the middle (each score built from four
 * signals), and the chosen student's fee plan on the right. J/K move, M matches.
 */
export function MatchingDesk() {
  const { can } = useSession()
  const [lines, setLines] = useState<Payment[] | null>(null)
  const [summary, setSummary] = useState<{ by_status: Record<string, { count: number; paise: number }>; last_import_at: string | null } | null>(null)
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['id']>('all')
  const [selected, setSelected] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)
  const [done, setDone] = useState<{ result: Allocated; name: string; app: string } | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const q = { all: '', big: '&min_amount=10000', old: '&older_than_days=3', low: '&max_score=49' }[filter]
      const [p, s] = await Promise.all([api<Page>(`/payments?status=queued&page_size=100${q}`), api<typeof summary>('/payments/summary')])
      setLines(p.items)
      setSummary(s)
      setSelected((cur) => (cur && p.items.some((x) => x.id === cur) ? cur : (p.items[0]?.id ?? null)))
    } catch (e) {
      setError((e as Error).message)
    }
  }, [filter])
  useEffect(() => {
    load()
  }, [load])

  const index = lines?.findIndex((l) => l.id === selected) ?? -1
  const line = index >= 0 ? lines![index] : null

  // J/K move through the queue (M is handled by the candidate column).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!lines?.length || (e.target as HTMLElement).closest('input,textarea,select') || e.metaKey || e.ctrlKey) return
      if (e.key === 'j' || e.key === 'k') {
        const next = Math.min(lines.length - 1, Math.max(0, index + (e.key === 'j' ? 1 : -1)))
        setSelected(lines[next].id)
        document.getElementById(`line-${lines[next].id}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lines, index])

  const queued = summary?.by_status.queued
  return (
    <div>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-wrap gap-6">
          <Stat label="Waiting" value={queued?.count ?? 0} hue="#FFB020" sub={queued ? rupees(queued.paise) : '₹0'} />
          <Stat label="Receipted" value={summary?.by_status.receipted?.count ?? 0} hue="#7EE081" sub={summary?.by_status.receipted ? rupees(summary.by_status.receipted.paise) : '₹0'} />
          <Stat label="Not a fee" value={summary?.by_status.not_fee?.count ?? 0} hue="#8A8F98" />
        </div>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          <div className="flex max-w-full items-center gap-1 overflow-x-auto whitespace-nowrap rounded-full border hairline p-1 text-xs">
            <Filter size={13} className="ml-2 shrink-0 text-mute" />
            {FILTERS.map((f) => (
              <button key={f.id} onClick={() => setFilter(f.id)} className={`relative shrink-0 rounded-full px-3 py-1.5 ${filter === f.id ? 'text-ink' : 'text-mute hover:text-paper'}`}>
                {filter === f.id && <motion.span layoutId="pay-filter" className="absolute inset-0 rounded-full bg-marigold" transition={{ type: 'spring', stiffness: 420, damping: 34 }} />}
                <span className="relative">{f.label}</span>
              </button>
            ))}
          </div>
          {can('payment.import') && (
            <motion.button whileTap={{ scale: 0.96 }} onClick={() => setImporting(true)} className="flex items-center gap-2 rounded-full bg-leaf px-4 py-2 text-sm font-medium text-ink">
              <Upload size={15} /> Import statement
            </motion.button>
          )}
        </div>
      </div>
      {error && <p className="mb-4 rounded-2xl border border-coral/40 bg-coral/10 p-3 text-sm text-coral">{error}</p>}

      <AnimatePresence>{done && <Receipt key="receipt" {...done} onClose={() => setDone(null)} />}</AnimatePresence>

      {lines && lines.length === 0 ? (
        <Empty filtered={filter !== 'all'} last={summary?.last_import_at ?? null} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)_minmax(0,300px)]">
          <Queue lines={lines} selected={selected} onSelect={setSelected} />
          {line ? (
            <Desk
              key={line.id}
              line={line}
              onDone={async (r, name, app) => {
                setDone({ result: r, name, app })
                await load()
              }}
              onChanged={load}
            />
          ) : (
            <div className="rounded-3xl border hairline bg-ink-2 p-8 text-sm text-mute lg:col-span-2">Loading the queue…</div>
          )}
        </div>
      )}
      <AnimatePresence>
        {importing && (
          <ImportDrawer
            onClose={() => setImporting(false)}
            onImported={async () => {
              await load()
            }}
          />
        )}
      </AnimatePresence>
    </div>
  )
}

function Stat({ label, value, hue, sub }: { label: string; value: number; hue: string; sub?: string }) {
  return (
    <div>
      <p className="font-mono text-[10px] uppercase tracking-[0.25em] text-mute">{label}</p>
      <p className="font-display text-3xl" style={{ color: hue }}>
        <motion.span key={value} initial={{ y: 10, opacity: 0 }} animate={{ y: 0, opacity: 1 }} className="inline-block tabular-nums">
          {value}
        </motion.span>
        {sub && <span className="ml-2 font-mono text-xs text-mute">{sub}</span>}
      </p>
    </div>
  )
}

function Empty({ filtered, last }: { filtered: boolean; last: string | null }) {
  return (
    <motion.div initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} className="grid place-items-center rounded-3xl border hairline bg-ink-2 px-6 py-20 text-center">
      <motion.div animate={{ rotate: [0, 8, -8, 0] }} transition={{ duration: 2.4, repeat: Infinity, repeatDelay: 2 }}>
        <CheckCircle2 size={44} className="text-leaf" />
      </motion.div>
      <p className="mt-4 font-display text-2xl">{filtered ? 'Nothing matches this filter.' : 'All payments are matched.'}</p>
      {last && (
        <p className="mt-1 text-sm text-mute">
          Last import {new Date(last).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })}
        </p>
      )}
    </motion.div>
  )
}

function Queue({ lines, selected, onSelect }: { lines: Payment[] | null; selected: string | null; onSelect: (id: string) => void }) {
  return (
    <section className="rounded-3xl border hairline bg-ink-2 p-3 lg:max-h-[72vh] lg:overflow-y-auto">
      <p className="px-2 pb-2 pt-1 font-mono text-[10px] uppercase tracking-[0.25em] text-mute">
        Bank lines · <kbd className="text-paper">J</kbd>/<kbd className="text-paper">K</kbd>
      </p>
      <LayoutGroup>
        <AnimatePresence initial={false}>
          {(lines ?? []).map((l, i) => {
            const on = l.id === selected
            return (
              <motion.button
                layout
                id={`line-${l.id}`}
                key={l.id}
                initial={{ opacity: 0, x: -14 }}
                animate={{ opacity: 1, x: 0, transition: { delay: Math.min(i, 12) * 0.03 } }}
                exit={{ opacity: 0, x: 60, height: 0, marginBottom: 0, transition: { duration: 0.35 } }}
                onClick={() => onSelect(l.id)}
                className={`relative mb-1.5 block w-full overflow-hidden rounded-2xl p-3 text-left transition-colors ${on ? 'bg-ink' : 'hover:bg-ink/60'}`}
              >
                {on && <motion.span layoutId="line-on" className="absolute inset-y-2 left-0 w-1 rounded-full bg-marigold" />}
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-display text-lg tabular-nums">{rupees(l.amount_paise)}</span>
                  <span className={`font-mono text-[10px] ${l.age_days > 3 ? 'text-coral' : 'text-mute'}`}>{l.age_days === 0 ? 'today' : `${l.age_days}d`}</span>
                </div>
                <p className="mt-0.5 truncate font-mono text-[11px] text-mute">{l.narration}</p>
                <div className="mt-2 flex items-center gap-2">
                  <ScoreDot score={l.best_score} />
                  <span className="truncate text-xs text-mute">{l.best_name ? `best: ${l.best_name}` : 'no candidate'}</span>
                </div>
              </motion.button>
            )
          })}
        </AnimatePresence>
      </LayoutGroup>
      {lines === null && [0, 1, 2, 3].map((k) => <div key={k} className="mb-1.5 h-20 animate-pulse rounded-2xl bg-ink/60" />)}
    </section>
  )
}

function ScoreDot({ score }: { score: number | null }) {
  const s = score ?? 0
  const hue = s >= 90 ? '#7EE081' : s >= 60 ? '#FFB020' : '#FF5D5D'
  return (
    <span className="flex items-center gap-1.5 font-mono text-[11px]" style={{ color: hue }}>
      <svg width="18" height="18" viewBox="0 0 36 36" className="-rotate-90">
        <circle cx="18" cy="18" r="15" fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="5" />
        <motion.circle cx="18" cy="18" r="15" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" strokeDasharray="94.2" initial={{ strokeDashoffset: 94.2 }} animate={{ strokeDashoffset: 94.2 * (1 - s / 100) }} transition={{ duration: 0.8 }} />
      </svg>
      {score ?? '–'}
    </span>
  )
}

type Part = { instalment_id: string; amount: string }

/** The middle and right columns for one bank line. */
function Desk({ line, onDone, onChanged }: { line: Payment; onDone: (r: Allocated, name: string, app: string) => void; onChanged: () => void }) {
  const { can } = useSession()
  const [data, setData] = useState<Candidates | null>(null)
  const [q, setQ] = useState('')
  const [pick, setPick] = useState(0)
  const [split, setSplit] = useState<Part[] | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notFee, setNotFee] = useState(false)
  const [ask, setAsk] = useState(false)
  const keyRef = useRef(newIdempotencyKey())

  useEffect(() => {
    const ctl = new AbortController()
    const t = setTimeout(
      () =>
        api<Candidates>(`/payments/${line.id}/candidates?limit=6${q ? `&q=${encodeURIComponent(q)}` : ''}`, { signal: ctl.signal })
          .then((d) => {
            setData(d)
            setPick(0)
          })
          .catch((e) => (e as Error).name !== 'AbortError' && setError((e as Error).message)),
      q ? 250 : 0,
    )
    return () => {
      clearTimeout(t)
      ctl.abort()
    }
  }, [line.id, q])

  const c: Candidate | undefined = data?.candidates[pick]
  const open = useMemo(() => c?.instalments.filter((i) => i.outstanding_paise > 0) ?? [], [c])
  const canMatch = can('payment.match')

  const match = useCallback(async () => {
    if (!c || busy) return
    const allocations = split
      ? split.filter((p) => Number(p.amount) > 0).map((p) => ({ instalment_id: p.instalment_id, amount: Number(p.amount) }))
      : c.instalment_id
        ? [{ instalment_id: c.instalment_id, amount: line.amount_paise / 100 }]
        : // Not exactly one instalment: pay the earliest first, the rest is credit.
          earliestFirst(line.amount_paise, open)
    if (!allocations.length) {
      if (!open.length) setError(`${c.name} has nothing due. Put the money on credit from the ledger, or choose someone else.`)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const r = await api<Allocated>(`/payments/${line.id}/allocations`, { method: 'POST', body: { allocations, ...(note.trim() ? { note: note.trim() } : {}) }, idempotencyKey: keyRef.current })
      onDone(r, c.name, c.application_no)
    } catch (e) {
      const err = e as ApiError
      setError(err.code === 'OVER_ALLOCATED' ? `${err.message} Lower one of the amounts.` : err.message)
      if (err.code !== 'NETWORK') keyRef.current = newIdempotencyKey()
    } finally {
      setBusy(false)
    }
  }, [c, busy, split, line, open, note, onDone])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input,textarea,select') || e.metaKey || e.ctrlKey) return
      if (e.key === 'm' && canMatch) match()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [match, canMatch])

  const total = split ? split.reduce((s, p) => s + Math.round(Number(p.amount || 0) * 100), 0) : line.amount_paise
  const over = total > line.amount_paise

  return (
    <>
      <section className="min-w-0 rounded-3xl border hairline bg-ink-2 p-4">
        <div className="mb-4 rounded-2xl bg-ink p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <motion.p initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="font-display text-4xl tabular-nums">
              {rupees(line.amount_paise)}
            </motion.p>
            <span className="font-mono text-xs text-mute">
              {shortDate(line.value_date)} · {line.bank_reference}
            </span>
          </div>
          <p className="mt-1 break-words font-mono text-sm text-marigold">{line.narration}</p>
          {line.payer_name && <p className="mt-1 text-xs text-mute">Payer as read: {line.payer_name}</p>}
        </div>
        <div className="mb-3 flex items-center gap-2 rounded-full border hairline px-3 py-2">
          <Search size={14} className="text-mute" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search student, guardian or number" className="w-full bg-transparent text-sm outline-none placeholder:text-mute" />
          {q && <X size={14} className="cursor-pointer text-mute" onClick={() => setQ('')} />}
        </div>
        <p className="mb-2 flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.25em] text-mute">
          <span>Possible students</span>
          {data && <span>{data.formula} · automatic from {data.automatic_from}</span>}
        </p>
        <div className="space-y-2">
          {data?.candidates.map((x, i) => (
            <CandidateCard key={x.application_id} c={x} on={i === pick} index={i} onClick={() => { setPick(i); setSplit(null) }} />
          ))}
          {data && !data.candidates.length && <p className="rounded-2xl bg-ink p-4 text-sm text-mute">Nobody with an open fee plan fits. Search by name, or mark it as not a fee.</p>}
          {!data && [0, 1, 2].map((k) => <div key={k} className="h-28 animate-pulse rounded-2xl bg-ink" />)}
        </div>
      </section>

      <section className="rounded-3xl border hairline bg-ink-2 p-4">
        <p className="mb-3 font-mono text-[10px] uppercase tracking-[0.25em] text-leaf">Fee plan</p>
        {c ? (
          <>
            <p className="font-display text-xl">{c.name}</p>
            <p className="font-mono text-xs text-mute">
              {c.student_no ?? c.application_no} · {c.status}
              {c.section ? ` · ${c.section}` : ''}
            </p>
            {c.guardian_name && <p className="mt-1 text-xs text-mute">Guardian: {c.guardian_name}</p>}
            <ol className="mt-4 space-y-2">
              {c.instalments.map((i) => {
                const target = i.id === c.instalment_id
                const part = split?.find((p) => p.instalment_id === i.id)
                return (
                  <li key={i.id} className={`rounded-2xl border p-3 ${target ? 'border-leaf/60 bg-leaf/10' : 'hairline'}`}>
                    <div className="flex items-baseline justify-between">
                      <span className="text-sm">Instalment {i.seq}</span>
                      <span className={`font-mono text-sm ${i.outstanding_paise ? '' : 'text-leaf'}`}>{i.outstanding_paise ? rupees(i.outstanding_paise) : 'paid'}</span>
                    </div>
                    <p className="font-mono text-[10px] text-mute">due {shortDate(i.due)}</p>
                    {part && (
                      <input
                        inputMode="decimal"
                        value={part.amount}
                        onChange={(e) => setSplit(split!.map((p) => (p.instalment_id === i.id ? { ...p, amount: e.target.value } : p)))}
                        className="mt-2 w-full rounded-xl border hairline bg-ink px-3 py-1.5 font-mono text-sm outline-none focus:border-leaf"
                        aria-label={`Amount for instalment ${i.seq}`}
                      />
                    )}
                  </li>
                )
              })}
            </ol>
            {split && (
              <p className={`mt-2 font-mono text-xs ${over ? 'text-coral' : 'text-mute'}`}>
                {rupees(total)} of {rupees(line.amount_paise)}
                {!over && total < line.amount_paise ? ` · ${rupees(line.amount_paise - total)} becomes credit` : ''}
                {over ? ' · more than the payment' : ''}
              </p>
            )}
            {c.contact && (
              <AnimatePresence>
                {ask && (
                  <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
                    <div className="mt-3 rounded-2xl bg-ink p-3 text-sm">
                      <p className="text-mute">Registered numbers</p>
                      {c.contact.guardian_mobile && (
                        <a href={`tel:${c.contact.guardian_mobile}`} className="mt-1 block font-mono text-teal">
                          {c.guardian_name}: {c.contact.guardian_mobile}
                        </a>
                      )}
                      <a href={`tel:${c.contact.mobile}`} className="block font-mono text-teal">
                        {c.name}: {c.contact.mobile}
                      </a>
                      <p className="mt-2 text-xs text-mute">Ask for the last four digits of the bank reference ({line.bank_reference.slice(-4)}).</p>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            )}
            {canMatch && (
              <>
                <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="Note (e.g. called registered number, last 4 digits agree)" className="mt-3 w-full resize-none rounded-2xl border hairline bg-ink p-3 text-sm outline-none placeholder:text-mute focus:border-leaf" />
                {error && (
                  <motion.p initial={{ x: -6 }} animate={{ x: [0, -6, 6, -3, 0] }} className="mt-2 rounded-xl border border-coral/40 bg-coral/10 p-2 text-xs text-coral">
                    {error}
                  </motion.p>
                )}
                <motion.button whileTap={{ scale: 0.97 }} disabled={busy || over} onClick={match} className="mt-3 flex w-full items-center justify-center gap-2 rounded-full bg-leaf px-4 py-2.5 text-sm font-medium text-ink disabled:opacity-45">
                  <CheckCircle2 size={15} /> {busy ? 'Matching…' : `Match to ${c.name.split(' ')[0]}`} <kbd className="ml-1 rounded bg-ink/15 px-1.5 font-mono text-[10px]">M</kbd>
                </motion.button>
                <div className="mt-2 grid grid-cols-3 gap-2 text-xs">
                  <Small icon={Scissors} label={split ? 'Undo split' : 'Split'} onClick={() => setSplit(split ? null : open.map((i) => ({ instalment_id: i.id, amount: i.id === c.instalment_id ? String(line.amount_paise / 100) : '' })))} disabled={!open.length} />
                  <Small icon={Phone} label="Ask guardian" onClick={() => setAsk(!ask)} disabled={!c.contact} />
                  <Small icon={Ban} label="Not a fee" onClick={() => setNotFee(true)} />
                </div>
              </>
            )}
          </>
        ) : (
          <p className="text-sm text-mute">Choose a student to see the plan.</p>
        )}
        <AnimatePresence>{notFee && <NotFee line={line} onClose={() => setNotFee(false)} onDone={onChanged} />}</AnimatePresence>
      </section>
    </>
  )
}

function earliestFirst(amount: number, open: { id: string; outstanding_paise: number }[]) {
  const out: { instalment_id: string; amount: number }[] = []
  let left = amount
  for (const i of open) {
    if (left <= 0) break
    const take = Math.min(left, i.outstanding_paise)
    out.push({ instalment_id: i.id, amount: take / 100 })
    left -= take
  }
  return out
}

function Small({ icon: Icon, label, onClick, disabled }: { icon: typeof Ban; label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <motion.button whileTap={{ scale: 0.95 }} onClick={onClick} disabled={disabled} className="flex flex-col items-center gap-1 rounded-2xl border hairline px-2 py-2 text-mute hover:text-paper disabled:opacity-35">
      <Icon size={14} /> {label}
    </motion.button>
  )
}

/** One candidate: the score builds up signal by signal, each with its reason. */
function CandidateCard({ c, on, index, onClick }: { c: Candidate; on: boolean; index: number; onClick: () => void }) {
  return (
    <motion.button
      layout
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0, transition: { delay: index * 0.06 } }}
      onClick={onClick}
      className={`block w-full rounded-2xl border p-3 text-left transition-colors ${on ? 'border-marigold/60 bg-ink' : 'hairline hover:bg-ink/60'}`}
    >
      <div className="flex items-baseline justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-medium">
            {c.name} {c.reasons.reference ? <Sparkles size={12} className="inline text-teal" /> : null}
          </p>
          <p className="truncate font-mono text-[11px] text-mute">
            {c.application_no}
            {c.guardian_name ? ` · ${c.guardian_name}` : ''}
          </p>
        </div>
        <p className="font-display text-3xl tabular-nums" style={{ color: c.score >= 90 ? '#7EE081' : c.score >= 60 ? '#FFB020' : '#FF8A5B' }}>
          {c.score}
        </p>
      </div>
      {/* The bar: four segments, sized by their weight, filled by what they earned. */}
      <div className="mt-2 flex h-2 gap-0.5 overflow-hidden rounded-full">
        {SIGNALS.map((s, k) => (
          <div key={s.key} className="relative h-full overflow-hidden rounded-full bg-paper/10" style={{ flexBasis: `${s.max}%` }}>
            <motion.div className="absolute inset-y-0 left-0 rounded-full" style={{ background: s.hue }} initial={{ width: 0 }} animate={{ width: `${(c.reasons[s.key] / s.max) * 100}%` }} transition={{ delay: 0.15 + index * 0.06 + k * 0.18, duration: 0.5, ease: [0.16, 1, 0.3, 1] }} />
          </div>
        ))}
      </div>
      <AnimatePresence initial={false}>
        {on && (
          <motion.ul initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            {SIGNALS.map((s) => (
              <li key={s.key} className="mt-2 flex gap-2 text-xs">
                <span className="w-16 shrink-0 font-mono tabular-nums" style={{ color: s.hue }}>
                  {c.reasons[s.key]}/{s.max}
                </span>
                <span className="text-mute">
                  <span className="text-paper">{s.label}.</span> {c.explain[s.key]}
                </span>
              </li>
            ))}
          </motion.ul>
        )}
      </AnimatePresence>
    </motion.button>
  )
}

function NotFee({ line, onClose, onDone }: { line: Payment; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    setBusy(true)
    try {
      await api(`/payments/${line.id}/not-fee`, { method: 'POST', body: { reason }, version: line.version })
      onClose()
      onDone()
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }
  return (
    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 10 }} className="mt-3 rounded-2xl border border-coral/40 bg-ink p-3">
      <p className="text-sm">Why is this not a fee?</p>
      <input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Caterer returned the deposit" className="mt-2 w-full rounded-xl border hairline bg-ink-2 px-3 py-2 text-sm outline-none" />
      {error && <p className="mt-1 text-xs text-coral">{error}</p>}
      <div className="mt-2 flex justify-end gap-2 text-sm">
        <button onClick={onClose} className="px-3 py-1.5 text-mute">Cancel</button>
        <button disabled={busy || reason.trim().length < 5} onClick={save} className="rounded-full bg-coral px-4 py-1.5 text-ink disabled:opacity-45">
          Take out of queue
        </button>
      </div>
    </motion.div>
  )
}
