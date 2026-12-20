import { AnimatePresence, motion, useMotionValue, useTransform, animate } from 'motion/react'
import { useState } from 'react'
import { ArrowUpRight, Check, Undo2, Clock, GripVertical } from 'lucide-react'
import { CountUp } from '../components/fx/CountUp'
import { APPROVALS, PIPELINE, STUCK } from '../lib/mock'
import { useSession } from '../lib/session'

/** CI-S1 — Registrar's campus overview: where the institution is stuck today. */
export default function Overview() {
  const { session } = useSession()
  const hour = new Date().getHours()
  const greet = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'
  return (
    <div className="mx-auto max-w-[1400px] px-5 py-8 md:px-8 md:py-10">
      <div className="flex flex-col justify-between gap-6 md:flex-row md:items-end">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.3em] text-mute">January 2027 intake · DCA</p>
          <h1 className="font-display mt-3 text-4xl leading-none md:text-6xl">
            {greet}, <span className="italic text-marigold">{session?.role.person.startsWith('Dr.') ? 'Dr. ' + session.role.person.split(' ').slice(-1)[0] : session?.role.person.split(' ')[0]}</span>.
          </h1>
          <p className="mt-3 text-paper/60">
            <CountUp to={5} /> things are stuck and <CountUp to={APPROVALS.length} /> wait for your approval.
          </p>
        </div>
        <div className="no-scrollbar -mx-5 flex gap-2 overflow-x-auto px-5 md:mx-0 md:px-0">
          {['All intakes', 'All departments', 'Older than 2 days'].map((f, i) => (
            <motion.button key={f} initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2 + i * 0.05 }} className="shrink-0 whitespace-nowrap rounded-full border hairline px-4 py-2 text-xs text-paper/70 transition-colors hover:border-paper/40 hover:text-paper">
              {f}
            </motion.button>
          ))}
        </div>
      </div>

      <Pipeline />

      <div className="mt-6 grid gap-6 lg:grid-cols-[1.35fr_1fr]">
        <Stuck />
        <Approvals />
      </div>

      <div className="mt-6 grid gap-6 md:grid-cols-3">
        <SeatGauge />
        <Collection />
        <Unmatched />
      </div>
    </div>
  )
}

function Card({ title, right, children, className = '', delay = 0 }: { title: string; right?: React.ReactNode; children: React.ReactNode; className?: string; delay?: number }) {
  return (
    <motion.section initial={{ opacity: 0, y: 30 }} animate={{ opacity: 1, y: 0 }} transition={{ delay, duration: 0.7, ease: [0.16, 1, 0.3, 1] }} className={`min-w-0 rounded-[28px] border hairline bg-ink-2/70 p-5 md:p-6 ${className}`}>
      <div className="mb-5 flex items-center justify-between">
        <h2 className="font-mono text-[11px] uppercase tracking-[0.25em] text-mute">{title}</h2>
        {right}
      </div>
      {children}
    </motion.section>
  )
}

/** Admission pipeline as a river: particles flow between stage bubbles. */
function Pipeline() {
  const [open, setOpen] = useState<string | null>(null)
  const max = Math.max(...PIPELINE.map((p) => p.count))
  return (
    <Card title="Admission pipeline" right={<span className="font-mono text-[11px] text-mute">click a stage</span>} className="mt-8" delay={0.1}>
      <div className="relative">
        <svg className="absolute inset-0 h-full w-full" preserveAspectRatio="none" viewBox="0 0 1000 200" aria-hidden>
          {PIPELINE.slice(0, -1).map((p, i) => {
            const x1 = 100 + i * 200
            const x2 = x1 + 200
            const d = `M${x1},100 C${x1 + 80},${i % 2 ? 40 : 160} ${x2 - 80},${i % 2 ? 160 : 40} ${x2},100`
            return (
              <g key={p.stage}>
                <motion.path d={d} fill="none" stroke={`url(#g${i})`} strokeWidth="2" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ delay: 0.4 + i * 0.15, duration: 1 }} />
                <defs>
                  <linearGradient id={`g${i}`}>
                    <stop offset="0" stopColor={p.hue} />
                    <stop offset="1" stopColor={PIPELINE[i + 1].hue} />
                  </linearGradient>
                </defs>
                {Array.from({ length: 4 }).map((_, k) => (
                  <circle key={k} r="4" fill={PIPELINE[i + 1].hue}>
                    <animateMotion dur={`${2.4 + i * 0.3}s`} begin={`${k * 0.6 + i * 0.2}s`} repeatCount="indefinite" path={d} />
                  </circle>
                ))}
              </g>
            )
          })}
        </svg>
        <div className="relative grid h-[200px] grid-cols-5">
          {PIPELINE.map((p, i) => {
            const size = 64 + (p.count / max) * 60
            return (
              <div key={p.stage} className="flex items-center justify-center">
                <motion.button
                  data-cursor="Open"
                  onClick={() => setOpen(open === p.stage ? null : p.stage)}
                  initial={{ scale: 0 }}
                  animate={{ scale: 1 }}
                  whileHover={{ scale: 1.1 }}
                  whileTap={{ scale: 0.95 }}
                  transition={{ type: 'spring', stiffness: 260, damping: 14, delay: 0.3 + i * 0.1 }}
                  className="relative flex flex-col items-center justify-center rounded-full border-2 bg-ink"
                  style={{ width: `min(${size}px, 16vw)`, aspectRatio: '1', borderColor: p.hue, boxShadow: open === p.stage ? `0 0 50px ${p.hue}88` : `0 0 24px ${p.hue}33` }}
                >
                  <span className="font-display text-lg sm:text-2xl md:text-3xl" style={{ color: p.hue }}>
                    <CountUp to={p.count} />
                  </span>
                </motion.button>
              </div>
            )
          })}
        </div>
        <div className="relative grid grid-cols-5 text-center">
          {PIPELINE.map((p) => (
            <span key={p.stage} className="font-mono text-[10px] uppercase tracking-widest text-mute md:text-[11px]">
              {p.stage}
            </span>
          ))}
        </div>
      </div>
      <AnimatePresence>
        {open && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <div className="mt-5 grid gap-2 border-t hairline pt-5 sm:grid-cols-3">
              {['Riya Verma', 'Arnav Shukla', 'Kavita Jain', 'Deepak M.', 'Sana Qureshi', 'Rahul Verma'].map((n, i) => (
                <motion.div key={n} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.04 }} className="flex items-center justify-between rounded-2xl bg-ink/60 px-4 py-3 text-sm">
                  <span>{n}</span>
                  <span className="font-mono text-[10px] text-mute">{open} · {i + 1}d</span>
                </motion.div>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </Card>
  )
}

function Stuck() {
  const max = Math.max(...STUCK.map((s) => s.days))
  return (
    <Card title="Stuck today" right={<span className="rounded-full bg-coral/15 px-2.5 py-1 font-mono text-[10px] text-coral">{STUCK.length} items</span>} delay={0.2}>
      <ul className="space-y-2">
        {STUCK.map((s, i) => (
          <motion.li key={s.id} initial={{ opacity: 0, x: -24 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.3 + i * 0.07, ease: [0.16, 1, 0.3, 1], duration: 0.6 }} className="group relative overflow-hidden rounded-2xl border hairline bg-ink/50 px-4 py-3.5 transition-colors hover:bg-ink" data-cursor="Open">
            <motion.div className="absolute inset-y-0 left-0 bg-coral/[0.07]" initial={{ width: 0 }} animate={{ width: `${(s.days / max) * 100}%` }} transition={{ delay: 0.6 + i * 0.07, duration: 1, ease: [0.16, 1, 0.3, 1] }} />
            <div className="relative flex items-center gap-4">
              <span className="flex w-12 flex-col items-center">
                <span className="font-display text-2xl leading-none">{s.days}</span>
                <span className="font-mono text-[9px] uppercase tracking-widest text-mute">days</span>
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">
                  <span className="font-mono text-mute">{s.id}</span> · {s.who}
                </p>
                <p className="truncate text-sm text-paper/60">{s.next}</p>
              </div>
              <span className="hidden text-right sm:block">
                <span className="block text-xs">{s.office}</span>
                <span className="block font-mono text-[10px] text-mute">{s.owner}</span>
              </span>
              <ArrowUpRight size={18} className="-translate-x-2 text-mute opacity-0 transition-all duration-300 group-hover:translate-x-0 group-hover:text-marigold group-hover:opacity-100" />
            </div>
          </motion.li>
        ))}
      </ul>
    </Card>
  )
}

/** Swipe right to approve, left to send back. Buttons do the same. */
function Approvals() {
  const [items, setItems] = useState(APPROVALS)
  const [done, setDone] = useState<{ title: string; ok: boolean } | null>(null)
  const decide = (id: string, ok: boolean) => {
    const it = items.find((i) => i.id === id)!
    setItems((l) => l.filter((i) => i.id !== id))
    setDone({ title: it.title, ok })
    setTimeout(() => setDone(null), 2400)
  }
  return (
    <Card title="Waiting for you" right={<span className="font-mono text-[10px] text-mute">swipe → approve · ← return</span>} delay={0.3}>
      <div className="relative space-y-3">
        <AnimatePresence mode="popLayout">
          {items.map((a, i) => (
            <SwipeCard key={a.id} a={a} i={i} onDecide={(ok) => decide(a.id, ok)} />
          ))}
        </AnimatePresence>
        {items.length === 0 && (
          <motion.div initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} className="flex flex-col items-center py-12 text-center">
            <motion.span animate={{ rotate: [0, 10, -10, 0] }} transition={{ repeat: Infinity, duration: 2 }} className="text-4xl">
              ✦
            </motion.span>
            <p className="font-display mt-3 text-2xl">Inbox zero.</p>
            <p className="text-sm text-mute">Nothing waits for your approval.</p>
          </motion.div>
        )}
        <AnimatePresence>
          {done && (
            <motion.div initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -10, opacity: 0 }} className={`absolute inset-x-0 -bottom-2 z-10 mx-auto w-fit rounded-full px-4 py-2 text-sm text-ink ${done.ok ? 'bg-leaf' : 'bg-marigold'}`}>
              {done.ok ? 'Approved' : 'Returned'} · {done.title}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </Card>
  )
}

function SwipeCard({ a, i, onDecide }: { a: (typeof APPROVALS)[number]; i: number; onDecide: (ok: boolean) => void }) {
  const x = useMotionValue(0)
  const rotate = useTransform(x, [-200, 200], [-8, 8])
  const okOpacity = useTransform(x, [20, 120], [0, 1])
  const noOpacity = useTransform(x, [-120, -20], [1, 0])
  const bg = useTransform(x, [-160, 0, 160], ['rgba(255,176,32,0.18)', 'rgba(10,11,16,0.5)', 'rgba(126,224,129,0.18)'])
  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 20, scale: 0.95 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, x: x.get() >= 0 ? 400 : -400, rotate: x.get() >= 0 ? 12 : -12, transition: { duration: 0.35 } }}
      transition={{ delay: 0.4 + i * 0.08, type: 'spring', stiffness: 260, damping: 24 }}
      className="relative"
    >
      <motion.div style={{ opacity: okOpacity }} className="absolute inset-y-0 left-4 flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-leaf">
        <Check size={16} /> Approve
      </motion.div>
      <motion.div style={{ opacity: noOpacity }} className="absolute inset-y-0 right-4 flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-marigold">
        Return <Undo2 size={16} />
      </motion.div>
      <motion.div
        drag="x"
        dragConstraints={{ left: 0, right: 0 }}
        dragElastic={0.7}
        style={{ x, rotate, backgroundColor: bg }}
        onDragEnd={(_, info) => {
          if (info.offset.x > 120) onDecide(true)
          else if (info.offset.x < -120) onDecide(false)
          else animate(x, 0, { type: 'spring', stiffness: 400, damping: 30 })
        }}
        data-cursor="Drag"
        className="relative flex cursor-grab items-center gap-3 rounded-2xl border hairline px-4 py-3.5 active:cursor-grabbing"
      >
        <GripVertical size={16} className="text-mute" />
        <span className="rounded-lg px-2 py-0.5 font-mono text-[10px] uppercase tracking-widest text-ink" style={{ background: a.hue }}>
          {a.kind}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm">{a.title}</p>
          <p className="truncate text-xs text-mute">{a.detail}</p>
        </div>
        <div className="flex gap-1.5">
          <button onClick={() => onDecide(false)} className="flex h-8 w-8 items-center justify-center rounded-full border hairline text-mute transition-colors hover:border-marigold hover:text-marigold" aria-label="Return">
            <Undo2 size={14} />
          </button>
          <button onClick={() => onDecide(true)} className="flex h-8 w-8 items-center justify-center rounded-full bg-leaf text-ink transition-transform hover:scale-110" aria-label="Approve">
            <Check size={14} />
          </button>
        </div>
      </motion.div>
    </motion.div>
  )
}

/** Free seats = capacity − enrolled − active holds (PRD CI-M1 G). */
function SeatGauge() {
  const cap = 40
  const enrolled = 33
  const holds = 4
  const free = cap - enrolled - holds
  const C = 2 * Math.PI * 70
  const seg = (n: number) => (n / cap) * C
  return (
    <Card title="Section B seats" delay={0.4}>
      <div className="flex items-center gap-6">
        <svg viewBox="0 0 180 180" className="h-40 w-40 -rotate-90">
          <circle cx="90" cy="90" r="70" fill="none" stroke="#1A1D28" strokeWidth="16" />
          <motion.circle cx="90" cy="90" r="70" fill="none" stroke="#7EE081" strokeWidth="16" strokeLinecap="round" initial={{ strokeDasharray: `0 ${C}` }} animate={{ strokeDasharray: `${seg(enrolled)} ${C}` }} transition={{ duration: 1.4, delay: 0.5, ease: [0.16, 1, 0.3, 1] }} />
          <motion.circle cx="90" cy="90" r="70" fill="none" stroke="#FFB020" strokeWidth="16" initial={{ strokeDasharray: `0 ${C}`, strokeDashoffset: -seg(enrolled) }} animate={{ strokeDasharray: `${seg(holds)} ${C}` }} transition={{ duration: 0.8, delay: 1.6 }} />
        </svg>
        <div>
          <p className="font-display text-6xl leading-none">
            <CountUp to={free} />
          </p>
          <p className="text-sm text-paper/60">seats free</p>
          <div className="mt-4 space-y-1 font-mono text-[11px]">
            <p className="text-leaf">● {enrolled} enrolled</p>
            <p className="text-marigold">● {holds} seat holds</p>
            <p className="text-mute">● {cap} capacity</p>
          </div>
        </div>
      </div>
    </Card>
  )
}

function Collection() {
  const pts = [12, 18, 15, 26, 31, 28, 39, 44, 41, 52, 58, 64]
  const max = 70
  const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${(i / (pts.length - 1)) * 300},${100 - (p / max) * 100}`).join(' ')
  return (
    <Card title="Fees collected · this term" delay={0.5}>
      <p className="font-display text-5xl leading-none">
        ₹<CountUp to={64.2} format={(n) => n.toFixed(1)} />
        <span className="ml-1 text-2xl text-mute">lakh</span>
      </p>
      <svg viewBox="0 0 300 110" className="mt-5 w-full overflow-visible">
        <defs>
          <linearGradient id="fill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="#7EE081" stopOpacity="0.35" />
            <stop offset="1" stopColor="#7EE081" stopOpacity="0" />
          </linearGradient>
        </defs>
        <motion.path d={`${d} L300,110 L0,110 Z`} fill="url(#fill)" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 1.6 }} />
        <motion.path d={d} fill="none" stroke="#7EE081" strokeWidth="2.5" strokeLinecap="round" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 1.6, delay: 0.5, ease: 'easeInOut' }} />
        <motion.circle cx="300" cy={100 - (64 / max) * 100} r="5" fill="#7EE081" initial={{ scale: 0 }} animate={{ scale: [0, 1.6, 1] }} transition={{ delay: 2.1 }} />
      </svg>
    </Card>
  )
}

function Unmatched() {
  const buckets = [
    { l: '0–2 days', v: 1.9, hue: '#7EE081' },
    { l: '3–7 days', v: 2.6, hue: '#FFB020' },
    { l: '8–30 days', v: 1.4, hue: '#FF8A5B' },
    { l: '30+ days', v: 0.5, hue: '#FF5D5D' },
  ]
  const max = 2.6
  return (
    <Card title="Unmatched money by age" right={<Clock size={14} className="text-mute" />} delay={0.6}>
      <p className="font-display text-5xl leading-none">
        ₹<CountUp to={6.4} format={(n) => n.toFixed(1)} />
        <span className="ml-1 text-2xl text-mute">lakh</span>
      </p>
      <div className="mt-5 space-y-2.5">
        {buckets.map((b, i) => (
          <div key={b.l} className="flex items-center gap-3">
            <span className="w-20 font-mono text-[10px] uppercase tracking-wider text-mute">{b.l}</span>
            <div className="h-3 flex-1 overflow-hidden rounded-full bg-ink-3">
              <motion.div className="h-full rounded-full" style={{ background: b.hue }} initial={{ width: 0 }} animate={{ width: `${(b.v / max) * 100}%` }} transition={{ delay: 0.7 + i * 0.1, duration: 1, ease: [0.16, 1, 0.3, 1] }} />
            </div>
            <span className="w-10 text-right font-mono text-xs">{b.v}</span>
          </div>
        ))}
      </div>
    </Card>
  )
}
