import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, Columns2, FilePlus2, Lock, Send, Sparkles, Square, Unlock, Wand2 } from 'lucide-react'
import { api, ApiError, newIdempotencyKey } from '../../lib/api'
import { Grid } from './Grid'
import { CompareModal, Modal, RepairModal } from './Modals'
import { LoadError } from '../../components/LoadError'
import type { Lens, Meeting, View } from './types'

type Gen = { running: boolean; placed: number; total: number; message: string; result?: { message: string } | null; error?: string | null }

/** CI-S4 Timetable studio: build, check and repair (PRD §9.4). */
export function Studio() {
  const [list, setList] = useState<{ open_id: string | null; versions: { id: string; number: number; status: string }[] } | null>(null)
  const [id, setId] = useState<string | null>(null)
  const [view, setView] = useState<View | null>(null)
  const [lens, setLens] = useState<Lens | null>(null)
  const [only, setOnly] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [targets, setTargets] = useState<{ day: number; first: number }[]>([])
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null)
  const [shake, setShake] = useState<string | null>(null)
  const [gen, setGen] = useState<Gen | null>(null)
  const [infeasible, setInfeasible] = useState<{ message: string; causes: { message: string; options: string[] }[] } | null>(null)
  const [modal, setModal] = useState<'repair' | 'compare' | null>(null)

  const say = (text: string, bad = false) => {
    setToast({ text, bad })
    window.setTimeout(() => setToast((t) => (t?.text === text ? null : t)), 6000)
  }
  const load = useCallback(async (vid?: string) => {
    const l = await api<{ open_id: string | null; versions: { id: string; number: number; status: string }[] }>('/timetables')
    setList(l)
    const want = vid ?? l.open_id
    setId(want)
    if (want) {
      const v = await api<View>(`/timetables/${want}`)
      setView(v)
      setSelected((cur) => (cur && v.meetings.some((x) => x.id === cur) ? cur : null))
      setLens((cur) => cur ?? { kind: 'section', id: v.sections.find((s) => s.code.endsWith('B'))?.id ?? v.sections[0]?.id })
    } else setView(null)
  }, [])
  const [failed, setFailed] = useState<string | null>(null)
  const start = useCallback(() => {
    setFailed(null)
    load().catch((e) => setFailed((e as Error).message))
  }, [load])
  useEffect(() => {
    start()
  }, [start])

  // Possible cells for the chosen meeting (§6.2 J).
  useEffect(() => {
    if (!selected || !view || view.status !== 'draft') return setTargets([])
    api<{ cells: { day: number; first: number }[] }>(`/timetables/${view.id}/meetings/${selected}/cells`).then((r) => setTargets(r.cells)).catch(() => setTargets([]))
  }, [selected, view])

  const draft = view?.status === 'draft'
  const m = view?.meetings.find((x) => x.id === selected)
  const mg = m && view?.groups.find((g) => g.id === m.group_id)
  const highlight = useMemo(() => (picked.size && view ? new Set(view.conflicts.filter((c) => picked.has(c.id)).flatMap((c) => c.meeting_ids)) : undefined), [picked, view])

  const move = async (mt: Meeting, day: number, first: number) => {
    if (!view) return
    try {
      const r = await api<{ message: string }>(`/timetables/${view.id}/meetings/${mt.id}`, { method: 'PATCH', body: { day, first }, version: view.version })
      say(r.message)
      setSelected(null)
      await load(view.id)
    } catch (e) {
      setShake(mt.id)
      window.setTimeout(() => setShake(null), 600)
      say((e as Error).message, true)
      if (e instanceof ApiError && e.status === 409) await load(view.id)
    }
  }
  const lock = async () => {
    if (!view || !m) return
    const r = await api<{ message: string }>(`/timetables/${view.id}/meetings/${m.id}`, { method: 'PATCH', body: { locked: !m.locked }, version: view.version })
    say(r.message)
    await load(view.id)
  }
  const generate = async () => {
    if (!view) return
    setInfeasible(null)
    try {
      const r = await api<{ total: number; message: string }>(`/timetables/${view.id}/generate`, { method: 'POST', body: {}, version: view.version })
      setGen({ running: true, placed: 0, total: r.total, message: r.message })
      const poll = async (): Promise<void> => {
        const g = await api<Gen>(`/timetables/${view.id}/generation`)
        setGen(g)
        if (g.running) {
          await new Promise((res) => setTimeout(res, 120))
          return poll()
        }
        if (g.error) say(g.error, true)
        else if (g.result) say(g.result.message)
        await load(view.id)
        window.setTimeout(() => setGen(null), 900)
      }
      await poll()
    } catch (e) {
      if (e instanceof ApiError && e.code === 'INFEASIBLE') setInfeasible({ message: e.message, causes: (e.extra.causes as { message: string; options: string[] }[]) ?? [] })
      else say((e as Error).message, true)
    }
  }
  const stop = () => view && api(`/timetables/${view.id}/generation/stop`, { method: 'POST', body: {} })
  const submit = async () => {
    if (!view) return
    try {
      const r = await api<{ message: string }>(`/timetables/${view.id}/submit`, { method: 'POST', body: {}, version: view.version })
      say(r.message)
      await load(view.id)
    } catch (e) {
      say((e as Error).message, true)
    }
  }
  const newDraft = async () => {
    try {
      const r = await api<{ id: string; message: string }>('/timetables', { method: 'POST', body: {}, idempotencyKey: newIdempotencyKey() })
      say(r.message)
      await load(r.id)
    } catch (e) {
      say((e as Error).message, true)
    }
  }

  if (failed && !list) return <LoadError message={failed} onRetry={start} />
  if (!list) return <div className="h-96 animate-pulse rounded-3xl bg-ink-2" />
  if (!view || !lens)
    return (
      <div className="grid place-items-center rounded-3xl border hairline bg-ink-2 p-16 text-center">
        <Sparkles className="text-lilac" />
        <p className="mt-3 font-display text-2xl">Add sections and courses, then generate</p>
        <button onClick={newDraft} className="mt-5 rounded-full bg-lilac px-5 py-2 text-sm font-medium text-ink">
          Start a draft
        </button>
      </div>
    )

  const lensOptions = lens.kind === 'section' ? view.sections.map((s) => ({ id: s.id, label: s.code })) : lens.kind === 'teacher' ? view.teachers.map((t) => ({ id: t.id, label: t.name })) : view.rooms.map((r) => ({ id: r.id, label: r.name }))
  const hard = view.conflicts.length
  return (
    <div className="space-y-4">
      {/* Version bar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-1 overflow-x-auto rounded-full border hairline p-1">
          {view.versions
            .slice()
            .reverse()
            .map((v) => (
              <button key={v.id} onClick={() => load(v.id)} className={`relative whitespace-nowrap rounded-full px-3 py-1 font-mono text-xs ${v.id === id ? 'text-ink' : 'text-mute hover:text-paper'}`}>
                {v.id === id && <motion.span layoutId="tt-ver" className="absolute inset-0 rounded-full bg-lilac" />}
                <span className="relative">
                  v{v.number} {v.status === 'published' ? '●' : v.status === 'draft' ? '✎' : v.status === 'submitted' ? '⧗' : ''}
                </span>
              </button>
            ))}
        </div>
        <span className="text-sm text-mute">
          {view.intake.programme} {view.intake.code} · version {view.number} · <span className={view.status === 'published' ? 'text-leaf' : view.status === 'draft' ? 'text-lilac' : 'text-marigold'}>{view.status}</span>
          {view.label ? ` · ${view.label}` : ''}
        </span>
        <div className="ml-auto flex flex-wrap gap-2">
          {draft ? (
            <>
              <Btn icon={Sparkles} onClick={generate} disabled={!!gen?.running}>
                Generate
              </Btn>
              <Btn icon={Wand2} onClick={() => setModal('repair')} disabled={!hard} hue="#7EE081">
                Repair {picked.size ? `selected (${picked.size})` : 'all'}
              </Btn>
              <Btn icon={m?.locked ? Unlock : Lock} onClick={lock} disabled={!m}>
                {m?.locked ? 'Unlock' : 'Lock'}
              </Btn>
            </>
          ) : (
            !view.versions.some((v) => v.status === 'draft') && (
              <Btn icon={FilePlus2} onClick={newDraft}>
                New draft
              </Btn>
            )
          )}
          <Btn icon={Columns2} onClick={() => setModal('compare')} disabled={view.versions.length < 2}>
            Compare versions
          </Btn>
          {draft && (
            <button onClick={submit} disabled={!!hard || !!view.unplaced.length} className="flex items-center gap-1.5 rounded-full bg-lilac px-4 py-2 text-sm font-medium text-ink disabled:opacity-40">
              <Send size={14} /> Submit
            </button>
          )}
        </div>
      </div>

      <AnimatePresence>
        {toast && (
          <motion.p key={toast.text} initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className={`flex items-center gap-2 rounded-2xl border px-4 py-2.5 text-sm ${toast.bad ? 'border-coral/40 bg-coral/10 text-coral' : 'border-leaf/40 bg-leaf/10 text-leaf'}`}>
            {toast.bad ? <AlertTriangle size={15} /> : <CheckCircle2 size={15} />} {toast.text}
          </motion.p>
        )}
        {infeasible && (
          <motion.div initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }} className="rounded-2xl border border-coral/50 bg-coral/10 p-4">
            <p className="font-display text-xl text-coral">{infeasible.message}</p>
            <p className="mt-1 text-sm text-mute">No algorithm can help until one of these changes.</p>
            <ul className="mt-2 space-y-1 text-sm">
              {infeasible.causes.map((c) => (
                <li key={c.message}>
                  {c.message} <span className="text-mute">— {c.options.join(' · ')}</span>
                </li>
              ))}
            </ul>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <div className="flex rounded-full border hairline p-1">
              {(['section', 'teacher', 'room'] as const).map((k) => (
                <button
                  key={k}
                  onClick={() => setLens({ kind: k, id: k === 'section' ? view.sections[0]?.id : k === 'teacher' ? view.teachers[0]?.id : view.rooms[0]?.id })}
                  className={`relative rounded-full px-3 py-1 capitalize ${lens.kind === k ? 'text-ink' : 'text-mute'}`}
                >
                  {lens.kind === k && <motion.span layoutId="tt-lens" className="absolute inset-0 rounded-full bg-paper" />}
                  <span className="relative">{k}</span>
                </button>
              ))}
            </div>
            <select value={lens.id} onChange={(e) => setLens({ ...lens, id: e.target.value })} className="rounded-full border hairline bg-ink-2 px-3 py-1.5">
              {lensOptions.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
            <label className="flex items-center gap-2 rounded-full border hairline px-3 py-1.5">
              <input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} /> Only conflicts
            </label>
            <span className="ml-auto font-mono text-xs text-mute">
              penalty {view.penalty.total} · {view.changed_meetings} changed · {view.meetings.length} meetings
            </span>
          </div>
          <div className="relative">
            <Grid view={view} lens={lens} onlyConflicts={only} selected={selected} highlight={highlight} targets={targets} shake={shake} editable={draft} onSelect={setSelected} onDrop={move} />
            <AnimatePresence>{gen && <Progress gen={gen} onStop={stop} />}</AnimatePresence>
          </div>
        </div>

        <aside className="space-y-3">
          <section className="rounded-3xl border hairline bg-ink-2 p-4">
            <div className="flex items-baseline justify-between">
              <p className="font-mono text-[10px] uppercase tracking-[0.25em] text-coral">Hard conflicts</p>
              <motion.span key={hard} initial={{ scale: 1.8 }} animate={{ scale: 1 }} className={`font-display text-3xl ${hard ? 'text-coral' : 'text-leaf'}`}>
                {hard}
              </motion.span>
            </div>
            {!hard && <p className="mt-2 text-sm text-leaf">Nothing overlaps. Every room fits its group.</p>}
            <ul className="mt-3 space-y-2">
              <AnimatePresence>
                {view.conflicts.map((c) => (
                  <motion.li key={c.id} layout initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -30, height: 0 }} className="flex gap-2 rounded-2xl border border-coral/30 bg-coral/5 p-3 text-sm">
                    {draft && <input type="checkbox" checked={picked.has(c.id)} onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(c.id); else n.delete(c.id); return n })} className="mt-1" aria-label={`Select ${c.code}`} />}
                    <button onClick={() => setSelected(c.meeting_ids[0])} className="text-left">
                      <span className="font-mono text-[10px] tracking-widest text-coral">{c.code}</span>
                      <span className="block">{c.message}</span>
                    </button>
                  </motion.li>
                ))}
              </AnimatePresence>
            </ul>
            {!!view.unplaced.length && (
              <div className="mt-3 rounded-2xl border border-marigold/30 bg-marigold/5 p-3 text-sm">
                <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-marigold">Not placed</p>
                {view.unplaced.map((u) => (
                  <p key={u.group_id}>
                    {u.label} <span className="text-mute">· {u.missing_h} h</span>
                  </p>
                ))}
              </div>
            )}
          </section>
          <AnimatePresence mode="wait">
            {m && mg && (
              <motion.section key={m.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="rounded-3xl border hairline bg-ink-2 p-4 text-sm">
                <p className="font-mono text-[10px] uppercase tracking-[0.25em] text-mute">Meeting</p>
                <p className="mt-1 font-display text-xl">
                  {mg.course_name} {mg.whole ? '' : mg.code}
                </p>
                <p className="text-mute">
                  {mg.section} · {mg.students} students · {view.rooms.find((r) => r.id === m.room_id)?.name} · {view.teachers.find((t) => t.id === m.teacher_id)?.name}
                </p>
                {view.conflicts
                  .filter((c) => c.meeting_ids.includes(m.id))
                  .map((c) => (
                    <p key={c.id} className="mt-2 text-coral">
                      {c.message}
                    </p>
                  ))}
                {draft && (
                  <p className="mt-3 text-xs text-mute">
                    {targets.length ? `${targets.length} free cells glow green. Drag the meeting onto one, or ` : 'No free cell for this meeting. '}
                    {m.locked ? 'unlock it first.' : 'lock it to keep it in place.'}
                  </p>
                )}
              </motion.section>
            )}
          </AnimatePresence>
          <section className="rounded-3xl border hairline bg-ink-2 p-4 font-mono text-xs text-mute">
            <p className="mb-2 uppercase tracking-[0.25em]">Penalty {view.penalty.total}</p>
            <p>5 × {view.penalty.changes} changed since published</p>
            <p>3 × {view.penalty.long_runs} teacher runs over 3 h</p>
            <p>2 × {view.penalty.gaps} gaps in a student's day</p>
            <p>1 × {view.penalty.preferences} preferences not met</p>
          </section>
        </aside>
      </div>
      <AnimatePresence>
        {modal === 'repair' && (
          <RepairModal
            view={view}
            conflictIds={picked.size ? [...picked] : view.conflicts.map((c) => c.id)}
            onClose={() => setModal(null)}
            onApplied={async (msg) => {
              setModal(null)
              setPicked(new Set())
              say(msg)
              await load(view.id)
            }}
          />
        )}
        {modal === 'compare' && <CompareModal view={view} lens={lens} onClose={() => setModal(null)} />}
      </AnimatePresence>
    </div>
  )
}

function Btn({ icon: Icon, children, onClick, disabled, hue }: { icon: typeof Lock; children: React.ReactNode; onClick: () => void; disabled?: boolean; hue?: string }) {
  return (
    <button onClick={onClick} disabled={disabled} className="flex items-center gap-1.5 rounded-full border hairline px-3.5 py-2 text-sm hover:bg-paper/5 disabled:opacity-35" style={hue && !disabled ? { borderColor: `${hue}88`, color: hue } : undefined}>
      <Icon size={14} /> {children}
    </button>
  )
}

/** "Placing meetings: 41 of 64", with Stop (§9.4 loading state). */
function Progress({ gen, onStop }: { gen: Gen; onStop: () => void }) {
  const pct = gen.total ? gen.placed / gen.total : 0
  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="absolute inset-0 z-40 grid place-items-center rounded-3xl bg-ink/80 backdrop-blur-sm">
      <div className="text-center">
        <svg width="140" height="140" viewBox="0 0 140 140" className="mx-auto -rotate-90">
          <circle cx="70" cy="70" r="60" stroke="rgba(242,235,221,.1)" strokeWidth="8" fill="none" />
          <motion.circle cx="70" cy="70" r="60" stroke="#B79CFF" strokeWidth="8" fill="none" strokeLinecap="round" strokeDasharray={377} animate={{ strokeDashoffset: 377 * (1 - pct) }} transition={{ type: 'spring', stiffness: 80, damping: 20 }} />
        </svg>
        <p className="mt-4 font-display text-2xl">{gen.running ? `Placing meetings: ${gen.placed} of ${gen.total}` : gen.message}</p>
        {gen.running && (
          <button onClick={onStop} className="mx-auto mt-4 flex items-center gap-1.5 rounded-full border border-coral/50 px-4 py-1.5 text-sm text-coral">
            <Square size={12} /> Stop
          </button>
        )}
      </div>
    </motion.div>
  )
}

export { Modal }
