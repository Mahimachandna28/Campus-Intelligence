import { AnimatePresence, motion } from 'motion/react'
import { AlertTriangle, Lock } from 'lucide-react'
import { DAY, hueOf, type Lens, type Meeting, type View } from './types'

type Props = {
  view: View
  lens: Lens
  onlyConflicts: boolean
  selected: string | null
  highlight?: Set<string>
  /** Cells to light up as possible destinations for the selected meeting. */
  targets?: { day: number; first: number }[]
  shake?: string | null
  editable: boolean
  onSelect: (id: string | null) => void
  onDrop?: (m: Meeting, day: number, first: number) => void
}

const ROW = 64

/**
 * The weekly grid (§6.2 J): days across, periods down, lunch as a break.
 * Meetings carry a layoutId, so a move or a repair animates them into their
 * new cell; a conflict has a red edge that pulses.
 */
export function Grid({ view, lens, onlyConflicts, selected, highlight, targets, shake, editable, onSelect, onDrop }: Props) {
  const days = [...new Set(view.slots.map((s) => s.day))].sort()
  const periods = [...new Set(view.slots.map((s) => s.period))].sort((a, b) => a - b)
  const slot = (d: number, p: number) => view.slots.find((s) => s.day === d && s.period === p)
  const group = (id: string) => view.groups.find((g) => g.id === id)
  const shown = view.meetings.filter((m) => {
    const g = group(m.group_id)
    if (!g) return false
    if (onlyConflicts && !m.conflicts?.length) return false
    if (lens.kind === 'section') return g.section_id === lens.id
    if (lens.kind === 'teacher') return m.teacher_id === lens.id
    return m.room_id === lens.id
  })
  // Rows: periods, with a break row where one period does not run into the next.
  const rows: ({ kind: 'period'; p: number } | { kind: 'break'; label: string })[] = []
  periods.forEach((p, i) => {
    const prev = periods[i - 1]
    if (prev !== undefined) {
      const a = slot(days[0], prev)
      const b = slot(days[0], p)
      if (a && b && a.ends !== b.starts) rows.push({ kind: 'break', label: `${a.ends}–${b.starts}` })
    }
    rows.push({ kind: 'period', p })
  })

  const drop = (m: Meeting, x: number, y: number, el: HTMLElement) => {
    el.style.visibility = 'hidden'
    const under = document.elementFromPoint(x, y)?.closest('[data-cell]') as HTMLElement | null
    el.style.visibility = ''
    if (!under) return
    const day = Number(under.dataset.day)
    const first = Number(under.dataset.period)
    if (day !== m.day || first !== m.first) onDrop?.(m, day, first)
  }

  return (
    <div className="overflow-x-auto rounded-3xl border hairline bg-ink-2 p-3 md:p-4">
      <div className="grid min-w-[640px] gap-1.5" style={{ gridTemplateColumns: `58px repeat(${days.length}, minmax(0, 1fr))` }}>
        <span />
        {days.map((d) => (
          <span key={d} className="pb-1 text-center font-mono text-[11px] uppercase tracking-[0.2em] text-mute">
            {DAY[d]}
          </span>
        ))}
        {rows.map((r) =>
          r.kind === 'break' ? (
            <div key={`b${r.label}`} className="col-span-full flex items-center gap-3 py-0.5">
              <span className="font-mono text-[10px] text-mute/70">{r.label}</span>
              <span className="h-px flex-1 bg-[repeating-linear-gradient(90deg,rgba(242,235,221,.18)_0_6px,transparent_6px_12px)]" />
              <span className="font-mono text-[10px] uppercase tracking-[0.3em] text-mute/60">lunch</span>
            </div>
          ) : (
            <div key={r.p} className="contents">
              <span className="flex flex-col justify-center font-mono text-[10px] leading-tight text-mute">
                <span className="text-paper/80">{slot(days[0], r.p)?.starts}</span>
                <span>P{r.p}</span>
              </span>
              {days.map((d) => {
                const here = shown.filter((m) => m.day === d && m.first === r.p)
                const target = targets?.some((t) => t.day === d && t.first === r.p)
                return (
                  <div key={d} data-cell data-day={d} data-period={r.p} className={`relative rounded-xl border transition-colors ${target ? 'border-leaf/70 bg-leaf/10' : 'hairline bg-ink/40'}`} style={{ height: ROW }}>
                    {target && <motion.span className="absolute inset-0 rounded-xl border-2 border-leaf/60" animate={{ opacity: [0.2, 0.9, 0.2] }} transition={{ repeat: Infinity, duration: 1.4 }} />}
                    <div className="pointer-events-none absolute inset-0 z-10 flex gap-1 p-0.5">
                      <AnimatePresence>
                        {here.map((m) => (
                          <Card
                            key={m.id}
                            m={m}
                            view={view}
                            lens={lens}
                            selected={selected === m.id}
                            dim={!!highlight && !highlight.has(m.id)}
                            shake={shake === m.id}
                            editable={editable && !m.locked}
                            onSelect={() => onSelect(selected === m.id ? null : m.id)}
                            onDragEnd={(x, y, el) => drop(m, x, y, el)}
                          />
                        ))}
                      </AnimatePresence>
                    </div>
                  </div>
                )
              })}
            </div>
          ),
        )}
      </div>
    </div>
  )
}

function Card({ m, view, lens, selected, dim, shake, editable, onSelect, onDragEnd }: { m: Meeting; view: View; lens: Lens; selected: boolean; dim: boolean; shake: boolean; editable: boolean; onSelect: () => void; onDragEnd: (x: number, y: number, el: HTMLElement) => void }) {
  const g = view.groups.find((x) => x.id === m.group_id)!
  const room = view.rooms.find((r) => r.id === m.room_id)
  const teacher = view.teachers.find((t) => t.id === m.teacher_id)
  const hue = hueOf(g.course)
  const bad = !!m.conflicts?.length
  const sub = lens.kind === 'section' ? `${room?.name ?? 'no room'} · ${teacher?.name.replace('Dr. ', '').split(' ')[0] ?? '—'}` : lens.kind === 'teacher' ? `${g.section} · ${room?.name ?? ''}` : `${g.section} · ${teacher?.name.split(' ').slice(-1)[0] ?? ''}`
  return (
    <motion.button
      layout
      layoutId={m.id}
      drag={editable}
      dragSnapToOrigin
      dragElastic={0.6}
      dragTransition={{ bounceStiffness: 500, bounceDamping: 22 }}
      whileDrag={{ scale: 1.06, zIndex: 50, boxShadow: '0 18px 40px rgba(0,0,0,.5)', cursor: 'grabbing' }}
      onDragEnd={(e, info) => onDragEnd(info.point.x - window.scrollX, info.point.y - window.scrollY, e.target as HTMLElement)}
      onClick={onSelect}
      initial={{ opacity: 0, scale: 0.8 }}
      animate={shake ? { opacity: 1, scale: 1, x: [0, -9, 9, -6, 6, 0] } : { opacity: dim ? 0.28 : 1, scale: 1, x: 0 }}
      exit={{ opacity: 0, scale: 0.6 }}
      transition={{ type: 'spring', stiffness: 380, damping: 30 }}
      className={`pointer-events-auto relative min-w-0 flex-1 overflow-hidden rounded-[10px] px-2 py-1.5 text-left text-[11px] leading-tight ${editable ? 'cursor-grab' : ''} ${selected ? 'ring-2 ring-paper' : ''}`}
      style={{ height: m.length === 1 ? '100%' : `${m.length * ROW + (m.length - 1) * 6 - 4}px`, zIndex: m.length > 1 ? 20 : undefined, background: `linear-gradient(160deg, ${hue}33, ${hue}14)`, borderLeft: `3px solid ${hue}` }}
    >
      {bad && <motion.span className="pointer-events-none absolute inset-0 rounded-[10px] border-2 border-coral" animate={{ opacity: [1, 0.25, 1] }} transition={{ repeat: Infinity, duration: 1.1 }} />}
      {m.changed && !bad && <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-marigold" title="Changed since the published version" />}
      <span className="flex items-center gap-1 font-medium text-paper">
        {bad && <AlertTriangle size={11} className="shrink-0 text-coral" />}
        {m.locked && <Lock size={10} className="shrink-0 text-mute" />}
        <span className="truncate">{g.course.replace(/^[A-Z]+-/, '')}{g.whole ? '' : ` ${g.code}`}</span>
      </span>
      <span className="block truncate text-mute">{lens.kind === 'section' ? g.course_name : sub}</span>
      <span className="block truncate font-mono text-[10px] text-paper/60">{lens.kind === 'section' ? sub : g.course_name}</span>
    </motion.button>
  )
}
