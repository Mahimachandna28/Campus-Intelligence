import { motion, useMotionValueEvent, useScroll, useTransform, type MotionValue } from 'motion/react'
import { useRef, useState } from 'react'
import { Check, RotateCcw, FileText, AlertTriangle, Sparkles } from 'lucide-react'
import { PAYMENT_CANDIDATES } from '../lib/mock'

/**
 * "Riya's week": a pinned, horizontally scrolling story of the PRD case study.
 * Each panel animates from the same scroll progress, so scrolling back rewinds it.
 */
export function Story() {
  const ref = useRef<HTMLDivElement>(null)
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start start', 'end end'] })
  // Each panel dwells while its animation plays, then the track slides on.
  const x = useTransform(scrollYProgress, [0, 0.27, 0.37, 0.64, 0.74, 1], ['0%', '0%', '-33.333%', '-33.333%', '-66.666%', '-66.666%'])
  const day = useTransform(scrollYProgress, [0, 0.32, 0.33, 0.69, 0.7, 1], [0, 0, 1, 1, 2, 2])
  const [d, setD] = useState(0)
  useMotionValueEvent(day, 'change', (v) => setD(Math.round(v)))
  const p1 = useTransform(scrollYProgress, [0, 0.25], [0, 1])
  const p2 = useTransform(scrollYProgress, [0.37, 0.62], [0, 1])
  const p3 = useTransform(scrollYProgress, [0.74, 0.97], [0, 1])

  const days = ['Mon 7 Dec · Admissions', 'Thu 10 Dec · Finance', 'Fri 11 Dec · Timetable']
  return (
    <section ref={ref} className="relative h-[340vh]">
      <div className="sticky top-0 flex h-[100dvh] flex-col overflow-hidden">
        <div className="flex items-end justify-between px-6 pt-24 md:px-14">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.3em] text-mute">Case study · Malwa Institute, Indore</p>
            <h2 className="font-display mt-3 text-4xl md:text-6xl">
              Riya&rsquo;s <span className="italic text-marigold">week</span>
            </h2>
          </div>
          <div className="hidden gap-2 md:flex">
            {days.map((t, i) => (
              <motion.span
                key={t}
                animate={{ backgroundColor: d === i ? '#F2EBDD' : 'rgba(0,0,0,0)', color: d === i ? '#0A0B10' : '#8F93A3' }}
                className="rounded-full border hairline px-4 py-2 font-mono text-[11px] uppercase tracking-widest"
              >
                {t}
              </motion.span>
            ))}
          </div>
        </div>
        <div className="relative mt-6 h-[2px] mx-6 md:mx-14 bg-line">
          <motion.div className="absolute inset-y-0 left-0 bg-marigold" style={{ width: useTransform(scrollYProgress, [0, 1], ['0%', '100%']) }} />
        </div>
        <motion.div style={{ x }} className="flex flex-1 w-[300%]">
          <Panel n="01" title="Four documents. One returned." copy="The checklist follows the programme. The officer compares the AI suggestion with the image and decides. A blurred certificate goes back with a reason in plain words.">
            <Admissions p={p1} />
          </Panel>
          <Panel n="02" title="₹28,600 with no name on it." copy="Three applicants owed exactly that amount. Campus Finance scores each one and explains why. At 68 points it suggests. It never decides below 90.">
            <Payment p={p2} />
          </Panel>
          <Panel n="03" title="34 students. A lab of 30." copy="Enrollment changed the section, so the timetable checked itself again. Two hard conflicts, found 24 days before term. A repair that moves only two meetings.">
            <Timetable p={p3} />
          </Panel>
        </motion.div>
      </div>
    </section>
  )
}

function Panel({ n, title, copy, children }: { n: string; title: string; copy: string; children: React.ReactNode }) {
  return (
    <div className="grid w-1/3 grid-cols-1 items-center gap-8 px-6 py-8 md:grid-cols-[0.8fr_1.2fr] md:gap-14 md:px-14">
      <div>
        <span className="font-display text-outline text-7xl md:text-[9rem] leading-none">{n}</span>
        <h3 className="font-display mt-4 text-3xl md:text-5xl leading-[1.05]">{title}</h3>
        <p className="mt-5 max-w-md text-base text-paper/70 md:text-lg">{copy}</p>
      </div>
      <div className="glass relative rounded-[28px] p-5 md:p-8">{children}</div>
    </div>
  )
}

function useStep(p: MotionValue<number>, steps: number) {
  const [s, setS] = useState(0)
  useMotionValueEvent(p, 'change', (v) => setS(Math.min(steps, Math.floor(v * (steps + 0.999)))))
  return s
}

function Admissions({ p }: { p: MotionValue<number> }) {
  const s = useStep(p, 6)
  const docs = [
    { k: 'Class 12 mark sheet', at: 1 },
    { k: 'Photo', at: 2 },
    { k: 'Identity document', at: 3 },
    { k: 'Transfer certificate', at: 4, returned: true },
  ]
  return (
    <div>
      <div className="flex items-center justify-between">
        <div>
          <p className="font-mono text-[11px] tracking-widest text-mute">APP-2026-0187</p>
          <p className="font-display text-2xl">Riya Verma</p>
        </div>
        <motion.span
          key={s >= 6 ? 'e' : 'r'}
          initial={{ scale: 0.6, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          className={`rounded-full px-3 py-1 font-mono text-[11px] uppercase tracking-widest ${s >= 6 ? 'bg-leaf text-ink' : 'bg-ink-3 text-paper/70'}`}
        >
          {s >= 6 ? 'eligible' : 'in review'}
        </motion.span>
      </div>
      <div className="mt-6 space-y-2.5">
        {docs.map((d) => {
          const state = s < d.at ? 'uploaded' : d.returned ? (s >= 5 ? 'verified' : 'returned') : 'verified'
          return (
            <motion.div layout key={d.k} className="flex items-center gap-3 rounded-2xl border hairline bg-ink/40 px-4 py-3">
              <FileText size={16} className="text-mute" />
              <span className="flex-1 text-sm">{d.k}</span>
              <motion.span
                key={state}
                initial={{ y: 10, opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                className={`flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wider ${state === 'verified' ? 'text-leaf' : state === 'returned' ? 'text-coral' : 'text-mute'}`}
              >
                {state === 'verified' ? <Check size={13} /> : state === 'returned' ? <RotateCcw size={13} /> : null}
                {state}
              </motion.span>
            </motion.div>
          )
        })}
      </div>
      <motion.div
        animate={{ opacity: s >= 1 ? 1 : 0.2 }}
        className="mt-5 flex items-center gap-3 rounded-2xl border border-lilac/30 bg-lilac/10 px-4 py-3 text-sm"
      >
        <Sparkles size={16} className="text-lilac" />
        <span className="text-paper/80">AI read the mark sheet: </span>
        <span className="font-mono">Riya Verma · 71.4%</span>
        <span className="ml-auto font-mono text-[10px] uppercase tracking-widest text-lilac">suggestion</span>
      </motion.div>
      <div className="mt-5">
        <div className="flex justify-between font-mono text-[11px] text-mute">
          <span>Rule · Class 12 ≥ 50%</span>
          <span>71.4%</span>
        </div>
        <div className="relative mt-2 h-2 rounded-full bg-ink-3">
          <div className="absolute inset-y-[-4px] left-1/2 w-px bg-paper/40" />
          <motion.div className="h-full rounded-full bg-gradient-to-r from-teal to-leaf" animate={{ width: s >= 6 ? '71.4%' : '0%' }} transition={{ duration: 1, ease: [0.16, 1, 0.3, 1] }} />
        </div>
      </div>
    </div>
  )
}

function Payment({ p }: { p: MotionValue<number> }) {
  const s = useStep(p, 5)
  const parts = ['amount', 'reference', 'nameScore', 'date'] as const
  const colors = { amount: '#7EE081', reference: '#3DDBD9', nameScore: '#FFB020', date: '#B79CFF' }
  return (
    <div>
      <div className="rounded-2xl border hairline bg-ink/50 p-4 font-mono text-xs">
        <div className="flex justify-between text-mute">
          <span>10 DEC 2026 · UPI</span>
          <span>REF 634412098871</span>
        </div>
        <div className="mt-2 flex items-baseline justify-between">
          <span className="text-paper">UPI-SANJAY K VERMA-COLLEGE FEE</span>
          <span className="font-display text-2xl text-leaf">₹28,600</span>
        </div>
      </div>
      <div className="mt-5 space-y-4">
        {PAYMENT_CANDIDATES.map((c, i) => {
          const total = c.amount + c.reference + c.nameScore + c.date
          return (
            <div key={c.name}>
              <div className="flex items-baseline justify-between text-sm">
                <span>
                  {c.name} <span className="text-mute">· guardian {c.guardian}</span>
                </span>
                <span className="font-mono tabular-nums">{s >= 4 ? total : '··'}</span>
              </div>
              <div className="relative mt-1.5 flex h-3 overflow-hidden rounded-full bg-ink-3">
                {parts.map((k, j) => (
                  <motion.div
                    key={k}
                    style={{ backgroundColor: colors[k] }}
                    animate={{ width: s > j ? `${c[k]}%` : '0%' }}
                    transition={{ duration: 0.7, delay: i * 0.08, ease: [0.16, 1, 0.3, 1] }}
                  />
                ))}
                <div className="absolute inset-y-0 left-[90%] w-[2px] bg-coral" />
              </div>
            </div>
          )
        })}
      </div>
      <div className="mt-4 flex flex-wrap gap-3 font-mono text-[10px] uppercase tracking-widest text-mute">
        {parts.map((k) => (
          <span key={k} className="flex items-center gap-1.5">
            <i className="h-2 w-2 rounded-full" style={{ background: colors[k] }} />
            {k === 'nameScore' ? 'name' : k}
          </span>
        ))}
        <span className="flex items-center gap-1.5 text-coral">
          <i className="h-2 w-[2px] bg-coral" />
          auto-match at 90
        </span>
      </div>
      <motion.div
        animate={{ opacity: s >= 5 ? 1 : 0, y: s >= 5 ? 0 : 12 }}
        className="mt-5 flex items-center justify-between rounded-2xl bg-leaf px-4 py-3 text-ink"
      >
        <span className="text-sm font-medium">Farida approved at 11:40 · last 4 digits agree</span>
        <span className="font-mono text-xs">RCT-2026-1129</span>
      </motion.div>
    </div>
  )
}

function Timetable({ p }: { p: MotionValue<number> }) {
  const s = useStep(p, 4)
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']
  const slots = ['09', '10', '11', '12', '14', '15']
  // base meetings: [day, slot, label, hue]
  const base: [number, number, string, string][] = [
    [0, 0, 'Py A', '#3DDBD9'],
    [0, 2, 'DB A', '#8EC5FF'],
    [1, 0, 'Math B', '#FFD166'],
    [1, 1, 'DB A · Kulkarni', '#8EC5FF'],
    [2, 3, 'Web A', '#F78FB3'],
    [3, 1, 'Guest', '#8F93A3'],
    [3, 4, 'Py B', '#3DDBD9'],
    [4, 0, 'Comm', '#FF8A5B'],
    [4, 2, 'Web B', '#F78FB3'],
  ]
  const conflict = s >= 1 && s < 3
  return (
    <div>
      <div className="mb-3 flex items-center justify-between">
        <span className="font-mono text-[11px] uppercase tracking-widest text-mute">DCA · January 2027 · v{s >= 3 ? 4 : 3}</span>
        <motion.span
          key={conflict ? 'c' : s >= 3 ? 'ok' : 'd'}
          initial={{ scale: 0.7, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          className={`rounded-full px-3 py-1 font-mono text-[11px] uppercase tracking-widest ${conflict ? 'bg-coral text-ink' : s >= 3 ? 'bg-leaf text-ink' : 'bg-ink-3 text-paper/60'}`}
        >
          {conflict ? '2 hard conflicts' : s >= 3 ? '0 conflicts · 2 changed' : 'draft'}
        </motion.span>
      </div>
      <div className="grid grid-cols-[32px_repeat(5,1fr)] gap-1.5 text-[10px] md:text-[11px]">
        <span />
        {days.map((d) => (
          <span key={d} className="pb-1 text-center font-mono uppercase tracking-widest text-mute">
            {d}
          </span>
        ))}
        {slots.map((sl, si) => (
          <Row key={sl} label={sl}>
            {days.map((_, di) => {
              const m = base.find(([d, x]) => d === di && x === si)
              const isLab = di === 1 && si === 1
              const isB1 = di === 1 && si === 4 && s >= 3
              const isB2 = di === 2 && si === 1 && s >= 3
              return (
                <div key={di} className="relative h-9 rounded-lg border hairline bg-ink/40 md:h-11">
                  {m && (
                    <div className="absolute inset-0.5 flex items-center justify-center rounded-md px-1 text-center leading-tight text-ink" style={{ background: m[3] }}>
                      {m[2]}
                    </div>
                  )}
                  {isLab && s < 3 && s >= 1 && (
                    <motion.div
                      initial={{ scale: 0.3, opacity: 0 }}
                      animate={{ scale: [1, 1.08, 1], opacity: 1 }}
                      transition={{ scale: { repeat: Infinity, duration: 1.1 } }}
                      className="absolute -inset-1 z-10 flex items-center justify-center gap-1 rounded-lg border-2 border-coral bg-coral/25 font-semibold text-coral backdrop-blur"
                    >
                      <AlertTriangle size={12} /> Lab B
                    </motion.div>
                  )}
                  {(isB1 || isB2) && (
                    <motion.div
                      layoutId={isB1 ? 'b1' : 'b2'}
                      initial={{ scale: 0, rotate: -20 }}
                      animate={{ scale: 1, rotate: 0 }}
                      transition={{ type: 'spring', stiffness: 260, damping: 16, delay: isB2 ? 0.15 : 0 }}
                      className="absolute inset-0.5 flex items-center justify-center rounded-md bg-lilac px-1 text-center font-semibold leading-tight text-ink"
                    >
                      {isB1 ? 'Lab B1 · 17' : 'Lab B2 · 17'}
                    </motion.div>
                  )}
                </div>
              )
            })}
          </Row>
        ))}
      </div>
      <div className="mt-4 grid gap-2 font-mono text-[11px]">
        {[
          { t: 'ROOM_CAPACITY · Lab 2 · 34 needed, 30 seats', show: s >= 1, bad: s < 3 },
          { t: 'TEACHER_CLASH · Dr. Kulkarni · Tue 10:00', show: s >= 2, bad: s < 3 },
          { t: 'B1 → Kulkarni (18 h) · B2 → Arjun Rao (16 h)', show: s >= 3, bad: false },
        ].map(
          (r) =>
            r.show && (
              <motion.div
                key={r.t}
                initial={{ x: -20, opacity: 0 }}
                animate={{ x: 0, opacity: 1 }}
                className={`flex items-center gap-2 rounded-xl px-3 py-2 ${r.bad ? 'bg-coral/10 text-coral' : 'bg-leaf/10 text-leaf'}`}
              >
                {r.bad ? <AlertTriangle size={12} /> : <Check size={12} />}
                <span>{r.t}</span>
                {!r.bad && r.t.includes('_') && <span className="ml-auto opacity-70">resolved</span>}
              </motion.div>
            ),
        )}
      </div>
    </div>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <span className="flex items-center font-mono text-mute">{label}</span>
      {children}
    </>
  )
}
