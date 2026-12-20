import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useState } from 'react'
import { Loader2, Plus, Search, UserX, UserCheck, AlertTriangle } from 'lucide-react'
import { api, ApiError } from '../../lib/api'
import { useSession } from '../../lib/session'
import { InviteDrawer } from './InviteDrawer'
import { ROLE_OPTIONS, STATUS_HUE, roleLabel, type Page, type User } from './types'

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; page: Page<User> }

export function UsersTab() {
  const { session } = useSession()
  const [q, setQ] = useState('')
  const [status, setStatus] = useState<'' | User['status']>('')
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [inviting, setInviting] = useState(false)
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'bad' } | null>(null)

  const fetchUsers = useCallback(
    async (signal?: AbortSignal) => {
      const p = new URLSearchParams({ page_size: '50' })
      if (q.trim()) p.set('q', q.trim())
      if (status) p.set('status', status)
      try {
        const page = await api<Page<User>>(`/admin/users?${p}`, { signal })
        setLoad({ status: 'ready', page })
      } catch (e) {
        if ((e as Error).name !== 'AbortError') setLoad({ status: 'error', message: (e as Error).message })
      }
    },
    [q, status],
  )

  // Search waits for a short pause in typing.
  useEffect(() => {
    const c = new AbortController()
    const t = setTimeout(() => fetchUsers(c.signal), 220)
    return () => {
      clearTimeout(t)
      c.abort()
    }
  }, [fetchUsers])

  const flash = (text: string, tone: 'ok' | 'bad' = 'ok') => {
    setToast({ text, tone })
    setTimeout(() => setToast(null), 3200)
  }

  const replace = (u: User) =>
    setLoad((l) => (l.status === 'ready' ? { status: 'ready', page: { ...l.page, items: l.page.items.map((x) => (x.id === u.id ? u : x)) } } : l))

  const patch = async (u: User, changes: Partial<User>, done: string) => {
    try {
      const next = await api<User>(`/admin/users/${u.id}`, { method: 'PATCH', body: changes, version: u.version })
      replace(next)
      flash(done)
    } catch (e) {
      const err = e as ApiError
      flash(err.code === 'VERSION_CHANGED' ? 'Someone else changed this person first. The list is reloaded.' : err.message, 'bad')
      if (err.code === 'VERSION_CHANGED') fetchUsers()
    }
  }

  return (
    <div>
      <div className="flex flex-col gap-3 md:flex-row md:items-center">
        <label className="flex flex-1 items-center gap-3 rounded-2xl border hairline bg-ink-2 px-4 focus-within:border-paper/30">
          <Search size={16} className="text-mute" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name or email" className="h-11 flex-1 bg-transparent text-sm outline-none placeholder:text-mute" />
        </label>
        <div className="flex gap-1 rounded-2xl border hairline bg-ink-2 p-1">
          {(['', 'active', 'invited', 'disabled'] as const).map((s) => (
            <button key={s || 'all'} onClick={() => setStatus(s)} className="relative rounded-xl px-3 py-2 text-xs capitalize">
              {status === s && <motion.span layoutId="user-status" className="absolute inset-0 rounded-xl bg-paper/10" transition={{ type: 'spring', stiffness: 400, damping: 30 }} />}
              <span className="relative">{s || 'all'}</span>
            </button>
          ))}
        </div>
        <motion.button whileHover={{ scale: 1.03 }} whileTap={{ scale: 0.97 }} onClick={() => setInviting(true)} className="flex h-11 items-center justify-center gap-2 rounded-2xl bg-marigold px-5 text-sm font-medium text-ink">
          <Plus size={16} /> Invite
        </motion.button>
      </div>

      <div className="mt-5 overflow-hidden rounded-[24px] border hairline bg-ink-2/60">
        <div className="hidden grid-cols-[1.4fr_1.3fr_0.7fr_0.9fr_auto] gap-4 border-b hairline px-5 py-3 font-mono text-[10px] uppercase tracking-widest text-mute md:grid">
          <span>Person</span>
          <span>Role</span>
          <span>Status</span>
          <span>Access ends</span>
          <span className="w-24 text-right">Action</span>
        </div>
        {load.status === 'loading' && <Skeleton />}
        {load.status === 'error' && (
          <div className="flex items-center gap-3 px-5 py-10 text-coral">
            <AlertTriangle size={18} /> {load.message}
          </div>
        )}
        {load.status === 'ready' && load.page.items.length === 0 && <p className="px-5 py-12 text-center text-mute">Nobody matches this filter.</p>}
        {load.status === 'ready' && (
          <ul>
            <AnimatePresence initial={false}>
              {load.page.items.map((u, i) => (
                <Row key={u.id} u={u} i={i} self={u.id === session?.me.user.id} onPatch={patch} />
              ))}
            </AnimatePresence>
          </ul>
        )}
      </div>

      <InviteDrawer
        open={inviting}
        onClose={() => setInviting(false)}
        onInvited={(u) => {
          setLoad((l) => (l.status === 'ready' ? { status: 'ready', page: { ...l.page, items: [u, ...l.page.items] } } : l))
          flash(`${u.full_name} is invited.`)
        }}
      />

      <AnimatePresence>
        {toast && (
          <motion.div initial={{ y: 30, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 20, opacity: 0 }} className={`fixed bottom-24 left-1/2 z-50 -translate-x-1/2 rounded-full px-5 py-2.5 text-sm text-ink md:bottom-8 ${toast.tone === 'ok' ? 'bg-leaf' : 'bg-coral'}`}>
            {toast.text}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

function Row({ u, i, self, onPatch }: { u: User; i: number; self: boolean; onPatch: (u: User, c: Partial<User>, done: string) => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const run = async (c: Partial<User>, done: string) => {
    setBusy(true)
    await onPatch(u, c, done)
    setBusy(false)
  }
  return (
    <motion.li
      layout
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: u.status === 'disabled' ? 0.55 : 1, y: 0 }}
      exit={{ opacity: 0, x: -30 }}
      transition={{ delay: Math.min(i, 12) * 0.03, type: 'spring', stiffness: 300, damping: 30 }}
      className="grid grid-cols-1 gap-3 border-b hairline px-5 py-4 last:border-0 md:grid-cols-[1.4fr_1.3fr_0.7fr_0.9fr_auto] md:items-center md:gap-4"
    >
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-ink-3 font-display">{u.full_name.replace('Dr. ', '')[0]}</span>
        <div className="min-w-0">
          <p className="truncate text-sm">
            {u.full_name} {self && <span className="ml-1 rounded-md bg-marigold/20 px-1.5 py-0.5 font-mono text-[9px] uppercase text-marigold">you</span>}
          </p>
          <p className="truncate font-mono text-[11px] text-mute">{u.email}</p>
        </div>
      </div>
      <select
        disabled={self || busy}
        value={u.roles[0]}
        onChange={(e) => run({ roles: [e.target.value] }, `${u.full_name} is now ${roleLabel(e.target.value)}.`)}
        title={self ? 'You cannot change your own role' : 'Change role'}
        className="h-9 rounded-xl border hairline bg-ink px-2 text-sm capitalize outline-none disabled:opacity-50"
      >
        {ROLE_OPTIONS.map((r) => (
          <option key={r} value={r}>
            {roleLabel(r)}
          </option>
        ))}
      </select>
      <span className="flex items-center gap-2 text-sm capitalize">
        <motion.span layout className="h-2 w-2 rounded-full" style={{ background: STATUS_HUE[u.status] }} />
        {u.status}
      </span>
      <span className="font-mono text-xs text-mute">{u.valid_until ? new Date(u.valid_until).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'}</span>
      <div className="flex w-24 justify-end">
        {busy ? (
          <Loader2 size={16} className="animate-spin text-mute" />
        ) : u.status === 'disabled' ? (
          <button onClick={() => run({ status: 'active' }, `${u.full_name} can sign in again.`)} className="flex items-center gap-1.5 rounded-full border hairline px-3 py-1.5 text-xs hover:border-leaf hover:text-leaf">
            <UserCheck size={13} /> Enable
          </button>
        ) : (
          !self && (
            <button onClick={() => run({ status: 'disabled' }, `${u.full_name} is disabled and signed out.`)} className="flex items-center gap-1.5 rounded-full border hairline px-3 py-1.5 text-xs text-mute hover:border-coral hover:text-coral">
              <UserX size={13} /> Disable
            </button>
          )
        )}
      </div>
    </motion.li>
  )
}

function Skeleton() {
  return (
    <div className="space-y-px">
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i} className="flex items-center gap-4 px-5 py-4">
          <motion.div className="h-9 w-9 rounded-full bg-ink-3" animate={{ opacity: [0.4, 1, 0.4] }} transition={{ repeat: Infinity, duration: 1.4, delay: i * 0.1 }} />
          <motion.div className="h-3 flex-1 rounded-full bg-ink-3" animate={{ opacity: [0.4, 1, 0.4] }} transition={{ repeat: Infinity, duration: 1.4, delay: i * 0.1 + 0.1 }} />
        </div>
      ))}
    </div>
  )
}
