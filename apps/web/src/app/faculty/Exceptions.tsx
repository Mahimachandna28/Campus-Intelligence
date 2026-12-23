import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useState } from 'react'
import { Check, MessageSquareWarning, X } from 'lucide-react'
import { api, newIdempotencyKey } from '../../lib/api'
import { useSession } from '../../lib/session'
import type { LoadException, Teacher } from './types'

/** Ask the registrar for hours above the limit, for a reason, until a date (PRD §6.7 F4). */
export function ExceptionForm({ teacher, need, onClose, onDone }: { teacher: Teacher; need: number; onClose: () => void; onDone: () => void }) {
  const [hours, setHours] = useState(String(Math.min(10, Math.max(1, need))))
  const [reason, setReason] = useState('')
  const [ends, setEnds] = useState(() => new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const send = async () => {
    setBusy(true)
    setError(null)
    try {
      await api('/load-exceptions', { method: 'POST', body: { teacher_id: teacher.id, extra_hours: Number(hours), reason, ends_on: ends }, idempotencyKey: newIdempotencyKey() })
      onDone()
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }
  return (
    <motion.div className="fixed inset-0 z-50 grid place-items-center bg-ink/75 p-4 backdrop-blur-sm" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
      <motion.div initial={{ scale: 0.95, y: 10 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.95, opacity: 0 }} onClick={(e) => e.stopPropagation()} className="w-full max-w-md space-y-3 rounded-3xl border border-marigold/40 bg-ink-2 p-6 text-sm">
        <h2 className="font-display text-2xl">Request exception</h2>
        <p className="text-mute">
          {teacher.full_name} has {teacher.total_h} of {teacher.limit_h} hours. The registrar decides; it ends on its own on the date you give.
        </p>
        <label className="block">
          <span className="text-mute">Extra hours a week</span>
          <input inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value)} className="mt-1 w-full rounded-xl border hairline bg-ink px-3 py-2 font-mono outline-none" />
        </label>
        <label className="block">
          <span className="text-mute">Until</span>
          <input type="date" value={ends} onChange={(e) => setEnds(e.target.value)} className="mt-1 w-full rounded-xl border hairline bg-ink px-3 py-2 font-mono outline-none" />
        </label>
        <label className="block">
          <span className="text-mute">Reason for exception</span>
          <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} placeholder="e.g. Guest faculty joins in February" className="mt-1 w-full resize-none rounded-xl border hairline bg-ink px-3 py-2 outline-none" />
        </label>
        {error && <p className="text-coral">{error}</p>}
        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="px-3 py-2 text-mute">
            Cancel
          </button>
          <button disabled={busy || reason.trim().length < 5 || !Number(hours)} onClick={send} className="rounded-full bg-marigold px-4 py-2 font-medium text-ink disabled:opacity-45">
            Send to the registrar
          </button>
        </div>
      </motion.div>
    </motion.div>
  )
}

/** Exceptions: the head sees their requests; the registrar decides. */
export function ExceptionList() {
  const { can, session } = useSession()
  const [items, setItems] = useState<LoadException[] | null>(null)
  const load = useCallback(() => api<{ items: LoadException[] }>('/load-exceptions').then((r) => setItems(r.items)), [])
  useEffect(() => {
    load()
  }, [load])
  const decide = async (e: LoadException, decision: 'approve' | 'reject') => {
    await api(`/load-exceptions/${e.id}/decision`, { method: 'POST', body: { decision }, version: e.version }).catch((err) => alert((err as Error).message))
    load()
  }
  if (!items) return <div className="h-40 animate-pulse rounded-3xl bg-ink-2" />
  if (!items.length) return <p className="rounded-3xl border hairline bg-ink-2 p-10 text-center text-mute">No exceptions asked for.</p>
  return (
    <ul className="max-w-3xl space-y-3">
      <AnimatePresence initial={false}>
        {items.map((e, i) => (
          <motion.li key={e.id} layout initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0, transition: { delay: i * 0.05 } }} className="rounded-3xl border hairline bg-ink-2 p-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="font-display text-xl">
                  {e.teacher_name} <span className="font-mono text-sm text-marigold">+{e.extra_hours} h</span>
                </p>
                <p className="text-sm text-mute">
                  “{e.reason}” · until {e.ends_on} · normal limit {e.weekly_limit_h} h
                </p>
                <p className="mt-1 font-mono text-[11px] text-mute">
                  asked by {e.requested_by}
                  {e.decided_by ? ` · ${e.status} by ${e.decided_by}` : ''}
                </p>
              </div>
              <span className={`rounded-full px-3 py-1 font-mono text-xs ${e.status === 'approved' ? 'bg-leaf/15 text-leaf' : e.status === 'rejected' ? 'bg-coral/15 text-coral' : 'bg-marigold/15 text-marigold'}`}>{e.status}</span>
            </div>
            {e.status === 'pending' && can('workload.exception.approve') && e.requested_by_id !== session?.me.user.id && (
              <div className="mt-3 flex justify-end gap-2 text-sm">
                <button onClick={() => decide(e, 'reject')} className="flex items-center gap-1 rounded-full border border-coral/50 px-4 py-1.5 text-coral">
                  <X size={14} /> Reject
                </button>
                <button onClick={() => decide(e, 'approve')} className="flex items-center gap-1 rounded-full bg-leaf px-4 py-1.5 font-medium text-ink">
                  <Check size={14} /> Approve
                </button>
              </div>
            )}
          </motion.li>
        ))}
      </AnimatePresence>
    </ul>
  )
}

type Report = { id: string; message: string; status: 'open' | 'resolved'; answer: string | null; version: number; created_at: string; teacher_name: string }

/** Errors teachers reported about their own data (§6.7 F5). */
export function Reports() {
  const { can } = useSession()
  const [items, setItems] = useState<Report[] | null>(null)
  const [answer, setAnswer] = useState<Record<string, string>>({})
  const load = useCallback(() => api<{ items: Report[] }>('/workload/reports').then((r) => setItems(r.items)), [])
  useEffect(() => {
    load()
  }, [load])
  const resolve = async (r: Report) => {
    await api(`/workload/reports/${r.id}/resolve`, { method: 'POST', body: { answer: answer[r.id] }, version: r.version })
    load()
  }
  if (!items) return <div className="h-40 animate-pulse rounded-3xl bg-ink-2" />
  if (!items.length) return <p className="rounded-3xl border hairline bg-ink-2 p-10 text-center text-mute">No teacher has reported an error.</p>
  return (
    <ul className="max-w-3xl space-y-3">
      {items.map((r) => (
        <li key={r.id} className="rounded-3xl border hairline bg-ink-2 p-5">
          <p className="flex items-center gap-2 text-sm">
            <MessageSquareWarning size={15} className={r.status === 'open' ? 'text-marigold' : 'text-mute'} /> <b className="font-medium">{r.teacher_name}</b>
            <span className="font-mono text-[11px] text-mute">{new Date(r.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span>
          </p>
          <p className="mt-2">“{r.message}”</p>
          {r.answer && <p className="mt-2 text-sm text-leaf">↳ {r.answer}</p>}
          {r.status === 'open' && can('workload.assign') && (
            <div className="mt-3 flex gap-2">
              <input value={answer[r.id] ?? ''} onChange={(e) => setAnswer({ ...answer, [r.id]: e.target.value })} placeholder="Answer" className="min-w-0 flex-1 rounded-full border hairline bg-ink px-4 py-2 text-sm outline-none" />
              <button disabled={(answer[r.id] ?? '').trim().length < 2} onClick={() => resolve(r)} className="rounded-full bg-teal px-4 py-2 text-sm font-medium text-ink disabled:opacity-45">
                Resolve
              </button>
            </div>
          )}
        </li>
      ))}
    </ul>
  )
}
