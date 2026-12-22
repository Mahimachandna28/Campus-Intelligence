import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { Search, Undo2, ShieldCheck } from 'lucide-react'
import { api, ApiError, newIdempotencyKey } from '../../lib/api'
import { useSession } from '../../lib/session'
import { shortDate } from '../admissions/types'
import { rupees } from './types'

type Row = { application_no: string; full_name: string; status: string; student_no: string | null; guardian_name: string | null; payable_paise: number; paid_paise: number; due_paise: number; next_due: string | null }
type Ledger = {
  application: { application_no: string; full_name: string; status: string; student_no: string | null; section: string | null; guardian_name: string | null }
  plan: { total_paise: number; scholarship_paise: number; scholarship_code: string | null; waived_paise: number; payable_paise: number } | null
  instalments: { id: string; seq: number; due: string; amount_paise: number; paid_paise: number; outstanding_paise: number }[]
  entries: { id: string; amount_paise: number; how: string; note: string | null; seq: number | null; bank_reference: string; value_date: string; approved_by: string | null; receipt_no: string | null; reversed: boolean; created_at: string }[]
  requests: { id: string; kind: string; status: string; amount_paise: number | null; reason: string; requested_by: string; decided_by: string | null }[]
  totals: { paid_paise: number; due_paise: number; overdue_paise: number; credit_paise: number }
}

/** Student ledger (PRD §6.4 H): every rupee in and out, reversals shown, never hidden. */
export function LedgerView() {
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<Row[] | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  useEffect(() => {
    const t = setTimeout(() => api<{ items: Row[] }>(`/ledgers${q ? `?q=${encodeURIComponent(q)}` : ''}`).then((r) => setRows(r.items)), 200)
    return () => clearTimeout(t)
  }, [q])
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,360px)_1fr]">
      <section className="rounded-3xl border hairline bg-ink-2 p-3 lg:max-h-[74vh] lg:overflow-y-auto">
        <div className="mb-2 flex items-center gap-2 rounded-full border hairline px-3 py-2">
          <Search size={14} className="text-mute" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, guardian or number" className="w-full bg-transparent text-sm outline-none placeholder:text-mute" />
        </div>
        {rows?.map((r, i) => {
          const share = r.payable_paise ? r.paid_paise / r.payable_paise : 0
          return (
            <motion.button key={r.application_no} initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { delay: Math.min(i, 15) * 0.02 } }} onClick={() => setOpen(r.application_no)} className={`mb-1 block w-full rounded-2xl p-3 text-left ${open === r.application_no ? 'bg-ink' : 'hover:bg-ink/60'}`}>
              <div className="flex justify-between gap-2">
                <span className="truncate">{r.full_name}</span>
                <span className="font-mono text-xs text-mute">{r.student_no ?? r.application_no}</span>
              </div>
              <div className="mt-2 h-1 overflow-hidden rounded-full bg-paper/10">
                <motion.div className="h-full rounded-full bg-leaf" initial={{ width: 0 }} animate={{ width: `${share * 100}%` }} transition={{ duration: 0.8 }} />
              </div>
              <p className="mt-1 font-mono text-[10px] text-mute">
                {rupees(r.paid_paise)} paid · {rupees(r.due_paise)} due{r.next_due ? ` · next ${shortDate(r.next_due)}` : ''}
              </p>
            </motion.button>
          )
        })}
      </section>
      <AnimatePresence mode="wait">{open ? <Detail key={open} no={open} /> : <p className="rounded-3xl border hairline bg-ink-2 p-10 text-center text-mute">Choose a student.</p>}</AnimatePresence>
    </div>
  )
}

function Detail({ no }: { no: string }) {
  const { can } = useSession()
  const [l, setL] = useState<Ledger | null>(null)
  const [form, setForm] = useState<'refund' | 'waiver' | null>(null)
  const load = () => api<Ledger>(`/ledgers/${no}`).then(setL)
  useEffect(() => {
    load()
  }, [no])
  if (!l) return <div className="h-80 animate-pulse rounded-3xl bg-ink-2" />
  const t = l.totals
  return (
    <motion.section initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} className="min-w-0 rounded-3xl border hairline bg-ink-2 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-3xl">{l.application.full_name}</h2>
          <p className="font-mono text-xs text-mute">
            {l.application.student_no ?? l.application.application_no} · {l.application.status}
            {l.application.section ? ` · ${l.application.section}` : ''}
          </p>
        </div>
        {can('finance.propose') && (
          <div className="flex gap-2 text-sm">
            <button onClick={() => setForm(form === 'waiver' ? null : 'waiver')} className="flex items-center gap-1.5 rounded-full border hairline px-3 py-1.5 text-lilac">
              <ShieldCheck size={14} /> Waiver
            </button>
            <button disabled={!t.credit_paise} onClick={() => setForm(form === 'refund' ? null : 'refund')} className="flex items-center gap-1.5 rounded-full border hairline px-3 py-1.5 text-teal disabled:opacity-40">
              <Undo2 size={14} /> Refund credit
            </button>
          </div>
        )}
      </div>
      <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          ['Paid', t.paid_paise, '#7EE081'],
          ['Due', t.due_paise, '#F2EBDD'],
          ['Overdue', t.overdue_paise, '#FF5D5D'],
          ['Credit', t.credit_paise, '#3DDBD9'],
        ].map(([k, v, hue]) => (
          <div key={k as string} className="rounded-2xl bg-ink p-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-mute">{k}</p>
            <p className="font-display text-2xl tabular-nums" style={{ color: hue as string }}>
              {rupees(v as number)}
            </p>
          </div>
        ))}
      </div>
      <AnimatePresence>{form && <Propose kind={form} ledger={l} onDone={() => { setForm(null); load() }} />}</AnimatePresence>
      {l.plan && (
        <p className="mt-4 font-mono text-xs text-mute">
          Plan {rupees(l.plan.total_paise)}
          {l.plan.scholarship_paise ? ` − ${l.plan.scholarship_code} ${rupees(l.plan.scholarship_paise)}` : ''}
          {l.plan.waived_paise ? ` − waived ${rupees(l.plan.waived_paise)}` : ''} = {rupees(l.plan.payable_paise)}
        </p>
      )}
      <div className="mt-3 grid gap-2 md:grid-cols-3">
        {l.instalments.map((i) => (
          <div key={i.id} className="rounded-2xl border hairline p-3">
            <div className="flex justify-between text-sm">
              <span>Instalment {i.seq}</span>
              <span className="font-mono">{rupees(i.amount_paise)}</span>
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-paper/10">
              <motion.div className="h-full bg-leaf" initial={{ width: 0 }} animate={{ width: `${(i.paid_paise / i.amount_paise) * 100}%` }} transition={{ duration: 0.9 }} />
            </div>
            <p className="mt-1 font-mono text-[10px] text-mute">due {shortDate(i.due)} · {i.outstanding_paise ? `${rupees(i.outstanding_paise)} open` : 'paid'}</p>
          </div>
        ))}
      </div>
      <h3 className="mt-6 font-mono text-[11px] uppercase tracking-[0.25em] text-mute">Entries</h3>
      <ol className="mt-2 border-l hairline pl-4">
        {l.entries.map((e, i) => (
          <motion.li key={e.id} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0, transition: { delay: i * 0.05 } }} className="relative mb-3">
            <span className={`absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full ${e.amount_paise < 0 ? 'bg-coral' : 'bg-leaf'}`} />
            <div className="flex flex-wrap justify-between gap-2 text-sm">
              <span className={e.reversed ? 'text-mute line-through' : ''}>
                {e.amount_paise < 0 ? 'Reversed' : e.seq ? `Instalment ${e.seq}` : 'Credit'} · {e.how === 'rule' ? 'matched by rule' : e.how === 'person' ? `matched by ${e.approved_by}` : 'reversal'}
              </span>
              <span className={`font-mono ${e.amount_paise < 0 ? 'text-coral' : ''}`}>{rupees(e.amount_paise)}</span>
            </div>
            <p className="font-mono text-[10px] text-mute">
              {shortDate(e.value_date)} · {e.bank_reference}
              {e.receipt_no ? ` · ${e.receipt_no}` : ''}
              {e.note ? ` · “${e.note}”` : ''}
            </p>
          </motion.li>
        ))}
        {!l.entries.length && <li className="text-sm text-mute">No payments yet.</li>}
      </ol>
      {l.requests.length > 0 && (
        <>
          <h3 className="mt-4 font-mono text-[11px] uppercase tracking-[0.25em] text-mute">Requests</h3>
          <ul className="mt-2 space-y-1 text-sm">
            {l.requests.map((r) => (
              <li key={r.id} className="flex justify-between gap-2 rounded-xl bg-ink px-3 py-2">
                <span className="capitalize">{r.kind} {r.amount_paise ? rupees(r.amount_paise) : ''}</span>
                <span className="font-mono text-xs text-mute">{r.status}{r.decided_by ? ` · ${r.decided_by}` : ''}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </motion.section>
  )
}

function Propose({ kind, ledger, onDone }: { kind: 'refund' | 'waiver'; ledger: Ledger; onDone: () => void }) {
  const open = ledger.instalments.filter((i) => i.outstanding_paise > 0)
  const [inst, setInst] = useState(open[0]?.id ?? '')
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const send = async () => {
    setBusy(true)
    setError(null)
    try {
      const body = kind === 'refund' ? { application_no: ledger.application.application_no, amount: Number(amount), reason } : { instalment_id: inst, amount: Number(amount), reason }
      await api(kind === 'refund' ? '/refunds' : '/waivers', { method: 'POST', body, idempotencyKey: newIdempotencyKey() })
      onDone()
    } catch (e) {
      setError((e as ApiError).message)
      setBusy(false)
    }
  }
  return (
    <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
      <div className="mt-4 space-y-2 rounded-2xl border hairline bg-ink p-4 text-sm">
        <p>{kind === 'refund' ? `Refund from credit (${rupees(ledger.totals.credit_paise)} available)` : 'Waive part of an instalment'} — the finance head approves.</p>
        {kind === 'waiver' && (
          <select value={inst} onChange={(e) => setInst(e.target.value)} className="w-full rounded-xl border hairline bg-ink-2 px-3 py-2">
            {open.map((i) => (
              <option key={i.id} value={i.id}>
                Instalment {i.seq} · {rupees(i.outstanding_paise)} open
              </option>
            ))}
          </select>
        )}
        <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Amount in ₹" className="w-full rounded-xl border hairline bg-ink-2 px-3 py-2 font-mono outline-none" />
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason" className="w-full rounded-xl border hairline bg-ink-2 px-3 py-2 outline-none" />
        {error && <p className="text-coral">{error}</p>}
        <button disabled={busy || !amount || reason.trim().length < 5} onClick={send} className="rounded-full bg-lilac px-4 py-2 text-ink disabled:opacity-45">
          Send for approval
        </button>
      </div>
    </motion.div>
  )
}
