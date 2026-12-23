import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useState } from 'react'
import { ChevronDown, Loader2, AlertTriangle, LogIn, LogOut, UserPlus, UserCog, UserX, UserCheck, Pencil } from 'lucide-react'
import { api } from '../../lib/api'
import type { AuditEvent, Page } from './types'

const FILTERS = [
  { label: 'Everything', action: '' },
  { label: 'Sign-ins', action: 'session' },
  { label: 'People', action: 'user' },
]

const ICON: Record<string, typeof LogIn> = {
  'session.sign_in': LogIn,
  'session.sign_out': LogOut,
  'user.invite': UserPlus,
  'user.change_role': UserCog,
  'user.disable': UserX,
  'user.enable': UserCheck,
}

const HUE: Record<string, string> = { session: '#3DDBD9', user: '#FFB020' }

/** CI-S8 history: a timeline that answers "who did this, and when?" */
export function HistoryTab() {
  const [action, setAction] = useState('')
  const [items, setItems] = useState<AuditEvent[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [state, setState] = useState<'loading' | 'more' | 'ready' | 'error'>('loading')
  const [error, setError] = useState('')
  const [open, setOpen] = useState<string | null>(null)

  const load = useCallback(
    async (after: string | null) => {
      setState(after ? 'more' : 'loading')
      const p = new URLSearchParams({ page_size: '20' })
      if (action) p.set('action', action)
      if (after) p.set('cursor', after)
      try {
        const page = await api<Page<AuditEvent>>(`/admin/audit-events?${p}`)
        setItems((prev) => (after ? [...prev, ...page.items] : page.items))
        setCursor(page.next_cursor)
        setState('ready')
      } catch (e) {
        setError((e as Error).message)
        setState('error')
      }
    },
    [action],
  )

  useEffect(() => {
    load(null)
  }, [load])

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-1 gap-1 rounded-2xl border hairline bg-ink-2 p-1 sm:w-fit sm:flex-none">
          {FILTERS.map((f) => (
            <button key={f.label} onClick={() => setAction(f.action)} className="relative flex-1 rounded-xl px-4 py-2 text-xs sm:flex-none">
              {action === f.action && <motion.span layoutId="hist-filter" className="absolute inset-0 rounded-xl bg-paper/10" transition={{ type: 'spring', stiffness: 400, damping: 30 }} />}
              <span className="relative">{f.label}</span>
            </button>
          ))}
        </div>
        {/* The export is itself recorded in this history. */}
        <a href={`/api/v1/admin/audit-events.csv${action ? `?action=${action}` : ''}`} className="rounded-2xl border hairline px-4 py-2.5 text-xs text-paper/80 hover:border-paper/40">
          Export CSV
        </a>
      </div>

      {state === 'loading' && (
        <div className="flex items-center gap-3 py-16 text-mute">
          <Loader2 className="animate-spin" size={18} /> Loading history…
        </div>
      )}
      {state === 'error' && (
        <div className="flex items-center gap-3 py-16 text-coral">
          <AlertTriangle size={18} /> {error}
        </div>
      )}
      {state !== 'loading' && state !== 'error' && items.length === 0 && <p className="py-16 text-center text-mute">No events for this filter.</p>}

      <ol className="relative mt-6 pl-8">
        <motion.span className="absolute bottom-0 left-[11px] top-0 w-px origin-top bg-gradient-to-b from-marigold via-line to-transparent" initial={{ scaleY: 0 }} animate={{ scaleY: 1 }} transition={{ duration: 1.2, ease: [0.16, 1, 0.3, 1] }} />
        <AnimatePresence initial={false}>
          {items.map((e, i) => {
            const Icon = ICON[e.action] ?? Pencil
            const hue = HUE[e.action.split('.')[0]] ?? '#B79CFF'
            const expanded = open === e.id
            const hasChange = (e.before && Object.keys(e.before).length) || (e.after && Object.keys(e.after).length)
            return (
              <motion.li key={e.id} layout initial={{ opacity: 0, x: -16 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: Math.min(i % 20, 10) * 0.035 }} className="relative pb-4">
                <span className="absolute -left-8 top-1 flex h-6 w-6 items-center justify-center rounded-full ring-4 ring-ink" style={{ background: hue }}>
                  <Icon size={12} className="text-ink" />
                </span>
                <button onClick={() => setOpen(expanded ? null : e.id)} className="w-full rounded-2xl border hairline bg-ink-2/60 px-4 py-3 text-left transition-colors hover:bg-ink-2">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <span className="text-sm">
                      <b className="font-medium">{e.actor_name}</b> <span className="text-paper/70">{describe(e)}</span>
                    </span>
                    <span className="ml-auto font-mono text-[11px] text-mute">{when(e.occurred_at)}</span>
                    {hasChange ? <ChevronDown size={14} className={`text-mute transition-transform ${expanded ? 'rotate-180' : ''}`} /> : null}
                  </div>
                  <AnimatePresence>
                    {expanded && (
                      <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
                        <div className="mt-3 grid gap-2 border-t hairline pt-3 font-mono text-[11px] sm:grid-cols-2">
                          <Change label="Before" v={e.before} tone="text-coral" />
                          <Change label="After" v={e.after} tone="text-leaf" />
                        </div>
                        <p className="mt-2 font-mono text-[10px] text-mute">
                          {e.object_type} · {e.object_id?.slice(0, 8)} · {e.request_id}
                        </p>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </button>
              </motion.li>
            )
          })}
        </AnimatePresence>
      </ol>
      {cursor && (
        <motion.button whileTap={{ scale: 0.97 }} onClick={() => load(cursor)} disabled={state === 'more'} className="ml-8 flex items-center gap-2 rounded-full border hairline px-5 py-2 text-sm text-paper/80 hover:border-paper/40">
          {state === 'more' && <Loader2 size={14} className="animate-spin" />} Older events
        </motion.button>
      )}
    </div>
  )
}

function Change({ label, v, tone }: { label: string; v: Record<string, unknown> | null; tone: string }) {
  return (
    <div>
      <p className="mb-1 uppercase tracking-widest text-mute">{label}</p>
      {v && Object.keys(v).length ? (
        Object.entries(v).map(([k, val]) => (
          <p key={k} className={tone}>
            {k}: {JSON.stringify(val)}
          </p>
        ))
      ) : (
        <p className="text-mute">—</p>
      )}
    </div>
  )
}

function describe(e: AuditEvent) {
  switch (e.action) {
    case 'session.sign_in':
      return 'signed in'
    case 'session.sign_out':
      return 'signed out'
    case 'user.invite':
      return `invited ${String(e.after?.email ?? 'a person')}`
    case 'user.change_role':
      return `changed a role to ${String((e.after?.roles as string[] | undefined)?.join(', ') ?? '').replace(/_/g, ' ')}`
    case 'user.disable':
      return 'disabled a person'
    case 'user.enable':
      return 'let a person sign in again'
    case 'user.update':
      return `changed ${Object.keys(e.after ?? {}).join(', ').replace(/_/g, ' ')}`
    default:
      return e.action.replace('.', ' · ').replace(/_/g, ' ')
  }
}

function when(iso: string) {
  return new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}
