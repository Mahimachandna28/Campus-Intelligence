import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useState } from 'react'
import { Check, RotateCcw, ShieldCheck, Undo2, X } from 'lucide-react'
import { api, ApiError } from '../../lib/api'
import { useSession } from '../../lib/session'
import { shortDate } from '../admissions/types'
import { rupees, type FinanceRequest } from './types'

const KIND = {
  refund: { label: 'Refund', hue: '#3DDBD9', icon: Undo2 },
  waiver: { label: 'Waiver', hue: '#B79CFF', icon: ShieldCheck },
  reversal: { label: 'Reversal', hue: '#FF5D5D', icon: RotateCcw },
} as const

/**
 * Finance approvals, CI-S13 (PRD §6.4 C, G). The accounts officer proposes,
 * the finance head decides; nobody approves what they asked for.
 */
export function Approvals() {
  const { session, can } = useSession()
  const [status, setStatus] = useState<'pending' | 'approved' | 'rejected'>('pending')
  const [items, setItems] = useState<FinanceRequest[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(() => {
    api<{ items: FinanceRequest[] }>(`/finance-requests?status=${status}&page_size=100`)
      .then((r) => setItems(r.items))
      .catch((e) => setError((e as Error).message))
  }, [status])
  useEffect(() => {
    setItems(null)
    load()
  }, [load])

  return (
    <div className="max-w-4xl">
      <div className="mb-5 flex gap-1 rounded-full border hairline p-1 text-sm w-fit">
        {(['pending', 'approved', 'rejected'] as const).map((s) => (
          <button key={s} onClick={() => setStatus(s)} className={`relative rounded-full px-4 py-1.5 capitalize ${status === s ? 'text-ink' : 'text-mute'}`}>
            {status === s && <motion.span layoutId="req-tab" className="absolute inset-0 rounded-full bg-lilac" />}
            <span className="relative">{s}</span>
          </button>
        ))}
      </div>
      {error && <p className="mb-3 text-sm text-coral">{error}</p>}
      {items && !items.length && <p className="rounded-3xl border hairline bg-ink-2 p-10 text-center text-mute">Nothing {status}.</p>}
      <div className="space-y-3">
        <AnimatePresence initial={false}>
          {items?.map((r, i) => (
            <Row key={r.id} r={r} index={i} mine={r.requested_by_id === session?.me.user.id} canDecide={can('finance.approve') && status === 'pending'} onDone={load} />
          ))}
        </AnimatePresence>
      </div>
    </div>
  )
}

function Row({ r, index, mine, canDecide, onDone }: { r: FinanceRequest; index: number; mine: boolean; canDecide: boolean; onDone: () => void }) {
  const k = KIND[r.kind]
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [gone, setGone] = useState<'approve' | 'reject' | null>(null)
  const decide = async (decision: 'approve' | 'reject') => {
    setBusy(decision)
    setError(null)
    try {
      await api(`/finance-requests/${r.id}/decision`, { method: 'POST', body: { decision, ...(note.trim() ? { note: note.trim() } : {}) }, version: r.version })
      setGone(decision)
      setTimeout(onDone, 700)
    } catch (e) {
      setError((e as ApiError).message)
      setBusy(null)
    }
  }
  const what =
    r.kind === 'reversal'
      ? `${r.reversal_kind === 'returned' ? 'Payment returned by the bank' : 'Wrong match'}: ${rupees(r.payment_paise ?? 0)} on ${r.value_date ? shortDate(r.value_date) : ''} (${r.bank_reference})`
      : r.kind === 'waiver'
        ? `Waive ${rupees(r.amount_paise ?? 0)} of instalment ${r.instalment_seq} (${rupees(r.instalment_paise ?? 0)})`
        : `Refund ${rupees(r.amount_paise ?? 0)} from credit, ${r.route === 'bank_transfer' ? 'by bank transfer' : 'to the account it came from'}`
  return (
    <motion.article
      layout
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0, transition: { delay: index * 0.05 } }}
      exit={{ opacity: 0, x: gone === 'reject' ? -80 : 80, transition: { duration: 0.35 } }}
      className="relative overflow-hidden rounded-3xl border hairline bg-ink-2 p-5"
    >
      <span className="absolute inset-y-0 left-0 w-1" style={{ background: k.hue }} />
      <AnimatePresence>
        {gone && (
          <motion.div initial={{ scale: 2.2, opacity: 0, rotate: -14 }} animate={{ scale: 1, opacity: 1, rotate: -8 }} className={`absolute right-8 top-6 rounded-lg border-4 px-3 py-1 font-display text-2xl uppercase ${gone === 'approve' ? 'border-leaf text-leaf' : 'border-coral text-coral'}`}>
            {gone === 'approve' ? 'Approved' : 'Rejected'}
          </motion.div>
        )}
      </AnimatePresence>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.2em]" style={{ color: k.hue }}>
            <k.icon size={13} /> {k.label}
          </p>
          <p className="mt-1 font-display text-xl">{r.full_name ?? 'Payment'} {r.application_no && <span className="font-mono text-xs text-mute">{r.application_no}</span>}</p>
          <p className="mt-1 text-sm">{what}</p>
          <p className="mt-1 text-sm text-mute">“{r.reason}”</p>
          <p className="mt-2 font-mono text-[11px] text-mute">
            asked by {r.requested_by} · {shortDate(r.created_at)}
            {r.decided_by && ` · ${r.status} by ${r.decided_by}`}
            {r.decision_note && ` · “${r.decision_note}”`}
          </p>
        </div>
      </div>
      {canDecide && !gone && (
        <div className="mt-4 border-t hairline pt-4">
          {mine ? (
            <p className="text-sm text-marigold">You asked for this. Another finance head must decide it.</p>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" className="min-w-0 flex-1 rounded-full border hairline bg-ink px-4 py-2 text-sm outline-none" />
              <motion.button whileTap={{ scale: 0.95 }} disabled={!!busy} onClick={() => decide('reject')} className="flex items-center gap-1.5 rounded-full border border-coral/50 px-4 py-2 text-sm text-coral disabled:opacity-45">
                <X size={14} /> Reject
              </motion.button>
              <motion.button whileTap={{ scale: 0.95 }} disabled={!!busy} onClick={() => decide('approve')} className="flex items-center gap-1.5 rounded-full bg-leaf px-4 py-2 text-sm font-medium text-ink disabled:opacity-45">
                <Check size={14} /> Approve
              </motion.button>
            </div>
          )}
          {error && <p className="mt-2 text-sm text-coral">{error}</p>}
        </div>
      )}
    </motion.article>
  )
}
