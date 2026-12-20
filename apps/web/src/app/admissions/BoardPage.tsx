import { AnimatePresence, LayoutGroup, motion } from 'motion/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, Clock, Download, Inbox, Search, UserRound, X } from 'lucide-react'
import { api } from '../../lib/api'
import { useSession } from '../../lib/session'
import { CountUp } from '../../components/fx/CountUp'
import { COLUMNS, STATUS_LABEL, type Card, type Status } from './types'
import { EnquiriesPanel } from './EnquiriesPanel'

type Page = { items: Card[]; next_cursor: string | null }

/** Every application on the board, all pages (an intake has a few hundred at most). */
async function loadAll(signal?: AbortSignal) {
  const out: Card[] = []
  let cursor: string | null = null
  do {
    const q: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''
    const p: Page = await api<Page>(`/applications?page_size=100${q}`, { signal })
    out.push(...p.items)
    cursor = p.next_cursor
  } while (cursor)
  return out
}

const OWNER = [
  { id: 'all', label: 'Everyone' },
  { id: 'me', label: 'Mine' },
  { id: 'none', label: 'Nobody' },
] as const

/**
 * Admissions board (PRD CI-S9). Five columns from New to Enrolled; a card
 * shows who, how long they have waited and the one thing to do next. When a
 * status changes the card glides to its new column.
 */
export default function BoardPage() {
  const { session, can } = useSession()
  const [cards, setCards] = useState<Card[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [owner, setOwner] = useState<(typeof OWNER)[number]['id']>('all')
  const [stale, setStale] = useState(false)
  const [closed, setClosed] = useState(false)
  const [enquiries, setEnquiries] = useState(false)
  const [moved, setMoved] = useState<Set<string>>(new Set())
  const previous = useRef<Map<string, Status>>(new Map())

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const all = await loadAll(signal)
      // Cards whose status changed since the last look get a short glow.
      const changed = new Set(all.filter((c) => previous.current.has(c.id) && previous.current.get(c.id) !== c.status).map((c) => c.id))
      previous.current = new Map(all.map((c) => [c.id, c.status]))
      if (changed.size) {
        setMoved(changed)
        setTimeout(() => setMoved(new Set()), 2600)
      }
      setCards(all)
      setError(null)
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message)
    }
  }, [])

  useEffect(() => {
    const ac = new AbortController()
    refresh(ac.signal)
    const t = setInterval(() => refresh(), 20_000)
    return () => {
      ac.abort()
      clearInterval(t)
    }
  }, [refresh])

  const me = session?.me.user.id
  const shown = useMemo(() => {
    if (!cards) return []
    const needle = q.trim().toLowerCase()
    return cards.filter(
      (c) =>
        (!needle || c.full_name.toLowerCase().includes(needle) || c.application_no.toLowerCase().includes(needle)) &&
        (owner === 'all' || (owner === 'me' ? c.owner_id === me : c.owner_id === null)) &&
        (!stale || c.waiting_days > 3),
    )
  }, [cards, q, owner, stale, me])

  const closedCards = shown.filter((c) => ['rejected', 'withdrawn', 'expired'].includes(c.status))
  const total = cards?.filter((c) => !['rejected', 'withdrawn', 'expired'].includes(c.status)).length ?? 0
  const waiting = cards?.filter((c) => c.waiting_days > 3 && !['enrolled', 'rejected', 'withdrawn', 'expired'].includes(c.status)).length ?? 0

  return (
    <div className="mx-auto max-w-[1500px] px-5 py-8 md:px-8 md:py-10">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.3em] text-mute">Admissions desk · Board</p>
          <h1 className="font-display mt-3 text-4xl leading-none md:text-6xl">
            Every applicant, <span className="italic text-teal">one thread</span>
          </h1>
          <p className="mt-3 max-w-2xl text-paper/60">From the first form to a seat in a section. Each card says what must happen next.</p>
        </div>
        <div className="flex gap-6">
          <Stat label="On the board" value={total} hue="#3DDBD9" />
          <Stat label="Waiting over 3 days" value={waiting} hue={waiting ? '#FF5D5D' : '#7EE081'} />
        </div>
      </div>

      <div className="mt-8 flex flex-wrap items-center gap-3">
        <label className="glass flex min-w-[240px] flex-1 items-center gap-2 rounded-full px-4 py-2.5 md:max-w-sm">
          <Search size={15} className="text-mute" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or application number" className="w-full bg-transparent text-sm outline-none placeholder:text-mute" aria-label="Search applications" />
          {q && (
            <button onClick={() => setQ('')} aria-label="Clear search" className="text-mute hover:text-paper">
              <X size={14} />
            </button>
          )}
        </label>
        <div className="glass flex rounded-full p-1" role="group" aria-label="Owner">
          {OWNER.map((o) => (
            <button key={o.id} onClick={() => setOwner(o.id)} className="relative rounded-full px-3.5 py-1.5 text-xs">
              {owner === o.id && <motion.span layoutId="owner-pill" className="absolute inset-0 rounded-full bg-paper" transition={{ type: 'spring', stiffness: 400, damping: 32 }} />}
              <span className={`relative ${owner === o.id ? 'text-ink' : 'text-paper/70'}`}>{o.label}</span>
            </button>
          ))}
        </div>
        <Toggle on={stale} onClick={() => setStale((s) => !s)} icon={Clock} label="Waiting > 3 days" hue="#FF5D5D" />
        <Toggle on={closed} onClick={() => setClosed((s) => !s)} icon={X} label={`Closed (${cards?.filter((c) => ['rejected', 'withdrawn', 'expired'].includes(c.status)).length ?? 0})`} hue="#8F93A3" />
        <div className="ml-auto flex gap-2">
          <a href="/api/v1/applications/export.csv" className="glass flex items-center gap-2 rounded-full px-4 py-2 text-xs text-paper/80 hover:text-paper">
            <Download size={14} /> CSV
          </a>
          <button onClick={() => setEnquiries(true)} className="flex items-center gap-2 rounded-full bg-teal px-4 py-2 text-xs font-medium text-ink">
            <Inbox size={14} /> Enquiries
          </button>
        </div>
      </div>

      {error && (
        <p className="mt-6 flex items-center gap-2 text-coral">
          <AlertTriangle size={16} /> {error}
        </p>
      )}

      <LayoutGroup>
        <div className="mt-8 flex snap-x gap-4 overflow-x-auto pb-6 md:grid md:grid-cols-5 md:overflow-visible">
          {COLUMNS.map((col, ci) => {
            const list = shown.filter((c) => col.statuses.includes(c.status))
            return (
              <motion.section
                key={col.id}
                initial={{ opacity: 0, y: 24 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: ci * 0.07, type: 'spring', stiffness: 200, damping: 24 }}
                className="w-[78vw] max-w-[320px] shrink-0 snap-start md:w-auto md:max-w-none"
                aria-label={col.title}
              >
                <header className="relative mb-3 flex items-baseline justify-between px-1">
                  <h2 className="font-display text-xl">{col.title}</h2>
                  <span className="font-mono text-sm" style={{ color: col.hue }}>
                    {cards ? <CountUp key={list.length} to={list.length} duration={0.8} /> : '·'}
                  </span>
                  <motion.span className="absolute -bottom-1.5 left-1 h-[2px] rounded-full" style={{ background: col.hue }} initial={{ width: 0 }} animate={{ width: '40%' }} transition={{ delay: 0.3 + ci * 0.08, duration: 0.8, ease: [0.16, 1, 0.3, 1] }} />
                </header>
                <div className="flex min-h-[200px] flex-col gap-2.5 rounded-3xl border hairline bg-ink-2/40 p-2.5">
                  {!cards && [0, 1, 2].map((i) => <div key={i} className="h-28 animate-pulse rounded-2xl bg-paper/[0.04]" />)}
                  <AnimatePresence mode="popLayout">
                    {list.map((c) => (
                      <BoardCard key={c.id} card={c} hue={col.hue} glow={moved.has(c.id)} />
                    ))}
                  </AnimatePresence>
                  {cards && !list.length && <p className="px-3 py-8 text-center text-xs text-mute">Nobody here{q || owner !== 'all' || stale ? ' with these filters' : ''}.</p>}
                </div>
              </motion.section>
            )
          })}
        </div>

        <AnimatePresence>
          {closed && (
            <motion.section initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} className="overflow-hidden">
              <h2 className="font-display mb-3 text-xl text-paper/70">Closed</h2>
              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                {closedCards.map((c) => (
                  <BoardCard key={c.id} card={c} hue="#8F93A3" glow={moved.has(c.id)} />
                ))}
                {!closedCards.length && <p className="text-sm text-mute">No closed applications.</p>}
              </div>
            </motion.section>
          )}
        </AnimatePresence>
      </LayoutGroup>

      <EnquiriesPanel open={enquiries} onClose={() => setEnquiries(false)} canWrite={can('application.write')} onConverted={() => refresh()} />
    </div>
  )
}

function BoardCard({ card: c, hue, glow }: { card: Card; hue: string; glow: boolean }) {
  const late = c.waiting_days > 3 && !['enrolled', 'rejected', 'withdrawn', 'expired'].includes(c.status)
  const { required, verified, returned } = c.documents
  return (
    <motion.div
      layout
      layoutId={c.id}
      initial={{ opacity: 0, scale: 0.92 }}
      animate={{ opacity: 1, scale: 1, boxShadow: glow ? `0 0 0 2px ${hue}, 0 0 40px -6px ${hue}` : '0 0 0 0px transparent' }}
      exit={{ opacity: 0, scale: 0.9 }}
      transition={{ type: 'spring', stiffness: 300, damping: 30 }}
      className="rounded-2xl"
    >
      <Link to={`/app/admissions/${c.application_no}`} className="group block rounded-2xl border hairline bg-ink-2 p-3.5 transition-colors hover:border-paper/25" data-testid="board-card">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate font-medium">{c.full_name}</p>
            <p className="font-mono text-[10px] text-mute">
              {c.application_no} · {c.programme}
            </p>
          </div>
          <span className={`flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px] ${late ? 'bg-coral/15 text-coral' : 'bg-paper/5 text-paper/60'}`} title="Days in this status">
            {late && <motion.span className="h-1.5 w-1.5 rounded-full bg-coral" animate={{ opacity: [1, 0.2, 1] }} transition={{ repeat: Infinity, duration: 1.4 }} />}
            {c.waiting_days}d
          </span>
        </div>
        <div className="mt-3 flex items-center gap-1" aria-label={`${verified} of ${required} documents verified`}>
          {Array.from({ length: required }, (_, i) => (
            <motion.span
              key={i}
              className="h-1 flex-1 rounded-full"
              initial={{ scaleX: 0 }}
              animate={{ scaleX: 1 }}
              transition={{ delay: 0.05 * i }}
              style={{ originX: 0, background: i < verified ? '#7EE081' : i < verified + returned ? '#FF5D5D' : 'color-mix(in oklab, #F2EBDD 12%, transparent)' }}
            />
          ))}
        </div>
        <p className="mt-2.5 text-[13px] leading-snug" style={{ color: returned ? '#FF8A8A' : hue }}>
          {c.next_action}
        </p>
        <div className="mt-2 flex items-center justify-between text-[11px] text-mute">
          <span className="flex items-center gap-1">
            <UserRound size={11} /> {c.owner_name ?? 'No owner'}
          </span>
          <span>{STATUS_LABEL[c.status]}</span>
        </div>
      </Link>
    </motion.div>
  )
}

function Stat({ label, value, hue }: { label: string; value: number; hue: string }) {
  return (
    <div className="text-right">
      <p className="font-display text-4xl" style={{ color: hue }}>
        <CountUp key={value} to={value} duration={1} />
      </p>
      <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-mute">{label}</p>
    </div>
  )
}

function Toggle({ on, onClick, icon: Icon, label, hue }: { on: boolean; onClick: () => void; icon: typeof Clock; label: string; hue: string }) {
  return (
    <button onClick={onClick} aria-pressed={on} className="glass flex items-center gap-2 rounded-full px-3.5 py-2 text-xs transition-colors" style={on ? { background: hue, color: '#0A0B10' } : undefined}>
      <Icon size={13} /> {label}
    </button>
  )
}
