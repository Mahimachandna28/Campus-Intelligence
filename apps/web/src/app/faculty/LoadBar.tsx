import { motion } from 'motion/react'
import { SCALE_H, type Teacher } from './types'

const pct = (h: number) => `${(Math.max(0, h) / SCALE_H) * 100}%`

/**
 * One teacher's week (PRD §6.7 J): teaching, other duties and free hours,
 * with a line at the limit. `preview` is the hours a chosen group would add:
 * shown as a ghost segment, red when it would cross the line, and the line
 * shakes.
 */
export function LoadBar({ t, preview, index = 0, height = 'h-7' }: { t: Teacher; preview?: number; index?: number; height?: string }) {
  const other = t.shared ? t.other_department_h : (t.other_duties_h ?? 0) + t.other_department_h
  const after = t.total_h + (preview ?? 0)
  const crosses = preview !== undefined && after > t.limit_h
  const exception = t.limit_h - t.weekly_limit_h
  return (
    <div className={`relative ${height} w-full overflow-visible rounded-full bg-paper/[0.06]`}>
      {/* Exception: allowed hours above the normal limit, hatched. */}
      {exception > 0 && (
        <div className="absolute inset-y-0 rounded-r-full bg-[repeating-linear-gradient(135deg,rgba(255,176,32,0.35)_0_4px,transparent_4px_8px)]" style={{ left: pct(t.weekly_limit_h), width: pct(exception) }} />
      )}
      <div className="absolute inset-0 flex overflow-hidden rounded-full">
        {/* Bars grow from the left, one after another, top to bottom (§9.5 loading state). */}
        {t.assignments.map((a, k) => (
          <motion.div
            key={a.group_id}
            title={`${a.course_code} ${a.code} · ${a.hours} h`}
            className="h-full border-r border-ink/60 bg-teal"
            initial={{ width: 0 }}
            animate={{ width: pct(a.hours) }}
            transition={{ delay: 0.08 * index + k * 0.05, duration: 0.55, ease: [0.16, 1, 0.3, 1] }}
          />
        ))}
        {other > 0 && (
          <motion.div
            title={t.shared ? `${other} h in ${t.department}` : `${other} h other duties`}
            className={`h-full ${t.shared ? 'bg-paper/25' : 'bg-lilac/80'}`}
            initial={{ width: 0 }}
            animate={{ width: pct(other) }}
            transition={{ delay: 0.08 * index + 0.3, duration: 0.45 }}
          />
        )}
        {preview !== undefined && (
          <motion.div
            key={`p${preview}`}
            className={`h-full ${crosses ? 'bg-coral/80' : 'bg-leaf/70'}`}
            initial={{ width: 0, opacity: 0 }}
            animate={{ width: pct(preview), opacity: [0.5, 1, 0.5] }}
            transition={{ width: { duration: 0.35 }, opacity: { duration: 1.2, repeat: Infinity } }}
          />
        )}
      </div>
      {/* The limit line. */}
      <motion.div
        className={`absolute -inset-y-1.5 w-0.5 rounded-full ${t.over_limit || crosses ? 'bg-coral' : 'bg-paper'}`}
        style={{ left: pct(t.limit_h) }}
        animate={crosses ? { x: [0, -4, 4, -3, 3, 0] } : { x: 0 }}
        transition={crosses ? { duration: 0.45, repeat: Infinity, repeatDelay: 0.8 } : {}}
      />
    </div>
  )
}
