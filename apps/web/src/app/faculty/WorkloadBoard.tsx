import { AnimatePresence, LayoutGroup, motion } from 'motion/react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, Download, FlaskConical, GraduationCap, Send, Sparkles, UserMinus } from 'lucide-react'
import { api, ApiError, newIdempotencyKey } from '../../lib/api'
import { LoadBar } from './LoadBar'
import { Proposals } from './Proposals'
import { ExceptionForm } from './Exceptions'
import { SCALE_H, type Board, type Group, type Teacher } from './types'

type Toast = { tone: 'ok' | 'bad'; text: string }

/**
 * Workload board, CI-S5 (PRD §9.5, §6.7). Load bars on the left, groups
 * without a teacher on the right. Choosing a group lights up who may teach it
 * and shows what their week would become; the server checks the limit and
 * the qualification. Teachers are listed by name: this is load, not a ranking.
 */
export function WorkloadBoard() {
  const [board, setBoard] = useState<Board | null>(null)
  const [scope, setScope] = useState<{ intake_id?: string; department?: string }>({})
  const [chosen, setChosen] = useState<string | null>(null)
  const [hover, setHover] = useState<string | null>(null)
  const [qualifiedOnly, setQualifiedOnly] = useState(false)
  const [course, setCourse] = useState('all')
  const [toast, setToast] = useState<Toast | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [proposing, setProposing] = useState(false)
  const [exceptionFor, setExceptionFor] = useState<Teacher | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const q = new URLSearchParams(Object.entries(scope).filter(([, v]) => v) as [string, string][]).toString()
    try {
      const b = await api<Board>(`/workload${q ? `?${q}` : ''}`)
      setBoard(b)
      setChosen((c) => (c && b.groups.some((g) => g.id === c && !g.assignment) ? c : (b.groups.find((g) => !g.assignment)?.id ?? null)))
    } catch (e) {
      setError((e as Error).message)
    }
  }, [scope])
  useEffect(() => {
    load()
  }, [load])
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 4200)
    return () => clearTimeout(t)
  }, [toast])

  const group = board?.groups.find((g) => g.id === chosen) ?? null
  const open = useMemo(() => (board?.groups ?? []).filter((g) => !g.assignment && (course === 'all' || g.course_id === course)), [board, course])
  const courses = useMemo(() => [...new Map((board?.groups ?? []).map((g) => [g.course_id, g])).values()], [board])
  const teachers = useMemo(() => {
    const ts = board?.teachers.filter((t) => t.status === 'active') ?? []
    return qualifiedOnly && group ? ts.filter((t) => group.qualified.includes(t.id)) : ts
  }, [board, qualifiedOnly, group])

  const assign = async (t: Teacher, g: Group) => {
    setBusy(t.id)
    try {
      const r = await api<{ message: string }>('/teaching-assignments', { method: 'POST', body: { group_id: g.id, teacher_id: t.id }, idempotencyKey: newIdempotencyKey() })
      setToast({ tone: 'ok', text: r.message })
      await load()
    } catch (e) {
      const err = e as ApiError
      setToast({ tone: 'bad', text: err.message })
      if (err.code === 'LOAD_LIMIT') setExceptionFor(t)
    } finally {
      setBusy(null)
    }
  }

  const end = async (id: string, version: number) => {
    try {
      const r = await api<{ message: string }>(`/teaching-assignments/${id}/end`, { method: 'POST', body: { reason: 'Changed by the head of department' }, version })
      setToast({ tone: 'ok', text: r.message })
      await load()
    } catch (e) {
      setToast({ tone: 'bad', text: (e as Error).message })
    }
  }

  const send = async () => {
    try {
      const r = await api<{ message: string }>('/workload/allocations', { method: 'POST', body: { intake_id: board?.intake?.id } })
      setToast({ tone: 'ok', text: r.message })
    } catch (e) {
      setToast({ tone: 'bad', text: (e as Error).message })
    }
  }

  if (error) return <p className="rounded-3xl border border-coral/40 bg-coral/10 p-6 text-coral">{error}</p>
  if (!board) return <div className="h-96 animate-pulse rounded-3xl bg-ink-2" />
  const nobody = group && group.qualified.length === 0

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div className="grid w-full grid-cols-4 gap-3 sm:flex sm:w-auto sm:gap-6">
          <Stat label="Without a teacher" value={board.stats.open} hue={board.stats.open ? '#FFB020' : '#7EE081'} sub={`${board.stats.open_hours} h`} />
          <Stat label="Highest" value={board.stats.highest ?? 0} hue="#F2EBDD" sub="h" />
          <Stat label="Lowest" value={board.stats.lowest ?? 0} hue="#F2EBDD" sub="h" />
          <Stat label="Above limit" value={board.stats.above_limit} hue={board.stats.above_limit ? '#FF5D5D' : '#8A8F98'} />
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {board.departments.length > 1 && (
            <select value={board.department} onChange={(e) => setScope({ department: e.target.value })} className="rounded-full border hairline bg-ink px-3 py-2">
              {board.departments.map((d) => (
                <option key={d}>{d}</option>
              ))}
            </select>
          )}
          {board.intakes.length > 0 && (
            <select value={board.intake?.id} onChange={(e) => setScope({ ...scope, intake_id: e.target.value })} className="rounded-full border hairline bg-ink px-3 py-2">
              {board.intakes.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.programme} · {i.code}
                </option>
              ))}
            </select>
          )}
          <a href={`/api/v1/workload/export.csv?intake_id=${board.intake?.id ?? ''}&department=${encodeURIComponent(board.department)}`} className="flex items-center gap-1.5 rounded-full border hairline px-3 py-2">
            <Download size={14} /> Export
          </a>
          {board.can_assign && (
            <>
              <motion.button whileTap={{ scale: 0.96 }} disabled={!board.stats.open} onClick={() => setProposing(true)} className="flex items-center gap-1.5 rounded-full border border-lilac/50 px-4 py-2 text-lilac disabled:opacity-40">
                <Sparkles size={14} /> Propose
              </motion.button>
              <motion.button whileTap={{ scale: 0.96 }} onClick={send} className="flex items-center gap-1.5 rounded-full bg-teal px-4 py-2 font-medium text-ink">
                <Send size={14} /> Send to timetable
              </motion.button>
            </>
          )}
        </div>
      </div>

      <AnimatePresence>
        {toast && (
          <motion.div
            key={toast.text}
            initial={{ opacity: 0, y: -12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -12 }}
            className={`mb-4 flex items-center gap-2 rounded-2xl border p-3 text-sm ${toast.tone === 'ok' ? 'border-leaf/40 bg-leaf/10 text-leaf' : 'border-coral/40 bg-coral/10 text-coral'}`}
          >
            {toast.tone === 'ok' ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />} {toast.text}
          </motion.div>
        )}
      </AnimatePresence>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,360px)]">
        <section className="min-w-0 rounded-3xl border hairline bg-ink-2 p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.25em] text-mute">
              Load by teacher · {board.department}
              {board.intake ? ` · ${board.intake.programme} ${board.intake.code}` : ''}
            </p>
            <div className="flex items-center gap-3 font-mono text-[10px] text-mute">
              <Legend c="bg-teal" l="teaching" />
              <Legend c="bg-lilac/80" l="other duties" />
              <Legend c="bg-paper/25" l="other dept." />
              <span className="flex items-center gap-1">
                <span className="h-3 w-0.5 bg-paper" /> limit
              </span>
            </div>
          </div>
          <Scale />
          <LayoutGroup>
            <ul className="space-y-1">
              {teachers.map((t, i) => {
                const qualified = !group || group.qualified.includes(t.id)
                const preview = group && qualified && (hover === t.id || !hover) && !group.assignment ? group.hours : undefined
                const after = t.total_h + (group?.hours ?? 0)
                const blocked = group && qualified && after > t.limit_h
                return (
                  <motion.li
                    layout
                    key={t.id}
                    initial={{ opacity: 0, y: -10 }}
                    animate={{ opacity: qualified ? 1 : 0.35, y: 0 }}
                    transition={{ delay: i * 0.06 }}
                    onMouseEnter={() => setHover(t.id)}
                    onMouseLeave={() => setHover(null)}
                    className={`group rounded-2xl p-3 transition-colors ${hover === t.id && qualified && group ? 'bg-ink' : ''}`}
                  >
                    <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                      <div className="min-w-0">
                        <span className="font-medium">{t.full_name}</span>
                        {t.shared && <span className="ml-2 rounded-full border hairline px-2 py-0.5 font-mono text-[10px] text-mute">{t.department} · total only</span>}
                        {t.exceptions.map((e) => (
                          <span key={e.id} className="ml-2 rounded-full bg-marigold/15 px-2 py-0.5 font-mono text-[10px] text-marigold">
                            +{e.extra_hours} h until {e.ends_on}
                          </span>
                        ))}
                        {t.over_limit && t.ended_exceptions.length > 0 && (
                          <span className="ml-2 rounded-full bg-coral/15 px-2 py-0.5 font-mono text-[10px] text-coral">exception ended {t.ended_exceptions.at(-1)!.ends_on}</span>
                        )}
                      </div>
                      <span className={`font-mono text-sm tabular-nums ${t.over_limit ? 'text-coral' : ''}`}>
                        {t.total_h}
                        <span className="text-mute"> / {t.limit_h} h</span>
                        {group && qualified && !group.assignment && (
                          <motion.span initial={{ opacity: 0, x: -4 }} animate={{ opacity: 1, x: 0 }} className={`ml-2 ${blocked ? 'text-coral' : 'text-leaf'}`}>
                            → {after}
                            {blocked ? ' (too many)' : ''}
                          </motion.span>
                        )}
                        {group && !qualified && <span className="ml-2 text-mute">not qualified</span>}
                      </span>
                    </div>
                    <LoadBar t={t} preview={preview} index={i} />
                    {board.can_assign && group && !group.assignment && qualified && (
                      <div className="mt-2 flex justify-end gap-2 opacity-100 transition-opacity md:opacity-0 md:group-hover:opacity-100">
                        {blocked ? (
                          <button onClick={() => setExceptionFor(t)} className="rounded-full border border-marigold/50 px-3 py-1 text-xs text-marigold">
                            Request exception
                          </button>
                        ) : (
                          <motion.button whileTap={{ scale: 0.95 }} disabled={busy === t.id} onClick={() => assign(t, group)} className="rounded-full bg-leaf px-3 py-1 text-xs font-medium text-ink disabled:opacity-50">
                            {busy === t.id ? 'Assigning…' : `Assign ${group.code}`}
                          </motion.button>
                        )}
                      </div>
                    )}
                  </motion.li>
                )
              })}
            </ul>
          </LayoutGroup>
        </section>

        <section className="rounded-3xl border hairline bg-ink-2 p-5">
          <p className="mb-3 font-mono text-[10px] uppercase tracking-[0.25em] text-marigold">Groups without a teacher</p>
          <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
            <select value={course} onChange={(e) => setCourse(e.target.value)} className="min-w-0 flex-1 rounded-full border hairline bg-ink px-3 py-1.5">
              <option value="all">All courses</option>
              {courses.map((c) => (
                <option key={c.course_id} value={c.course_id}>
                  {c.course_code} {c.course_name}
                </option>
              ))}
            </select>
            <label className="flex cursor-pointer items-center gap-2 rounded-full border hairline px-3 py-1.5">
              <input type="checkbox" checked={qualifiedOnly} onChange={(e) => setQualifiedOnly(e.target.checked)} className="accent-[#7EE081]" /> Qualified only
            </label>
          </div>
          {open.length === 0 ? (
            <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} className="grid place-items-center rounded-2xl bg-ink px-4 py-10 text-center">
              <motion.div animate={{ y: [0, -5, 0] }} transition={{ duration: 2, repeat: Infinity }}>
                <GraduationCap className="text-leaf" size={36} />
              </motion.div>
              <p className="mt-3 font-display text-xl">All courses have a teacher</p>
            </motion.div>
          ) : (
            <ul className="space-y-2">
              {open.map((g, i) => (
                <motion.li key={g.id} initial={{ opacity: 0, x: 14 }} animate={{ opacity: 1, x: 0, transition: { delay: i * 0.05 } }}>
                  <button onClick={() => setChosen(g.id)} className={`relative block w-full overflow-hidden rounded-2xl border p-3 text-left ${g.id === chosen ? 'border-marigold/60 bg-ink' : 'hairline hover:bg-ink/60'}`}>
                    {g.id === chosen && <motion.span layoutId="group-on" className="absolute inset-y-2 left-0 w-1 rounded-full bg-marigold" />}
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="flex items-center gap-1.5 font-medium">
                        {g.room_type === 'laboratory' && <FlaskConical size={13} className="text-teal" />} {g.course_name}
                      </span>
                      <span className="font-mono text-xs text-mute">{g.hours} h</span>
                    </div>
                    <p className="font-mono text-[11px] text-mute">
                      {g.course_code} · {g.section} · group {g.code} · {g.students} students
                    </p>
                    <p className={`mt-1 text-xs ${g.qualified.length ? 'text-mute' : 'text-coral'}`}>{g.qualified.length ? `${g.qualified.length} qualified` : `Nobody is qualified for ${g.course_name}`}</p>
                  </button>
                </motion.li>
              ))}
            </ul>
          )}
          {nobody && (
            <div className="mt-3 rounded-2xl border border-coral/40 bg-coral/10 p-3 text-xs">
              <p className="text-coral">Nobody is qualified for {group!.course_name}.</p>
              <ul className="mt-1 list-disc pl-4 text-mute">
                <li>Invite a guest teacher</li>
                <li>Train a teacher, then approve the qualification in Setup</li>
                <li>Move the course to another term</li>
              </ul>
            </div>
          )}
          <Assigned board={board} canAssign={board.can_assign} onEnd={end} />
        </section>
      </div>

      <AnimatePresence>
        {proposing && (
          <Proposals
            intakeId={board.intake?.id}
            teachers={board.teachers}
            onClose={() => setProposing(false)}
            onDone={async (msg) => {
              setProposing(false)
              setToast({ tone: 'ok', text: msg })
              await load()
            }}
          />
        )}
        {exceptionFor && (
          <ExceptionForm
            teacher={exceptionFor}
            need={group ? exceptionFor.total_h + group.hours - exceptionFor.limit_h : 1}
            onClose={() => setExceptionFor(null)}
            onDone={() => {
              setExceptionFor(null)
              setToast({ tone: 'ok', text: `Exception for ${exceptionFor.full_name} sent to the registrar.` })
            }}
          />
        )}
      </AnimatePresence>
    </div>
  )
}

function Assigned({ board, canAssign, onEnd }: { board: Board; canAssign: boolean; onEnd: (id: string, version: number) => void }) {
  const done = board.groups.filter((g) => g.assignment)
  if (!done.length) return null
  return (
    <details className="mt-5">
      <summary className="cursor-pointer font-mono text-[10px] uppercase tracking-[0.25em] text-mute">Assigned · {done.length}</summary>
      <ul className="mt-2 space-y-1 text-xs">
        {done.map((g) => (
          <li key={g.id} className="flex items-center justify-between gap-2 rounded-xl bg-ink px-3 py-2">
            <span className="min-w-0 truncate">
              <span className="font-mono text-mute">
                {g.course_code} {g.code}
              </span>{' '}
              {g.assignment!.teacher_name}
            </span>
            {canAssign && (
              <button onClick={() => onEnd(g.assignment!.id, g.assignment!.version)} className="shrink-0 text-mute hover:text-coral" title="Take off this group">
                <UserMinus size={13} />
              </button>
            )}
          </li>
        ))}
      </ul>
    </details>
  )
}

function Stat({ label, value, hue, sub }: { label: string; value: number; hue: string; sub?: string }) {
  return (
    <div>
      <p className="font-mono text-[9px] uppercase leading-tight tracking-[0.15em] text-mute sm:text-[10px] sm:tracking-[0.25em]">{label}</p>
      <p className="font-display text-2xl sm:text-3xl" style={{ color: hue }}>
        <motion.span key={value} initial={{ y: 10, opacity: 0 }} animate={{ y: 0, opacity: 1 }} className="inline-block tabular-nums">
          {value}
        </motion.span>
        {sub && <span className="ml-1 font-mono text-xs text-mute">{sub}</span>}
      </p>
    </div>
  )
}

const Legend = ({ c, l }: { c: string; l: string }) => (
  <span className="flex items-center gap-1">
    <span className={`h-2 w-3 rounded-sm ${c}`} /> {l}
  </span>
)

/** Hour marks above the bars. */
function Scale() {
  return (
    <div className="relative mb-1 ml-3 mr-3 h-4 font-mono text-[9px] text-mute">
      {[0, 6, 12, 18, 24].map((h) => (
        <span key={h} className="absolute -translate-x-1/2" style={{ left: `${(h / SCALE_H) * 100}%` }}>
          {h}
        </span>
      ))}
    </div>
  )
}

