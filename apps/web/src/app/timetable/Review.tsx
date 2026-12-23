import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { LoadError } from '../../components/LoadError'
import { CalendarCheck2, Check, Undo2 } from 'lucide-react'
import { api } from '../../lib/api'
import { DAY, hueOf, type View } from './types'
import { Grid } from './Grid'

type Item = { id: string; number: number; label: string | null; programme: string; intake: string; submitted_by: string; changed: number; meetings: number; hard_conflicts: number }

/** The registrar approves a submitted version and sees what changed since the published one (§6.2 F8). */
export function Approvals() {
  const [items, setItems] = useState<Item[] | null>(null)
  const [open, setOpen] = useState<View | null>(null)
  const [note, setNote] = useState('')
  const [done, setDone] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const load = () =>
    api<{ items: Item[] }>('/timetable-approvals')
      .then((r) => {
        setItems(r.items)
        setFailed(null)
      })
      .catch((e) => setFailed((e as Error).message))
  useEffect(() => {
    load()
  }, [])
  const decide = async (decision: 'approve' | 'reject') => {
    if (!open) return
    try {
      const r = await api<{ message: string }>(`/timetables/${open.id}/decision`, { method: 'POST', body: { decision, ...(note ? { note } : {}) }, version: open.version })
      setDone(r.message)
      setOpen(null)
      load()
    } catch (e) {
      setError((e as Error).message)
    }
  }
  if (failed && !items) return <LoadError message={failed} onRetry={load} />
  if (!items) return <div className="h-60 animate-pulse rounded-3xl bg-ink-2" />
  return (
    <div className="space-y-4">
      <AnimatePresence>
        {done && (
          <motion.p initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} className="flex items-center gap-2 rounded-2xl border border-leaf/40 bg-leaf/10 px-4 py-2.5 text-sm text-leaf">
            <CalendarCheck2 size={15} /> {done}
          </motion.p>
        )}
      </AnimatePresence>
      {!items.length && !open && <p className="rounded-3xl border hairline bg-ink-2 p-10 text-center text-mute">No timetable is waiting for approval.</p>}
      <ul className="grid gap-3 md:grid-cols-2">
        {items.map((it) => (
          <motion.li key={it.id} layout className="rounded-3xl border hairline bg-ink-2 p-5">
            <p className="font-mono text-[10px] uppercase tracking-[0.25em] text-marigold">Waiting for you</p>
            <p className="mt-1 font-display text-2xl">
              {it.programme} {it.intake} · version {it.number}
            </p>
            <p className="text-sm text-mute">
              {it.label ? `${it.label} · ` : ''}submitted by {it.submitted_by} · {it.hard_conflicts} hard conflicts · {it.changed} of {it.meetings} meetings changed
            </p>
            <button onClick={async () => setOpen(await api<View>(`/timetables/${it.id}/review`))} className="mt-4 rounded-full bg-lilac px-4 py-1.5 text-sm font-medium text-ink">
              Review changes
            </button>
          </motion.li>
        ))}
      </ul>
      {open && (
        <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="space-y-3">
          <p className="text-sm text-mute">Changed meetings have a marigold dot; the rest is as published.</p>
          {open.sections.map((s) =>
            open.meetings.some((m) => m.changed && open.groups.find((g) => g.id === m.group_id)?.section_id === s.id) ? (
              <div key={s.id}>
                <p className="mb-2 font-mono text-xs uppercase tracking-[0.25em] text-mute">{s.code}</p>
                <Grid view={open} lens={{ kind: 'section', id: s.id }} onlyConflicts={false} selected={null} highlight={new Set(open.meetings.filter((m) => m.changed).map((m) => m.id))} editable={false} onSelect={() => {}} />
              </div>
            ) : null,
          )}
          {error && <p className="text-sm text-coral">{error}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" className="min-w-60 flex-1 rounded-full border hairline bg-ink-2 px-4 py-2 text-sm" />
            <button onClick={() => decide('reject')} className="flex items-center gap-1.5 rounded-full border border-coral/50 px-4 py-2 text-sm text-coral">
              <Undo2 size={14} /> Send back
            </button>
            <button onClick={() => decide('approve')} className="flex items-center gap-1.5 rounded-full bg-leaf px-5 py-2 text-sm font-medium text-ink">
              <Check size={14} /> Approve and publish
            </button>
          </div>
        </motion.div>
      )}
    </div>
  )
}

type Mine = { published: { number: number; intake: string }[]; meetings: { id: string; day: number; first: number; length: number; starts: string; ends: string; course: string; course_code: string; section: string; group: string; room: string; teacher: string; version: number }[] }

/** A teacher's or student's week: always the published version (AC4). */
export function MyWeek() {
  const [me, setMe] = useState<Mine | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const load = () => {
    setFailed(null)
    api<Mine>('/me/timetable').then(setMe).catch((e) => setFailed((e as Error).message))
  }
  useEffect(load, [])
  if (failed) return <LoadError message={failed} onRetry={load} />
  if (!me) return <div className="h-60 animate-pulse rounded-3xl bg-ink-2" />
  if (!me.meetings.length) return <p className="rounded-3xl border hairline bg-ink-2 p-10 text-center text-mute">No published timetable has classes for you yet.</p>
  const days = [...new Set(me.meetings.map((m) => m.day))].sort()
  return (
    <div>
      <p className="mb-3 text-sm text-mute">
        Published version {me.published.map((p) => p.number).join(', ')} · {me.meetings.reduce((s, m) => s + m.length, 0)} hours a week
      </p>
      <div className="grid gap-3 md:grid-cols-5">
        {days.map((d, di) => (
          <motion.div key={d} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0, transition: { delay: di * 0.06 } }} className="rounded-3xl border hairline bg-ink-2 p-3">
            <p className="mb-2 font-mono text-[11px] uppercase tracking-[0.25em] text-mute">{DAY[d]}</p>
            <ul className="space-y-2">
              {me.meetings
                .filter((m) => m.day === d)
                .map((m) => (
                  <li key={m.id} className="rounded-xl p-2.5 text-sm" style={{ background: `${hueOf(m.course_code)}1f`, borderLeft: `3px solid ${hueOf(m.course_code)}` }}>
                    <p className="font-mono text-[11px] text-mute">
                      {m.starts}–{m.ends}
                    </p>
                    <p className="leading-tight">{m.course}</p>
                    <p className="text-xs text-mute">
                      {m.section} {m.group.length > 1 ? m.group : ''} · {m.room}
                    </p>
                  </li>
                ))}
            </ul>
          </motion.div>
        ))}
      </div>
    </div>
  )
}
