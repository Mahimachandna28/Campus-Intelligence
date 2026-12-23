import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowUpRight, Check, KeyRound, Loader2 } from 'lucide-react'
import { api } from '../lib/api'

/** The one-time link from the invitation e-mail (CI-S8): choose a password, then sign in. */
export default function AcceptInvite() {
  const { token = '' } = useParams()
  const [who, setWho] = useState<{ full_name: string; email: string; institution: string } | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'saving' | 'done' | 'gone'>('loading')
  const [pw, setPw] = useState('')
  const [again, setAgain] = useState('')
  const [msg, setMsg] = useState('')
  useEffect(() => {
    api<typeof who>(`/invitations/${token}`).then(
      (w) => (setWho(w), setState('ready')),
      (e) => (setMsg((e as Error).message), setState('gone')),
    )
  }, [token])
  const strength = Math.min(4, Math.floor(pw.length / 4) + (/[^a-z]/i.test(pw) ? 1 : 0))
  const ok = pw.length >= 12 && pw === again
  const save = async () => {
    setState('saving')
    try {
      setMsg((await api<{ message: string }>(`/invitations/${token}`, { method: 'POST', body: { password: pw } })).message)
      setState('done')
    } catch (e) {
      setMsg((e as Error).message)
      setState('ready')
    }
  }
  return (
    <div className="relative grid min-h-[100dvh] place-items-center px-5">
      <div className="absolute inset-0 -z-10 grid-bg [mask-image:radial-gradient(ellipse_at_center,#000_20%,transparent_75%)]" />
      <motion.div initial={{ opacity: 0, y: 30 }} animate={{ opacity: 1, y: 0 }} className="w-full max-w-md rounded-[32px] border hairline bg-ink-2/80 p-8 backdrop-blur">
        <motion.span initial={{ rotate: -40, scale: 0 }} animate={{ rotate: 0, scale: 1 }} transition={{ type: 'spring', stiffness: 200, damping: 12 }} className="grid h-12 w-12 place-items-center rounded-2xl bg-marigold text-ink">
          <KeyRound size={20} />
        </motion.span>
        {state === 'loading' && (
          <p className="mt-6 flex items-center gap-2 text-mute">
            <Loader2 className="animate-spin" size={16} /> Checking your link…
          </p>
        )}
        {state === 'gone' && (
          <>
            <h1 className="mt-6 font-display text-3xl">This link does not work</h1>
            <p className="mt-2 text-mute">{msg}</p>
          </>
        )}
        {who && (state === 'ready' || state === 'saving') && (
          <>
            <p className="mt-6 font-mono text-[11px] uppercase tracking-[0.3em] text-mute">{who.institution}</p>
            <h1 className="mt-1 font-display text-3xl">Welcome, {who.full_name}</h1>
            <p className="mt-1 text-sm text-mute">Choose a password for {who.email}.</p>
            <label className="mt-6 block text-sm text-mute">
              Password (at least 12 characters)
              <input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} className="mt-1 w-full rounded-xl border hairline bg-ink px-3 py-2.5 text-paper" />
            </label>
            <div className="mt-2 flex gap-1">
              {[0, 1, 2, 3].map((k) => (
                <motion.span key={k} className="h-1 flex-1 rounded-full" animate={{ backgroundColor: k < strength ? ['#FF5D5D', '#FFB020', '#3DDBD9', '#7EE081'][strength - 1] : 'rgba(242,235,221,0.1)' }} />
              ))}
            </div>
            <label className="mt-4 block text-sm text-mute">
              The same again
              <input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} className="mt-1 w-full rounded-xl border hairline bg-ink px-3 py-2.5 text-paper" />
            </label>
            {again && pw !== again && <p className="mt-2 text-xs text-coral">The two passwords differ.</p>}
            {msg && <p className="mt-2 text-xs text-coral">{msg}</p>}
            <button disabled={!ok || state === 'saving'} onClick={save} className="mt-6 flex w-full items-center justify-center gap-2 rounded-full bg-paper py-3 font-medium text-ink disabled:opacity-40">
              {state === 'saving' ? <Loader2 className="animate-spin" size={16} /> : null} Set password
            </button>
          </>
        )}
        <AnimatePresence>
          {state === 'done' && (
            <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }}>
              <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: 'spring', stiffness: 300, damping: 12 }} className="mt-6 grid h-10 w-10 place-items-center rounded-full bg-leaf text-ink">
                <Check size={18} />
              </motion.span>
              <p className="mt-3 font-display text-2xl">{msg}</p>
              <Link to="/login" className="mt-6 inline-flex items-center gap-1.5 rounded-full bg-paper px-5 py-2.5 text-sm font-medium text-ink">
                Sign in <ArrowUpRight size={14} />
              </Link>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    </div>
  )
}
