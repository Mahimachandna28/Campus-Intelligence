import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { AlertTriangle, IndianRupee } from 'lucide-react'
import { api } from '../../lib/api'
import { useSession } from '../../lib/session'
import { CountUp } from '../../components/fx/CountUp'
import { FeesTab } from './FeesTab'
import { KINDS, type Summary } from './kinds'
import { RecordsTab } from './RecordsTab'

const GROUPS = [
  { title: 'Programmes', paths: ['programmes', 'intakes', 'sections'] },
  { title: 'Spaces & time', paths: ['rooms', 'time-slots'] },
  { title: 'Teaching', paths: ['courses', 'teachers', 'teacher-qualifications', 'teacher-unavailability'] },
  { title: 'Rules', paths: ['eligibility-rules', 'scholarship-rules'] },
]

/**
 * Setup (PRD §5.1, CI-S8): the master data every module stands on, entered by
 * form or CSV. Each kind is a tile; its count runs up as the screen opens.
 */
export default function SetupPage() {
  const { can } = useSession()
  const [kinds, setKinds] = useState<Summary[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState('programmes')
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'bad' } | null>(null)
  const fees = can('fee_plan.read')

  useEffect(() => {
    if (!can('masters.read')) {
      setKinds([])
      if (fees) setTab('fees')
      return
    }
    api<{ items: Summary[] }>('/masters')
      .then((r) => setKinds(r.items))
      .catch((e) => setError((e as Error).message))
  }, [can, fees])

  const flash = (text: string, tone: 'ok' | 'bad' = 'ok') => {
    setToast({ text, tone })
    setTimeout(() => setToast(null), 3400)
  }
  const bump = (path: string, n: number) => setKinds((ks) => ks && ks.map((k) => (k.path === path ? { ...k, count: k.count + n } : k)))
  const current = kinds?.find((k) => k.path === tab)

  return (
    <div className="mx-auto max-w-[1240px] px-5 py-8 md:px-8 md:py-10">
      <p className="font-mono text-[11px] uppercase tracking-[0.3em] text-mute">Setup · Master data</p>
      <h1 className="font-display mt-3 text-4xl leading-none md:text-6xl">
        The ground <span className="italic text-teal">everything</span> stands on
      </h1>
      <p className="mt-3 max-w-2xl text-paper/60">Programmes, rooms, teachers, courses, the week, fees and rules — by form or by CSV. Every change is checked and kept in the history.</p>

      {error && (
        <p className="mt-6 flex items-center gap-2 text-coral">
          <AlertTriangle size={16} /> {error}
        </p>
      )}

      {/* Tiles, grouped. The selected one carries a moving outline. */}
      <div className="mt-8 grid gap-5 md:grid-cols-2 xl:grid-cols-4">
        {GROUPS.map((g, gi) => {
          const items = (kinds ?? []).filter((k) => g.paths.includes(k.path))
          if (kinds && !items.length) return null
          return (
            <div key={g.title}>
              <p className="mb-2 font-mono text-[10px] uppercase tracking-[0.3em] text-mute">{g.title}</p>
              <div className="grid grid-cols-2 gap-2">
                {kinds === null
                  ? g.paths.map((p) => <div key={p} className="h-[84px] animate-pulse rounded-2xl bg-paper/[0.04]" />)
                  : items.map((k, i) => (
                      <Tile key={k.path} k={k} active={tab === k.path} delay={gi * 0.08 + i * 0.05} onClick={() => setTab(k.path)} />
                    ))}
              </div>
            </div>
          )
        })}
      </div>
      {fees && (
        <motion.button
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.35 }}
          onClick={() => setTab('fees')}
          className="relative mt-3 flex w-full items-center gap-4 overflow-hidden rounded-2xl border hairline bg-ink-2/60 px-5 py-4 text-left"
        >
          {tab === 'fees' && <motion.span layoutId="setup-tile" className="absolute inset-0 rounded-2xl border-2 border-marigold" transition={{ type: 'spring', stiffness: 380, damping: 32 }} />}
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-marigold/15 text-marigold">
            <IndianRupee size={18} />
          </span>
          <span>
            <span className="block text-sm">Fee structures</span>
            <span className="block text-xs text-mute">Build with a live plan · prepared by accounts, approved by the finance head</span>
          </span>
        </motion.button>
      )}

      <AnimatePresence mode="wait">
        <motion.section key={tab} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} transition={{ duration: 0.25 }} className="mt-10">
          {tab === 'fees' ? (
            <>
              <Heading title="Fee structures" blurb="Amounts in whole rupees. A deposit is refundable and kept apart from income." hue="#FFB020" />
              <FeesTab flash={flash} />
            </>
          ) : (
            current && (
              <>
                <Heading title={current.label} blurb={KINDS[current.path].blurb} hue={KINDS[current.path].hue} />
                <RecordsTab s={current} onCount={(n) => bump(current.path, n)} flash={flash} />
              </>
            )
          )}
        </motion.section>
      </AnimatePresence>

      <AnimatePresence>
        {toast && (
          <motion.div initial={{ y: 30, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 20, opacity: 0 }} role="status" className={`fixed bottom-24 left-1/2 z-[70] -translate-x-1/2 rounded-full px-5 py-2.5 text-sm text-ink md:bottom-8 ${toast.tone === 'ok' ? 'bg-leaf' : 'bg-coral'}`}>
            {toast.text}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

function Heading({ title, blurb, hue }: { title: string; blurb: string; hue: string }) {
  return (
    <div className="mb-5 flex items-end gap-4">
      <motion.span initial={{ scaleY: 0 }} animate={{ scaleY: 1 }} className="h-12 w-1 origin-bottom rounded-full" style={{ background: hue }} />
      <div>
        <h2 className="font-display text-3xl leading-none">{title}</h2>
        <p className="mt-1.5 text-sm text-paper/55">{blurb}</p>
      </div>
    </div>
  )
}

function Tile({ k, active, delay, onClick }: { k: Summary; active: boolean; delay: number; onClick: () => void }) {
  const hue = KINDS[k.path]?.hue ?? '#8F93A3'
  return (
    <motion.button
      initial={{ opacity: 0, y: 14, rotateX: -20 }}
      animate={{ opacity: 1, y: 0, rotateX: 0 }}
      transition={{ delay, type: 'spring', stiffness: 260, damping: 22 }}
      whileHover={{ y: -3 }}
      whileTap={{ scale: 0.97 }}
      onClick={onClick}
      className="group relative flex h-[84px] flex-col justify-between overflow-hidden rounded-2xl border hairline bg-ink-2/60 p-3 text-left"
    >
      {active && <motion.span layoutId="setup-tile" className="absolute inset-0 rounded-2xl border-2" style={{ borderColor: hue }} transition={{ type: 'spring', stiffness: 380, damping: 32 }} />}
      <span className="absolute -bottom-8 -right-8 h-20 w-20 rounded-full opacity-0 blur-2xl transition-opacity duration-500 group-hover:opacity-60" style={{ background: hue }} />
      <span className="relative truncate text-xs text-paper/70">{k.label}</span>
      <span className="relative flex items-baseline gap-1.5">
        <CountUp to={k.count} className="font-display text-3xl leading-none" />
        {k.approval && <span className="font-mono text-[9px] uppercase tracking-widest text-mute">rules</span>}
      </span>
    </motion.button>
  )
}
