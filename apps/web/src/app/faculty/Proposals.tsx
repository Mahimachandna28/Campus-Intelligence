import { motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { AlertTriangle, Check, X } from 'lucide-react'
import { api, newIdempotencyKey } from '../../lib/api'
import type { Proposal, Teacher } from './types'

/**
 * Two proposals side by side (PRD §6.7 G, N): the rule, and one group each.
 * The head picks one; it is assigned in one go, or not at all.
 */
export function Proposals({ intakeId, teachers, onClose, onDone }: { intakeId?: string; teachers: Teacher[]; onClose: () => void; onDone: (message: string) => void }) {
  const [ps, setPs] = useState<Proposal[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  useEffect(() => {
    api<{ proposals: Proposal[] }>('/workload/proposals', { method: 'POST', body: intakeId ? { intake_id: intakeId } : {} })
      .then((r) => setPs(r.proposals))
      .catch((e) => setError((e as Error).message))
  }, [intakeId])

  const use = async (p: Proposal) => {
    setBusy(p.mode)
    setError(null)
    try {
      const r = await api<{ message: string }>('/teaching-assignments/batch', { method: 'POST', body: { assignments: p.assignments.map((a) => ({ group_id: a.group_id, teacher_id: a.teacher_id })) }, idempotencyKey: newIdempotencyKey() })
      onDone(r.message)
    } catch (e) {
      setError((e as Error).message)
      setBusy(null)
    }
  }

  return (
    <motion.div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-ink/75 p-4 backdrop-blur-sm" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
      <motion.div initial={{ y: 30, scale: 0.97 }} animate={{ y: 0, scale: 1 }} exit={{ y: 30, opacity: 0 }} transition={{ type: 'spring', stiffness: 260, damping: 28 }} onClick={(e) => e.stopPropagation()} className="w-full max-w-4xl rounded-3xl border hairline bg-ink-2 p-6">
        <div className="mb-5 flex items-center justify-between">
          <h2 className="font-display text-2xl">Proposals</h2>
          <button onClick={onClose} aria-label="Close" className="text-mute hover:text-paper">
            <X size={18} />
          </button>
        </div>
        {error && <p className="mb-3 rounded-xl border border-coral/40 bg-coral/10 p-3 text-sm text-coral">{error}</p>}
        <div className="grid gap-4 md:grid-cols-2">
          {(ps ?? [null, null]).map((p, i) =>
            p ? (
              <motion.div key={p.mode} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0, transition: { delay: i * 0.12 } }} className="flex flex-col rounded-2xl border hairline bg-ink p-4">
                <p className="font-mono text-[10px] uppercase tracking-[0.25em]" style={{ color: p.mode === 'rule' ? '#3DDBD9' : '#B79CFF' }}>
                  {p.mode === 'rule' ? 'Rule' : 'Shared'}
                </p>
                <p className="mt-1 text-sm">{p.label}</p>
                <ul className="mt-4 flex-1 space-y-2">
                  {p.assignments.map((a, k) => {
                    const t = teachers.find((x) => x.id === a.teacher_id)
                    return (
                      <motion.li key={a.group_id} initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0, transition: { delay: 0.2 + i * 0.12 + k * 0.1 } }} className="rounded-xl bg-ink-2 p-3">
                        <div className="flex items-baseline justify-between gap-2 text-sm">
                          <span>
                            <span className="font-mono text-marigold">{a.group_code}</span> → {a.teacher_name}
                          </span>
                          <span className="font-mono text-xs">
                            {t ? `${t.total_h} → ` : ''}
                            <span className={t && a.load_after >= t.limit_h ? 'text-marigold' : 'text-leaf'}>{a.load_after} h</span>
                          </span>
                        </div>
                        <p className="mt-0.5 text-xs text-mute">{a.why}</p>
                      </motion.li>
                    )
                  })}
                  {p.unassigned.map((u) => (
                    <li key={u.group_id} className="rounded-xl border border-coral/40 p-3 text-xs">
                      <p className="flex items-center gap-1.5 text-coral">
                        <AlertTriangle size={13} /> {u.group_code}: {u.message}
                      </p>
                      <p className="mt-1 text-mute">{u.options.join(' · ')}</p>
                    </li>
                  ))}
                </ul>
                <p className="mt-4 font-mono text-xs text-mute">
                  Highest {p.highest} h · lowest {p.lowest} h · spread {p.highest !== null && p.lowest !== null ? p.highest - p.lowest : '–'} h
                </p>
                <motion.button whileTap={{ scale: 0.97 }} disabled={!!busy || !p.assignments.length} onClick={() => use(p)} className="mt-3 flex items-center justify-center gap-2 rounded-full bg-leaf py-2 text-sm font-medium text-ink disabled:opacity-45">
                  <Check size={14} /> {busy === p.mode ? 'Assigning…' : 'Use this proposal'}
                </motion.button>
              </motion.div>
            ) : (
              <div key={i} className="h-64 animate-pulse rounded-2xl bg-ink" />
            ),
          )}
        </div>
      </motion.div>
    </motion.div>
  )
}
