import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { NavLink, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom'
import {
  LayoutDashboard,
  UserPlus,
  Wallet,
  CalendarRange,
  Users,
  HeartHandshake,
  Building2,
  BookOpenText,
  Briefcase,
  ShieldCheck,
  Search,
  LogOut,
  Activity,
  Database,
} from 'lucide-react'
import { useSession } from '../lib/session'
import { EVENT_STREAM } from '../lib/mock'
import { CommandPalette } from './CommandPalette'

export const NAV = [
  { to: '/app', label: 'Overview', icon: LayoutDashboard, hue: '#FFB020', perms: ['overview.read'] },
  { to: '/app/admissions', label: 'Admissions', icon: UserPlus, hue: '#3DDBD9', perms: ['application.read'] },
  { to: '/app/finance', label: 'Finance', icon: Wallet, hue: '#7EE081', perms: ['fee_plan.read', 'payment.read', 'report.collection'] },
  { to: '/app/timetable', label: 'Timetable', icon: CalendarRange, hue: '#B79CFF', perms: ['timetable.read'] },
  { to: '/app/faculty', label: 'Faculty', icon: Users, hue: '#8EC5FF', perms: ['workload.read', 'workload.self'] },
  { to: '/app/parents', label: 'Guardians', icon: HeartHandshake, hue: '#FF5D5D', perms: ['guardian.portal', 'guardian_contact.read', 'notice.send'] },
  { to: '/app/campus', label: 'Campus desk', icon: Building2, hue: '#FF8A5B', perms: ['booking.request', 'booking.approve', 'service.request'] },
  { to: '/app/policies', label: 'Policies', icon: BookOpenText, hue: '#FFD166', perms: ['policy.ask'] },
  { to: '/app/placement', label: 'Placement', icon: Briefcase, hue: '#F78FB3', perms: ['placement.manage', 'placement.self', 'employer.approve'] },
  { to: '/app/setup', label: 'Setup', icon: Database, hue: '#3DDBD9', perms: ['masters.read', 'fee_plan.read'] },
  { to: '/app/admin', label: 'Admin & audit', icon: ShieldCheck, hue: '#8F93A3', perms: ['user.manage', 'audit.read'] },
] as { to: string; label: string; icon: typeof LayoutDashboard; hue: string; perms: string[] }[]

export default function Shell() {
  const { state, session, can, signOut } = useSession()
  const loc = useLocation()
  const navigate = useNavigate()
  const [palette, setPalette] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPalette((p) => !p)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  if (state.status === 'loading') return <BootLoader />
  if (!session) return <Navigate to="/login" replace />
  // The API checks every call; this only hides what the role cannot open.
  const items = NAV.filter((n) => n.perms.some(can))
  if (!items.length) return <Navigate to="/login" replace />
  // Roles without an overview (guardian, administrator) start on their own desk.
  if (loc.pathname === '/app' && !can('overview.read')) return <Navigate to={items[0].to} replace />
  const current = NAV.find((n) => (n.to === '/app' ? loc.pathname === '/app' : loc.pathname.startsWith(n.to))) ?? NAV[0]

  return (
    <div className="flex min-h-[100dvh]">
      {/* Dock */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-[84px] flex-col items-center gap-2 border-r hairline bg-ink/80 py-5 backdrop-blur-xl md:flex">
        <button onClick={() => navigate('/')} className="mb-4 flex h-11 w-11 items-center justify-center" data-cursor="Home">
          <span className="absolute h-9 w-9 rounded-full border border-dashed border-teal animate-spin-slow" />
          <span className="h-3 w-3 rounded-full bg-marigold" />
        </button>
        <nav className="flex flex-1 flex-col items-center gap-1.5">
          {items.map((n, i) => (
            <DockItem key={n.to} n={n} i={i} active={current.to === n.to} />
          ))}
        </nav>
        <button
          onClick={async () => {
            await signOut()
            navigate('/login')
          }}
          className="flex h-11 w-11 items-center justify-center rounded-2xl text-mute transition-colors hover:bg-coral/15 hover:text-coral"
          aria-label="Sign out"
        >
          <LogOut size={19} />
        </button>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col md:pl-[84px]">
        {/* Top bar */}
        <header className="sticky top-0 z-30 flex items-center gap-4 border-b hairline bg-ink/70 px-5 py-3 backdrop-blur-xl md:px-8">
          <div className="min-w-0">
            <AnimatePresence mode="wait">
              <motion.div key={current.label} initial={{ y: 12, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -12, opacity: 0 }} transition={{ duration: 0.25 }} className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full" style={{ background: current.hue }} />
                <span className="font-mono text-[11px] uppercase tracking-[0.25em] text-mute">Malwa Institute</span>
                <span className="text-mute">/</span>
                <span className="truncate text-sm">{current.label}</span>
              </motion.div>
            </AnimatePresence>
          </div>
          <button
            onClick={() => setPalette(true)}
            className="ml-auto flex items-center gap-3 rounded-full border hairline bg-ink-2 px-4 py-2 text-sm text-mute transition-colors hover:border-paper/30 hover:text-paper"
          >
            <Search size={15} />
            <span className="hidden sm:inline">Search or jump to…</span>
            <kbd className="rounded-md bg-ink-3 px-1.5 py-0.5 font-mono text-[10px]">⌘K</kbd>
          </button>
          <LivePulse />
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-full font-display text-ink" style={{ background: session.role.hue }}>
              {session.role.person.replace('Dr. ', '')[0]}
            </span>
            <div className="hidden leading-tight lg:block">
              <p className="text-sm">{session.role.person}</p>
              <p className="font-mono text-[10px] uppercase tracking-widest text-mute">{session.role.title}</p>
            </div>
          </div>
        </header>

        {/* Page with a wipe transition */}
        <main className="relative flex-1 pb-24 md:pb-0">
          <AnimatePresence mode="wait">
            <motion.div key={loc.pathname} initial={{ opacity: 0, y: 24, filter: 'blur(6px)' }} animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }} exit={{ opacity: 0, y: -16, filter: 'blur(6px)' }} transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}>
              <Outlet />
            </motion.div>
          </AnimatePresence>
          <motion.div key={`wipe-${loc.pathname}`} aria-hidden className="pointer-events-none fixed inset-x-0 top-0 z-[35] h-[3px] origin-left md:left-[84px]" style={{ background: current.hue }} initial={{ scaleX: 0, opacity: 1 }} animate={{ scaleX: 1, opacity: 0 }} transition={{ duration: 0.9, ease: [0.16, 1, 0.3, 1] }} />
        </main>
      </div>

      {/* Mobile tab bar */}
      {/* Every desk the role has, in a bar that scrolls sideways when there are more than fit. */}
      <nav className="fixed inset-x-3 bottom-3 z-40 flex snap-x gap-1 overflow-x-auto rounded-3xl glass p-2 [scrollbar-width:none] md:hidden">
        {items.map((n) => {
          const active = current.to === n.to
          return (
            <NavLink key={n.to} to={n.to} end={n.to === '/app'} aria-label={n.label} className="relative flex h-12 w-12 shrink-0 snap-start items-center justify-center rounded-2xl" style={{ flexGrow: items.length <= 6 ? 1 : 0 }}>
              {active && <motion.span layoutId="mob-active" className="absolute inset-0 rounded-2xl" style={{ background: n.hue }} transition={{ type: 'spring', stiffness: 400, damping: 30 }} />}
              <n.icon size={20} className={`relative ${active ? 'text-ink' : 'text-paper/70'}`} />
            </NavLink>
          )
        })}
      </nav>

      <CommandPalette open={palette} onClose={() => setPalette(false)} items={items} />
      <EventToasts />
    </div>
  )
}

function DockItem({ n, i, active }: { n: (typeof NAV)[number]; i: number; active: boolean }) {
  const [hover, setHover] = useState(false)
  return (
    <motion.div initial={{ x: -30, opacity: 0 }} animate={{ x: 0, opacity: 1 }} transition={{ delay: 0.05 * i, type: 'spring', stiffness: 300, damping: 24 }} className="relative" onHoverStart={() => setHover(true)} onHoverEnd={() => setHover(false)}>
      <NavLink to={n.to} end={n.to === '/app'} className="relative flex h-12 w-12 items-center justify-center rounded-2xl" aria-label={n.label}>
        {active && <motion.span layoutId="dock-active" className="absolute inset-0 rounded-2xl" style={{ background: n.hue, boxShadow: `0 0 30px ${n.hue}66` }} transition={{ type: 'spring', stiffness: 380, damping: 30 }} />}
        <motion.span animate={{ scale: hover && !active ? 1.18 : 1, rotate: hover && !active ? -8 : 0 }} transition={{ type: 'spring', stiffness: 400, damping: 15 }} className="relative">
          <n.icon size={20} className={active ? 'text-ink' : 'text-paper/70'} />
        </motion.span>
      </NavLink>
      <AnimatePresence>
        {hover && (
          <motion.span initial={{ opacity: 0, x: -6, scale: 0.9 }} animate={{ opacity: 1, x: 0, scale: 1 }} exit={{ opacity: 0, x: -6, scale: 0.9 }} className="pointer-events-none absolute left-[60px] top-1/2 z-50 -translate-y-1/2 whitespace-nowrap rounded-xl px-3 py-1.5 text-sm font-medium text-ink" style={{ background: n.hue }}>
            {n.label}
          </motion.span>
        )}
      </AnimatePresence>
    </motion.div>
  )
}

function LivePulse() {
  return (
    <div className="hidden items-center gap-2 rounded-full border hairline px-3 py-2 sm:flex" title="Internal events (outbox) arriving live">
      <span className="relative flex h-2 w-2">
        <span className="absolute inset-0 rounded-full bg-leaf animate-pulse-ring" />
        <span className="relative h-2 w-2 rounded-full bg-leaf" />
      </span>
      <Activity size={14} className="text-mute" />
      <span className="font-mono text-[10px] uppercase tracking-widest text-mute">Live</span>
    </div>
  )
}

/** Simulated outbox events sliding in. Phase 1 wires this to the real event table. */
function EventToasts() {
  const [list, setList] = useState<{ id: number; text: string }[]>([])
  useEffect(() => {
    let n = 0
    const t = setInterval(() => {
      const text = EVENT_STREAM[n % EVENT_STREAM.length]
      const id = Date.now()
      n++
      setList((l) => [...l.slice(-2), { id, text }])
      setTimeout(() => setList((l) => l.filter((x) => x.id !== id)), 5200)
    }, 7000)
    return () => clearInterval(t)
  }, [])
  return (
    <div className="pointer-events-none fixed bottom-24 right-4 z-50 flex w-[320px] flex-col gap-2 md:bottom-6">
      <AnimatePresence>
        {list.map((e) => {
          const [kind, ...rest] = e.text.split(' · ')
          return (
            <motion.div key={e.id} layout initial={{ x: 360, opacity: 0, scale: 0.9 }} animate={{ x: 0, opacity: 1, scale: 1 }} exit={{ x: 360, opacity: 0 }} transition={{ type: 'spring', stiffness: 260, damping: 26 }} className="glass overflow-hidden rounded-2xl p-3">
              <p className="font-mono text-[11px] text-marigold">{kind}</p>
              <p className="mt-0.5 truncate text-sm text-paper/80">{rest.join(' · ')}</p>
              <motion.div className="mt-2 h-[2px] origin-left bg-marigold/60" initial={{ scaleX: 1 }} animate={{ scaleX: 0 }} transition={{ duration: 5.2, ease: 'linear' }} />
            </motion.div>
          )
        })}
      </AnimatePresence>
    </div>
  )
}

function BootLoader() {
  return (
    <div className="flex min-h-[100dvh] items-center justify-center">
      <div className="relative flex h-16 w-16 items-center justify-center">
        <span className="absolute inset-0 rounded-full border border-dashed border-teal animate-spin-slow" />
        <span className="absolute inset-0 rounded-full bg-marigold/30 animate-pulse-ring" />
        <span className="h-4 w-4 rounded-full bg-marigold" />
      </div>
    </div>
  )
}
