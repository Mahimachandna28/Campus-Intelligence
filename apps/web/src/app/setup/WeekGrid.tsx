import { motion } from 'motion/react'
import { DAYS, type Row } from './kinds'

const hhmm = (v: unknown) => String(v).slice(0, 5)

/**
 * The teaching week at a glance: a column per day, a cell per slot. The
 * capacity of the week (PRD §6.2: "Lab 2 offers 5 days × 6 slots = 30
 * hours") is visible before any timetable is drawn.
 */
export function WeekGrid({ slots, hue }: { slots: Row[]; hue: string }) {
  const days = [...new Set(slots.map((s) => Number(s.day)))].sort()
  const times = [...new Set(slots.map((s) => hhmm(s.starts_at)))].sort()
  if (!days.length) return null
  const has = new Set(slots.map((s) => `${s.day}-${hhmm(s.starts_at)}`))
  return (
    <div className="mt-5 overflow-x-auto rounded-[24px] border hairline bg-ink-2/60 p-5">
      <div className="flex items-baseline justify-between">
        <p className="font-mono text-[10px] uppercase tracking-[0.3em] text-mute">The week</p>
        <p className="text-sm text-paper/70">
          {days.length} days × {times.length} periods = <span style={{ color: hue }}>{slots.length} hours</span> per room
        </p>
      </div>
      <div className="mt-4 grid min-w-[480px] gap-1.5" style={{ gridTemplateColumns: `56px repeat(${days.length}, minmax(0, 1fr))` }}>
        <span />
        {days.map((d) => (
          <span key={d} className="text-center font-mono text-[11px] uppercase text-mute">
            {DAYS[d]}
          </span>
        ))}
        {times.map((t, ti) => (
          <div key={t} className="contents">
            <span className="flex items-center font-mono text-[11px] text-mute">{t}</span>
            {days.map((d, di) => (
              <motion.span
                key={d}
                initial={{ opacity: 0, scale: 0.6 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ delay: (ti + di) * 0.035, type: 'spring', stiffness: 380, damping: 22 }}
                whileHover={{ scale: 1.08 }}
                className="h-8 rounded-lg"
                style={{ background: has.has(`${d}-${t}`) ? `${hue}33` : 'transparent', border: `1px solid ${has.has(`${d}-${t}`) ? `${hue}55` : 'rgba(242,235,221,0.06)'}` }}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
