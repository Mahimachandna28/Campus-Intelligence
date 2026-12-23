import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useState } from 'react'
import { Check, Download, MessageCircle, PhoneOff, RefreshCw, ShieldCheck, Sparkles } from 'lucide-react'
import { api } from '../../lib/api'
import { useSession } from '../../lib/session'
import { PreviewView, type Preview } from './Compose'
import { LoadError } from '../../components/LoadError'

type Notice = { id: string; title: string; topic: string; urgency: string; status: string; counts: Record<string, number>; source: string; created_at: string; version: number; sent_by: string | null }
type Delivery = { id: string; status: string; reason: string | null; language: string; to_masked: string | null; guardian: string | null; student: string }
type Conversation = { id: string; kind: string; subject: string; office: string; office_reason: string | null; sorted_by: 'rule' | 'ai' | 'staff'; due_at: string; status: string; guardian: string | null; student: string | null; messages: { from_guardian: boolean; body: string; at: string }[] | null }
const OFFICES = ['Admissions office', 'Accounts office', 'Timetable office', 'Registrar office']
type Guardian = { link_id: string; guardian_id: string; status: string; version: number; full_name: string; email: string | null; mobile: string | null; language: string; guardian_status: string; application_no: string; student: string; section: string | null; topics: Record<string, boolean> }

export const STATUS: Record<string, { label: string; tone: string }> = {
  sent: { label: 'Sent', tone: 'text-leaf' },
  queued: { label: 'Waiting', tone: 'text-teal' },
  delayed: { label: 'Email delayed', tone: 'text-marigold' },
  failed: { label: 'Failed', tone: 'text-coral' },
  held_for_summary: { label: 'In weekly summary', tone: 'text-lilac' },
  skipped_consent: { label: 'Not agreed', tone: 'text-mute' },
  skipped_unverified: { label: 'Not verified', tone: 'text-mute' },
  skipped_blocked: { label: 'Blocked', tone: 'text-coral' },
  skipped_no_contact: { label: 'No contact', tone: 'text-mute' },
  skipped_adult: { label: 'Adult, not shared', tone: 'text-mute' },
}
const NSTATUS: Record<string, string> = { draft: 'bg-paper/10 text-paper', needs_approval: 'bg-marigold/20 text-marigold', sending: 'bg-teal/20 text-teal', sent: 'bg-leaf/20 text-leaf', cancelled: 'bg-coral/20 text-coral' }

export function Notices({ toast }: { toast: (m: string) => void }) {
  const { can } = useSession()
  const [items, setItems] = useState<Notice[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const [detail, setDetail] = useState<{ notice: Notice; preview: Preview | null; deliveries: Delivery[] } | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const load = useCallback(() => api<{ items: Notice[] }>('/notices').then((r) => {
        setItems(r.items)
        setFailed(null)
      })
      .catch((e) => setFailed((e as Error).message)), [])
  useEffect(() => {
    load()
  }, [load])
  useEffect(() => {
    if (!open) return
    let alive = true
    const tick = () => api<typeof detail>(`/notices/${open}`).then((d) => alive && setDetail(d)).catch(() => {})
    tick()
    // While the worker sends, the counts move on screen.
    const t = setInterval(tick, 2500)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [open])
  const act = async (path: string, version?: number) => {
    try {
      const r = await api<{ message: string }>(path, { method: 'POST', body: {}, version })
      toast(r.message)
      load()
      if (open) setDetail(await api(`/notices/${open}`))
    } catch (e) {
      toast((e as Error).message)
    }
  }
  if (failed) return <LoadError message={failed} onRetry={load} />
  return (
    <div className="grid gap-4 lg:grid-cols-[380px_1fr]">
      <ul className="space-y-2">
        {items.length === 0 && <li className="rounded-2xl border hairline p-6 text-sm text-mute">No notices yet.</li>}
        {items.map((n, i) => {
          const total = Object.values(n.counts ?? {}).reduce((a, b) => a + b, 0)
          return (
            <motion.li key={n.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0, transition: { delay: i * 0.03 } }}>
              <button onClick={() => setOpen(n.id)} className={`w-full rounded-2xl border p-4 text-left transition ${open === n.id ? 'border-coral bg-coral/5' : 'hairline bg-ink-2 hover:border-paper/30'}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className={`rounded-full px-2 py-0.5 font-mono text-[10px] uppercase tracking-widest ${NSTATUS[n.status]}`}>{n.status.replace('_', ' ')}</span>
                  <span className="font-mono text-[10px] text-mute">{new Date(n.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span>
                </div>
                <p className="mt-2 font-medium">{n.title}</p>
                <p className="text-xs text-mute">
                  {n.topic} {n.urgency === 'urgent' && '· urgent'} {n.source === 'timetable_published' && '· from the timetable'}
                </p>
                {total > 0 && (
                  <div className="mt-2 flex h-1.5 overflow-hidden rounded-full bg-paper/10">
                    <motion.span className="bg-leaf" initial={{ width: 0 }} animate={{ width: `${((n.counts.sent ?? 0) / total) * 100}%` }} />
                    <motion.span className="bg-marigold" initial={{ width: 0 }} animate={{ width: `${(((n.counts.delayed ?? 0) + (n.counts.queued ?? 0)) / total) * 100}%` }} />
                  </div>
                )}
              </button>
            </motion.li>
          )
        })}
      </ul>
      <AnimatePresence mode="wait">
        {detail && (
          <motion.section key={detail.notice.id} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="rounded-3xl border hairline bg-ink-2 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display text-2xl">{detail.notice.title}</h3>
              <div className="flex gap-2">
                {detail.notice.status === 'draft' && (
                  <button onClick={() => act(`/notices/${detail.notice.id}/send`, detail.notice.version)} className="rounded-full bg-coral px-4 py-2 text-sm font-medium text-ink">
                    Send
                  </button>
                )}
                {detail.notice.status === 'needs_approval' && can('notice.approve') && (
                  <button onClick={() => act(`/notices/${detail.notice.id}/approve`)} className="flex items-center gap-1.5 rounded-full bg-leaf px-4 py-2 text-sm font-medium text-ink">
                    <Check size={14} /> Approve and send
                  </button>
                )}
                {detail.deliveries.length > 0 && (
                  <a href={`/api/v1/notices/${detail.notice.id}/report.csv`} className="flex items-center gap-1.5 rounded-full border hairline px-4 py-2 text-sm">
                    <Download size={14} /> Delivery report
                  </a>
                )}
              </div>
            </div>
            {detail.preview && (
              <div className="mt-4">
                <PreviewView p={detail.preview} />
              </div>
            )}
            {detail.deliveries.length > 0 && (
              <>
                <div className="mt-4 flex flex-wrap gap-2">
                  {Object.entries(detail.notice.counts ?? {}).map(([s, n]) => (
                    <motion.span key={s} layout className={`rounded-full bg-ink px-3 py-1 font-mono text-xs ${STATUS[s]?.tone}`}>
                      {STATUS[s]?.label ?? s} · {n}
                    </motion.span>
                  ))}
                </div>
                <ul className="mt-4 grid max-h-[460px] gap-1 overflow-y-auto pr-1 sm:grid-cols-2">
                  {detail.deliveries.map((d) => (
                    <motion.li layout key={d.id} className="flex items-center justify-between gap-2 rounded-xl bg-ink px-3 py-2 text-sm">
                      <span className="min-w-0">
                        <span className="block truncate">{d.student}</span>
                        <span className="block truncate text-xs text-mute">{d.guardian ?? 'No guardian'} {d.to_masked && `· ${d.to_masked}`}</span>
                      </span>
                      <span title={d.reason ?? ''} className={`shrink-0 font-mono text-[10px] uppercase tracking-wider ${STATUS[d.status]?.tone}`}>
                        {STATUS[d.status]?.label}
                      </span>
                    </motion.li>
                  ))}
                </ul>
              </>
            )}
          </motion.section>
        )}
      </AnimatePresence>
    </div>
  )
}

export function Conversations({ toast }: { toast: (m: string) => void }) {
  const [items, setItems] = useState<Conversation[]>([])
  const [text, setText] = useState<Record<string, string>>({})
  const [failed, setFailed] = useState<string | null>(null)
  const load = useCallback(() => api<{ items: Conversation[] }>('/conversations').then((r) => {
        setItems(r.items)
        setFailed(null)
      })
      .catch((e) => setFailed((e as Error).message)), [])
  useEffect(() => {
    load()
  }, [load])
  const answer = async (id: string, close: boolean) => {
    try {
      const r = await api<{ message: string }>(`/conversations/${id}/messages`, { method: 'POST', body: { body: text[id] ?? '', close } })
      toast(r.message)
      setText({ ...text, [id]: '' })
      load()
    } catch (e) {
      toast((e as Error).message)
    }
  }
  const move = async (id: string, office: string) => {
    try {
      toast((await api<{ message: string }>(`/conversations/${id}`, { method: 'PATCH', body: { office } })).message)
      load()
    } catch (e) {
      toast((e as Error).message)
    }
  }
  if (failed) return <LoadError message={failed} onRetry={load} />
  if (!items.length) return <p className="rounded-2xl border hairline p-6 text-sm text-mute">No messages from guardians.</p>
  return (
    <ul className="grid gap-3 lg:grid-cols-2">
      {items.map((c) => {
        const late = c.status === 'open' && new Date(c.due_at) < new Date()
        return (
          <motion.li layout key={c.id} className={`rounded-2xl border p-4 ${c.status === 'closed' ? 'hairline opacity-60' : late ? 'border-coral/50' : 'hairline bg-ink-2'}`}>
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="flex items-center gap-1.5 font-mono uppercase tracking-widest text-mute">
                {c.kind === 'verify_contact' ? <PhoneOff size={12} /> : <MessageCircle size={12} />} {c.office}
              </span>
              <span className={late ? 'text-coral' : 'text-mute'}>
                {c.status === 'closed' ? 'Closed' : `Due ${new Date(c.due_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`}
              </span>
            </div>
            {c.sorted_by === 'ai' && c.office_reason && (
              <motion.p initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} className="mt-2 flex items-center gap-1.5 text-[11px] text-lilac" data-testid="sorted-by-ai">
                <Sparkles size={11} /> Sorted here: {c.office_reason}
              </motion.p>
            )}
            <p className="mt-2 font-medium">{c.subject}</p>
            {c.guardian && (
              <p className="text-xs text-mute">
                {c.guardian} {c.student && `· ${c.student}`}
              </p>
            )}
            <div className="mt-3 space-y-1.5">
              {(c.messages ?? []).map((m, i) => (
                <p key={i} className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm ${m.from_guardian ? 'bg-ink' : 'ml-auto bg-teal/15'}`}>
                  {m.body}
                </p>
              ))}
            </div>
            {c.status === 'open' && c.kind !== 'verify_contact' && (
              <label className="mt-3 flex items-center gap-2 text-[11px] text-mute">
                Wrong office? Move to
                <select value={c.office} onChange={(e) => move(c.id, e.target.value)} className="rounded-full border hairline bg-ink px-2 py-1 text-xs text-paper" aria-label="Move to office">
                  {OFFICES.map((o) => (
                    <option key={o}>{o}</option>
                  ))}
                </select>
              </label>
            )}
            {c.status === 'open' && (
              <div className="mt-3 flex gap-2">
                <input value={text[c.id] ?? ''} onChange={(e) => setText({ ...text, [c.id]: e.target.value })} placeholder="Answer" className="min-w-0 flex-1 rounded-full border hairline bg-ink px-3 py-1.5 text-sm" />
                <button disabled={!text[c.id]?.trim()} onClick={() => answer(c.id, true)} className="rounded-full bg-paper px-3 py-1.5 text-sm text-ink disabled:opacity-40">
                  Answer and close
                </button>
              </div>
            )}
          </motion.li>
        )
      })}
    </ul>
  )
}

export function Guardians({ toast }: { toast: (m: string) => void }) {
  const { can } = useSession()
  const [items, setItems] = useState<Guardian[]>([])
  const [q, setQ] = useState('')
  const [failed, setFailed] = useState<string | null>(null)
  const load = useCallback(
    () =>
      api<{ items: Guardian[] }>(`/guardians${q ? `?q=${encodeURIComponent(q)}` : ''}`)
        .then((r) => {
          setItems(r.items)
          setFailed(null)
        })
        .catch((e) => setFailed((e as Error).message)),
    [q],
  )
  useEffect(() => {
    const t = setTimeout(load, 200)
    return () => clearTimeout(t)
  }, [load])
  const act = async (fn: () => Promise<{ message: string }>) => {
    try {
      toast((await fn()).message)
      load()
    } catch (e) {
      toast((e as Error).message)
    }
  }
  if (failed) return <LoadError message={failed} onRetry={load} />
  return (
    <div>
      <div className="mb-3 flex items-center gap-2">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search guardian, student or APP number" className="w-full max-w-sm rounded-full border hairline bg-ink-2 px-4 py-2 text-sm" />
        <button onClick={load} className="rounded-full border hairline p-2" aria-label="Reload">
          <RefreshCw size={14} />
        </button>
      </div>
      <div className="overflow-x-auto rounded-2xl border hairline">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="bg-ink-2 text-left font-mono text-[10px] uppercase tracking-widest text-mute">
            <tr>
              <th className="p-3">Student</th>
              <th className="p-3">Guardian</th>
              <th className="p-3">Contact</th>
              <th className="p-3">Agreed to</th>
              <th className="p-3" />
            </tr>
          </thead>
          <tbody>
            {items.map((g) => (
              <tr key={g.link_id} className="border-t hairline">
                <td className="p-3">
                  {g.student} <span className="font-mono text-xs text-mute">{g.section ?? g.application_no}</span>
                </td>
                <td className="p-3">
                  {g.full_name} <span className="text-xs text-mute">· {g.language === 'hi' ? 'हिंदी' : 'English'}</span>
                </td>
                <td className="p-3 font-mono text-xs text-mute">{g.email}</td>
                <td className="p-3">
                  <div className="flex flex-wrap gap-1">
                    {Object.entries(g.topics)
                      .filter(([, v]) => v)
                      .map(([t]) => (
                        <span key={t} className="rounded-full bg-leaf/15 px-2 py-0.5 text-[11px] text-leaf">
                          {t}
                        </span>
                      ))}
                  </div>
                </td>
                <td className="p-3 text-right">
                  {g.guardian_status === 'blocked' ? (
                    <span className="text-xs text-coral">Blocked</span>
                  ) : g.status !== 'verified' ? (
                    can('guardian.manage') && (
                      <button onClick={() => act(() => api(`/guardian-links/${g.link_id}/verify`, { method: 'POST', body: {}, version: g.version }))} className="flex items-center gap-1 rounded-full bg-teal/20 px-3 py-1 text-xs text-teal">
                        <ShieldCheck size={12} /> Verify
                      </button>
                    )
                  ) : (
                    can('guardian.manage') && (
                      <button onClick={() => act(() => api(`/guardians/${g.guardian_id}/block`, { method: 'POST', body: { reason: 'Wrong number reported' } }))} className="text-xs text-mute hover:text-coral">
                        Wrong number
                      </button>
                    )
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
