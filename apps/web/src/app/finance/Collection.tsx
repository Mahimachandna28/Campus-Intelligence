import { motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { Download } from 'lucide-react'
import { api } from '../../lib/api'
import { CountUp } from '../../components/fx/CountUp'
import { shortDate } from '../admissions/types'
import { rupees } from './types'

type Report = {
  from: string
  to: string
  due: { instalments: number; paise: number; paid_paise: number }
  received: { paise: number; by_day: { day: string; paise: number }[] }
  unmatched: { count: number; paise: number; by_age: Record<string, number> }
  overdue: { students: number; paise: number }
  matched_by: Record<string, number>
}

/** Collection summary (PRD §12.6): due, received and what is still waiting. */
export function Collection() {
  const [r, setR] = useState<Report | null>(null)
  useEffect(() => {
    api<Report>('/reports/collection').then(setR)
  }, [])
  if (!r) return <div className="h-72 animate-pulse rounded-3xl bg-ink-2" />
  const max = Math.max(1, ...r.received.by_day.map((d) => d.paise))
  const ages = Object.entries(r.unmatched.by_age)
  const maxAge = Math.max(1, ...ages.map(([, n]) => n))
  const auto = r.matched_by.rule ?? 0
  const person = r.matched_by.person ?? 0
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="font-mono text-xs text-mute">
          {shortDate(r.from)} – {shortDate(r.to)}
        </p>
        <a href={`/api/v1/reports/journal.csv?from=${r.from}&to=${r.to}`} className="flex items-center gap-2 rounded-full border hairline px-4 py-2 text-sm">
          <Download size={14} /> Journal for the accountant
        </a>
      </div>
      <div className="grid gap-3 md:grid-cols-4">
        <Tile label="Received" hue="#7EE081" paise={r.received.paise} />
        <Tile label="Due in period" hue="#F2EBDD" paise={r.due.paise} sub={`${r.due.instalments} instalments`} />
        <Tile label="Waiting to match" hue="#FFB020" paise={r.unmatched.paise} sub={`${r.unmatched.count} lines`} />
        <Tile label="Overdue" hue="#FF5D5D" paise={r.overdue.paise} sub={`${r.overdue.students} students`} />
      </div>
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <section className="rounded-3xl border hairline bg-ink-2 p-5">
          <p className="font-mono text-[10px] uppercase tracking-[0.25em] text-mute">Received by day</p>
          <div className="mt-4 flex h-44 items-end gap-1.5">
            {r.received.by_day.map((d, i) => (
              <div key={d.day} className="group relative flex-1">
                <motion.div className="rounded-t-md bg-leaf/80 group-hover:bg-leaf" initial={{ height: 0 }} animate={{ height: `${(d.paise / max) * 160}px` }} transition={{ delay: i * 0.04, duration: 0.6, ease: [0.16, 1, 0.3, 1] }} />
                <span className="pointer-events-none absolute -top-7 left-1/2 hidden -translate-x-1/2 whitespace-nowrap rounded bg-paper px-2 py-0.5 font-mono text-[10px] text-ink group-hover:block">
                  {shortDate(d.day)} · {rupees(d.paise)}
                </span>
              </div>
            ))}
            {!r.received.by_day.length && <p className="text-sm text-mute">Nothing received in this period.</p>}
          </div>
        </section>
        <section className="rounded-3xl border hairline bg-ink-2 p-5">
          <p className="font-mono text-[10px] uppercase tracking-[0.25em] text-mute">Waiting, by age</p>
          <div className="mt-4 space-y-3">
            {ages.map(([k, n], i) => (
              <div key={k} className="flex items-center gap-3 text-sm">
                <span className="w-12 font-mono text-xs text-mute">{k}d</span>
                <div className="h-3 flex-1 overflow-hidden rounded-full bg-paper/10">
                  <motion.div className="h-full rounded-full" style={{ background: i > 1 ? '#FF5D5D' : '#FFB020' }} initial={{ width: 0 }} animate={{ width: `${(n / maxAge) * 100}%` }} transition={{ delay: 0.2 + i * 0.1 }} />
                </div>
                <span className="w-6 text-right font-mono">{n}</span>
              </div>
            ))}
          </div>
          <p className="mt-6 font-mono text-[10px] uppercase tracking-[0.25em] text-mute">Matched</p>
          <p className="mt-2 text-sm">
            <span className="text-leaf">{auto}</span> by rule · <span className="text-marigold">{person}</span> by a person
          </p>
          <div className="mt-2 flex h-2 overflow-hidden rounded-full bg-paper/10">
            <motion.div className="bg-leaf" initial={{ width: 0 }} animate={{ width: `${(auto / Math.max(1, auto + person)) * 100}%` }} />
            <motion.div className="bg-marigold" initial={{ width: 0 }} animate={{ width: `${(person / Math.max(1, auto + person)) * 100}%` }} />
          </div>
        </section>
      </div>
    </div>
  )
}

function Tile({ label, paise, hue, sub }: { label: string; paise: number; hue: string; sub?: string }) {
  return (
    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="rounded-3xl border hairline bg-ink-2 p-4">
      <p className="font-mono text-[10px] uppercase tracking-[0.25em] text-mute">{label}</p>
      <p className="mt-1 font-display text-3xl" style={{ color: hue }}>
        <CountUp to={paise / 100} format={(n) => `₹${Math.round(n).toLocaleString('en-IN')}`} />
      </p>
      {sub && <p className="font-mono text-xs text-mute">{sub}</p>}
    </motion.div>
  )
}
