import { motion } from 'motion/react'
import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, Check, Scissors, X } from 'lucide-react'
import { api } from '../../lib/api'
import { Grid } from './Grid'
import type { Lens, RepairProposal, View } from './types'

export function Modal({ title, onClose, wide, children }: { title: string; onClose: () => void; wide?: boolean; children: React.ReactNode }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])
  return (
    <motion.div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-ink/75 p-4 backdrop-blur-sm" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
      <motion.div initial={{ y: 30, scale: 0.97 }} animate={{ y: 0, scale: 1 }} exit={{ y: 30, opacity: 0 }} transition={{ type: 'spring', stiffness: 260, damping: 28 }} onClick={(e) => e.stopPropagation()} className={`w-full ${wide ? 'max-w-6xl' : 'max-w-3xl'} rounded-3xl border hairline bg-ink-2 p-6`}>
        <div className="mb-5 flex items-center justify-between">
          <h2 className="font-display text-2xl">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="text-mute hover:text-paper">
            <X size={18} />
          </button>
        </div>
        {children}
      </motion.div>
    </motion.div>
  )
}

/** Repair: before and after, nothing saved until "Apply" (§6.2 F7). */
export function RepairModal({ view, conflictIds, onClose, onApplied }: { view: View; conflictIds: string[]; onClose: () => void; onApplied: (message: string) => void }) {
  const [p, setP] = useState<RepairProposal | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    api<RepairProposal>(`/timetables/${view.id}/repair-proposals`, { method: 'POST', body: { conflict_ids: conflictIds } })
      .then(setP)
      .catch((e) => setError((e as Error).message))
  }, [view.id, conflictIds])
  const apply = async () => {
    setBusy(true)
    try {
      const r = await api<{ message: string }>(`/timetables/${view.id}/repairs`, { method: 'POST', body: { conflict_ids: conflictIds }, version: view.version })
      onApplied(r.message)
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }
  return (
    <Modal title="Repair" onClose={onClose}>
      {error && <p className="mb-3 rounded-xl border border-coral/40 bg-coral/10 p-3 text-sm text-coral">{error}</p>}
      {!p && !error && <div className="h-40 animate-pulse rounded-2xl bg-ink" />}
      {p && (
        <>
          <div className="mb-4 grid grid-cols-3 gap-3 text-center">
            <Num label="Hard conflicts" from={p.hard_before} to={p.hard_after} good={p.hard_after === 0} />
            <Num label="Meetings changed" to={p.changed_meetings} sub={`of ${p.total_meetings}`} />
            <Num label="New groups" to={p.new_groups.length || p.changes.filter((c) => c.kind === 'split').length} sub={p.changes.filter((c) => c.kind === 'split').map((c) => `${c.group?.code} (${c.group?.students})`).join(', ')} />
          </div>
          <ul className="space-y-2">
            {p.changes.map((c, i) => (
              <motion.li key={c.meeting_id + c.kind} initial={{ opacity: 0, x: -12 }} animate={{ opacity: 1, x: 0, transition: { delay: 0.1 + i * 0.12 } }} className={`rounded-2xl border p-3 text-sm ${c.kind === 'removed' ? 'border-coral/30 bg-coral/5' : 'hairline bg-ink'}`}>
                <p className="flex items-center gap-2 font-medium">
                  {c.kind === 'split' && <Scissors size={13} className="text-lilac" />}
                  {c.label}
                  {c.group && !c.group.new && c.kind === 'split' ? <span className="font-mono text-xs text-mute">{c.group.students} students</span> : null}
                  {c.kind === 'removed' && <span className="font-mono text-[10px] uppercase tracking-widest text-coral">replaced</span>}
                </p>
                <p className="mt-1 flex flex-wrap items-center gap-2 font-mono text-xs text-mute">
                  {c.before && (
                    <span className={c.kind === 'removed' ? 'line-through' : ''}>
                      {c.before.when} · {c.before.room} · {c.before.teacher}
                    </span>
                  )}
                  {c.after && (
                    <>
                      <ArrowRight size={12} className="text-leaf" />
                      <span className="text-leaf">
                        {c.after.when} · {c.after.room} · {c.after.teacher}
                      </span>
                    </>
                  )}
                </p>
              </motion.li>
            ))}
          </ul>
          <div className="mt-5 flex items-center justify-between gap-3">
            <p className="text-sm text-mute">{p.message}</p>
            <button disabled={!p.ok || busy} onClick={apply} className="flex items-center gap-1.5 rounded-full bg-leaf px-5 py-2 text-sm font-medium text-ink disabled:opacity-40">
              <Check size={14} /> Apply repair
            </button>
          </div>
        </>
      )}
    </Modal>
  )
}

function Num({ label, from, to, sub, good }: { label: string; from?: number; to: number; sub?: string; good?: boolean }) {
  return (
    <div className="rounded-2xl bg-ink p-3">
      <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-mute">{label}</p>
      <p className="mt-1 font-display text-3xl">
        {from !== undefined && <span className="text-coral line-through decoration-2">{from}</span>}
        {from !== undefined && ' → '}
        <motion.span initial={{ scale: 1.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ delay: 0.3, type: 'spring' }} className={good ? 'text-leaf' : ''}>
          {to}
        </motion.span>
      </p>
      {sub && <p className="truncate font-mono text-[11px] text-mute">{sub}</p>}
    </div>
  )
}

type Compare = {
  a: { number: number }
  b: { number: number }
  moved: { from: { label: string; when: string; room: string }; to: { label: string; when: string; room: string } }[]
  added: { id: string; label: string; when: string; room: string }[]
  removed: { id: string; label: string; when: string; room: string }[]
  teacher_changes: { label: string; when: string; teacher: string }[]
  unchanged: number
}

/** Compare versions: a slider wipes from the older week to this one (§9.4). */
export function CompareModal({ view, lens, onClose }: { view: View; lens: Lens; onClose: () => void }) {
  const others = view.versions.filter((v) => v.id !== view.id)
  const [other, setOther] = useState(view.published && view.published.id !== view.id ? view.published.id : others[0]?.id)
  const [cmp, setCmp] = useState<Compare | null>(null)
  const [oldView, setOldView] = useState<View | null>(null)
  const [wipe, setWipe] = useState(50)
  useEffect(() => {
    if (!other) return
    api<Compare>(`/timetables/${view.id}/compare?with=${other}`).then(setCmp)
    api<View>(`/timetables/${other}`).then(setOldView)
  }, [view.id, other])
  const lensOld = useMemo(() => lens, [lens])
  return (
    <Modal title="Compare versions" onClose={onClose} wide>
      <div className="mb-4 flex flex-wrap items-center gap-3 text-sm">
        <select value={other} onChange={(e) => setOther(e.target.value)} className="rounded-full border hairline bg-ink px-3 py-1.5">
          {others.map((v) => (
            <option key={v.id} value={v.id}>
              Version {v.number} · {v.status}
            </option>
          ))}
        </select>
        <ArrowRight size={14} className="text-mute" />
        <span>Version {view.number}</span>
        {cmp && (
          <span className="ml-auto font-mono text-xs text-mute">
            {cmp.moved.length} moved · {cmp.added.length} added · {cmp.removed.length} removed · {cmp.teacher_changes.length} new teacher · {cmp.unchanged} unchanged
          </span>
        )}
      </div>
      {oldView && (
        <div className="relative">
          <div style={{ clipPath: `inset(0 ${100 - wipe}% 0 0)` }} className="absolute inset-0 z-10">
            <Grid view={oldView} lens={lensOld} onlyConflicts={false} selected={null} editable={false} onSelect={() => {}} />
          </div>
          <Grid view={view} lens={lens} onlyConflicts={false} selected={null} editable={false} onSelect={() => {}} />
          <div className="pointer-events-none absolute inset-y-0 z-20 w-0.5 bg-marigold shadow-[0_0_20px_#FFB020]" style={{ left: `${wipe}%` }} />
        </div>
      )}
      <div className="mt-3 flex items-center gap-3 font-mono text-xs text-mute">
        <span>v{oldView?.number}</span>
        <input type="range" min={0} max={100} value={wipe} onChange={(e) => setWipe(Number(e.target.value))} className="flex-1 accent-[#FFB020]" aria-label="Compare" />
        <span>v{view.number}</span>
      </div>
      {cmp && (
        <ul className="mt-4 grid gap-2 text-sm md:grid-cols-2">
          {cmp.moved.map((m, i) => (
            <li key={i} className="rounded-xl bg-ink p-3">
              {m.to.label}: <span className="text-mute line-through">{m.from.when}</span> → <span className="text-leaf">{m.to.when}, {m.to.room}</span>
            </li>
          ))}
          {cmp.added.map((m) => (
            <li key={m.id} className="rounded-xl bg-ink p-3">
              <span className="text-leaf">+</span> {m.label}: {m.when}, {m.room}
            </li>
          ))}
          {cmp.removed.map((m) => (
            <li key={m.id} className="rounded-xl bg-ink p-3 text-mute">
              <span className="text-coral">−</span> {m.label}: {m.when}, {m.room}
            </li>
          ))}
          {cmp.teacher_changes.map((m, i) => (
            <li key={`t${i}`} className="rounded-xl bg-ink p-3">
              {m.label}, {m.when}: now <span className="text-marigold">{m.teacher}</span>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}
