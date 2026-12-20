import { AnimatePresence, motion } from 'motion/react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ArrowLeft, ArrowUpRight, Loader2, Mail } from 'lucide-react'
import { DEMO_PASSWORD, ROLES } from '../lib/mock'
import { useSession } from '../lib/session'
import { ApiError } from '../lib/api'

export default function Login() {
  const [hover, setHover] = useState<number | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<{ text: string; n: number } | null>(null)
  const [welcome, setWelcome] = useState<{ name: string; hue: string } | null>(null)
  const [showForm, setShowForm] = useState(false)
  const { signIn } = useSession()
  const navigate = useNavigate()

  const go = async (email: string, password: string, hue: string) => {
    if (busy) return
    setBusy(email)
    setError(null)
    try {
      const me = await signIn(email, password)
      setWelcome({ name: me.user.name, hue })
      setTimeout(() => navigate('/app'), 1100)
    } catch (e) {
      const text = e instanceof ApiError ? e.message : 'Could not sign in.'
      setError((p) => ({ text, n: (p?.n ?? 0) + 1 }))
      setBusy(null)
    }
  }
  const choose = (r: (typeof ROLES)[number]) => go(r.email, DEMO_PASSWORD, r.hue)

  return (
    <div className="relative flex min-h-[100dvh] flex-col overflow-hidden">
      <div className="absolute inset-0 -z-10 grid-bg [mask-image:radial-gradient(ellipse_at_center,#000_20%,transparent_75%)]" />
      <header className="flex items-center justify-between px-6 py-6 md:px-14">
        <Link to="/" className="flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-mute hover:text-paper">
          <ArrowLeft size={14} /> Back
        </Link>
        <span className="font-mono text-xs uppercase tracking-widest text-mute">Malwa Institute · demo</span>
      </header>

      <div className="px-6 md:px-14">
        <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="font-mono text-xs uppercase tracking-[0.3em] text-marigold">
          Step into a desk
        </motion.p>
        <h1 className="font-display mt-4 text-5xl leading-[0.95] md:text-8xl">
          {'Who are you today?'.split(' ').map((w, i) => (
            <span key={i} className="inline-block overflow-hidden align-bottom">
              <motion.span className="inline-block" initial={{ y: '100%' }} animate={{ y: 0 }} transition={{ delay: 0.1 + i * 0.08, duration: 0.9, ease: [0.16, 1, 0.3, 1] }}>
                {w}&nbsp;
              </motion.span>
            </span>
          ))}
        </h1>
        <p className="mt-4 max-w-lg text-paper/60">
          Pick a demo desk, or{' '}
          <button onClick={() => setShowForm((v) => !v)} className="text-marigold underline-offset-4 hover:underline">
            sign in with email
          </button>
          . Each role sees only what PRD §4 allows.
        </p>
        <AnimatePresence>
          {error && (
            <motion.p
              key={error.n}
              role="alert"
              initial={{ opacity: 0, x: 0 }}
              animate={{ opacity: 1, x: [0, -10, 10, -6, 6, 0] }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.45 }}
              className="mt-4 inline-block rounded-full bg-coral/15 px-4 py-2 text-sm text-coral"
            >
              {error.text}
            </motion.p>
          )}
        </AnimatePresence>
        <AnimatePresence>{showForm && <EmailForm busy={!!busy} onSubmit={(e, p) => go(e, p, '#FFB020')} />}</AnimatePresence>
      </div>

      {/* Fanned deck on desktop, stacked list on phones */}
      <div className="relative mt-10 flex flex-1 items-center justify-center pb-16 md:mt-0">
        <div className="relative hidden h-[420px] w-full max-w-6xl md:block">
          {ROLES.map((r, i) => {
            const mid = (ROLES.length - 1) / 2
            const off = i - mid
            const active = hover === i
            const spread = hover === null ? 0 : (i - hover) * 22
            return (
              <motion.button
                key={r.key}
                layoutId={`role-${r.key}`}
                data-cursor="Sign in"
                onHoverStart={() => setHover(i)}
                onHoverEnd={() => setHover(null)}
                onClick={() => choose(r)}
                initial={{ y: 300, opacity: 0, rotate: 0 }}
                animate={{
                  x: off * 150 + spread,
                  y: active ? -50 : Math.abs(off) * 14,
                  rotate: active ? 0 : off * 5,
                  scale: active ? 1.08 : 1,
                  opacity: 1,
                  zIndex: active ? 20 : 10 - Math.abs(Math.round(off)),
                }}
                transition={{ type: 'spring', stiffness: 220, damping: 22, delay: hover === null ? 0.3 + i * 0.06 : 0 }}
                className="absolute left-1/2 top-8 -ml-[120px] flex h-[340px] w-[240px] flex-col justify-between overflow-hidden rounded-[28px] border hairline bg-ink-2 p-6 text-left shadow-2xl shadow-black/60"
              >
                <RoleCardBody r={r} active={active} busy={busy === r.email} />
              </motion.button>
            )
          })}
        </div>
        <div className="grid w-full gap-3 px-6 md:hidden">
          {ROLES.map((r, i) => (
            <motion.button
              key={r.key}
              initial={{ x: -40, opacity: 0 }}
              animate={{ x: 0, opacity: 1 }}
              transition={{ delay: 0.2 + i * 0.06 }}
              whileTap={{ scale: 0.97 }}
              onClick={() => choose(r)}
              className="flex items-center gap-4 rounded-2xl border hairline bg-ink-2 p-4 text-left"
            >
              <span className="flex h-11 w-11 items-center justify-center rounded-full font-display text-lg text-ink" style={{ background: r.hue }}>
                {r.person.replace('Dr. ', '')[0]}
              </span>
              <span className="flex-1">
                <span className="block font-medium">{r.title}</span>
                <span className="block text-sm text-mute">{r.person}</span>
              </span>
              <ArrowUpRight size={18} className="text-mute" />
            </motion.button>
          ))}
        </div>
      </div>

      {/* Chosen card floods the screen */}
      <AnimatePresence>
        {welcome && (
          <motion.div
            className="fixed inset-0 z-[80] flex items-center justify-center text-ink"
            initial={{ clipPath: 'circle(0% at 50% 60%)' }}
            animate={{ clipPath: 'circle(150% at 50% 60%)' }}
            transition={{ duration: 0.9, ease: [0.76, 0, 0.24, 1] }}
            style={{ background: welcome.hue }}
          >
            <motion.div initial={{ y: 30, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ delay: 0.35 }} className="text-center">
              <p className="font-mono text-xs uppercase tracking-[0.3em]">Opening your desk</p>
              <p className="font-display mt-3 text-5xl md:text-7xl">Namaste, {welcome.name.startsWith('Dr.') ? welcome.name.split(' ').slice(0, 2).join(' ') : welcome.name.split(' ')[0]}</p>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

function RoleCardBody({ r, active, busy }: { r: (typeof ROLES)[number]; active: boolean; busy: boolean }) {
  return (
    <>
      {busy && (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="absolute inset-0 z-10 flex items-center justify-center bg-ink/60 backdrop-blur-sm">
          <Loader2 className="animate-spin" style={{ color: r.hue }} />
        </motion.div>
      )}
      <motion.div aria-hidden className="absolute -right-16 -top-16 h-48 w-48 rounded-full blur-3xl" style={{ background: r.hue }} animate={{ opacity: active ? 0.55 : 0.18, scale: active ? 1.3 : 1 }} />
      <div className="relative flex items-center justify-between">
        <span className="font-mono text-[10px] uppercase tracking-[0.25em] text-mute">{r.key.replace(/_/g, ' ')}</span>
        <motion.span animate={{ rotate: active ? 45 : 0 }} className="flex h-8 w-8 items-center justify-center rounded-full" style={{ background: active ? r.hue : 'transparent', border: `1px solid ${r.hue}` }}>
          <ArrowUpRight size={14} className={active ? 'text-ink' : ''} style={{ color: active ? undefined : r.hue }} />
        </motion.span>
      </div>
      <div className="relative">
        <span className="font-display block text-[5.5rem] leading-none" style={{ color: r.hue, fontVariationSettings: `'opsz' 144, 'wght' ${active ? 800 : 300}, 'SOFT' 100` }}>
          {r.person.replace('Dr. ', '')[0]}
        </span>
        <p className="font-display mt-2 text-2xl">{r.title}</p>
        <p className="text-sm text-paper/70">{r.person}</p>
        <p className="mt-3 text-xs text-mute">{r.line}</p>
      </div>
    </>
  )
}

function EmailForm({ busy, onSubmit }: { busy: boolean; onSubmit: (email: string, password: string) => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  return (
    <motion.form
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: 'auto', opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      className="overflow-hidden"
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit(email, password)
      }}
    >
      <div className="mt-6 flex max-w-2xl flex-col gap-3 sm:flex-row">
        <label className="flex flex-1 items-center gap-3 rounded-2xl border hairline bg-ink-2 px-4 focus-within:border-marigold/60">
          <Mail size={16} className="text-mute" />
          <input type="email" required autoComplete="username" placeholder="you@institute.example" value={email} onChange={(e) => setEmail(e.target.value)} className="h-12 flex-1 bg-transparent outline-none placeholder:text-mute" />
        </label>
        <input type="password" required autoComplete="current-password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} className="h-12 flex-1 rounded-2xl border hairline bg-ink-2 px-4 outline-none placeholder:text-mute focus:border-marigold/60" />
        <motion.button whileTap={{ scale: 0.96 }} disabled={busy} className="flex h-12 items-center justify-center gap-2 rounded-2xl bg-marigold px-6 font-medium text-ink disabled:opacity-60">
          {busy ? <Loader2 size={16} className="animate-spin" /> : <ArrowUpRight size={16} />} Sign in
        </motion.button>
      </div>
      <p className="mt-2 font-mono text-[11px] text-mute">Demo password for every seeded account: {DEMO_PASSWORD}</p>
    </motion.form>
  )
}
