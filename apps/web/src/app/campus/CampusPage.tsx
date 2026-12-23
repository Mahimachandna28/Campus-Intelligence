import { AnimatePresence, motion } from 'motion/react'
import { AlertTriangle, CalendarPlus, ChevronLeft, ChevronRight, Phone, Wrench } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { api, ApiError } from '../../lib/api'
import { useSession } from '../../lib/session'
import { LoadError } from '../../components/LoadError'
import { PageHeader, Sheet, Tabs, day, field, time, useToast } from '../../components/ui'

const HUE = '#FF8A5B'
const OPEN = 8 * 60
const CLOSE = 21 * 60
const SPAN = CLOSE - OPEN
const IST = 330 * 60_000

type Block = { kind: 'booking' | 'class'; booking_id: string | null; status: string; starts_at: string; ends_at: string; blocked_until: string; label: string; mine: boolean }
type Room = { id: string; code: string; name: string; type: string; capacity: number; equipment: string[]; blocks: Block[] }
type Alt = { room_id: string; room: string; capacity: number; starts_at: string; ends_at: string; why: string }
type Booking = { id: string; room: string; starts_at: string; ends_at: string; attendees: number; purpose: string; status: string; requested_by_name: string; decision_note: string | null; version: number }

const minutesIST = (iso: string) => {
  const d = new Date(new Date(iso).getTime() + IST)
  return d.getUTCHours() * 60 + d.getUTCMinutes()
}
const pct = (m: number) => `${(Math.max(0, Math.min(SPAN, m - OPEN)) / SPAN) * 100}%`
const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
const nextWeekday = () => {
  const d = new Date(Date.now() + IST)
  do d.setUTCDate(d.getUTCDate() + 1)
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6)
  return d.toISOString().slice(0, 10)
}
const shift = (date: string, n: number) => {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/** Campus Admin, CI-M5: the room calendar, service requests, and the administrator's approvals (CI-S11). */
export default function CampusPage() {
  const { can } = useSession()
  const [toast, say] = useToast()
  const tabs = [
    can('booking.request') && { id: 'rooms' as const, label: 'Rooms' },
    can('service.request') && { id: 'requests' as const, label: 'Requests' },
    can('booking.approve') && { id: 'approvals' as const, label: 'Bookings to decide' },
  ].filter(Boolean) as { id: 'rooms' | 'requests' | 'approvals'; label: string }[]
  const [tab, setTab] = useState(tabs[0]?.id ?? 'rooms')
  return (
    <div className="mx-auto max-w-[1400px] px-5 py-8 md:px-8 md:py-10">
      <PageHeader kicker="Campus desk" title={<>Rooms and repairs, <em style={{ color: HUE }}>without the guard’s notebook.</em></>} hue={HUE}>
        Every booking keeps 15 minutes for cleaning. Classes of the published timetable come first. A danger word in a request shows the emergency number at once.
      </PageHeader>
      <Tabs tabs={tabs} value={tab} onChange={setTab} id="campus-tab" hue={HUE} />
      <AnimatePresence mode="wait">
        <motion.div key={tab} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}>
          {tab === 'rooms' && <Rooms say={say} />}
          {tab === 'requests' && <Requests say={say} />}
          {tab === 'approvals' && <Approvals say={say} />}
        </motion.div>
      </AnimatePresence>
      {toast}
    </div>
  )
}

// ---------- Rooms ----------
type Draft = { room_id: string; date: string; from: string; to: string; attendees: number; purpose: string }

function Rooms({ say }: { say: (m: string, bad?: boolean) => void }) {
  const [date, setDate] = useState(nextWeekday)
  const [rooms, setRooms] = useState<Room[] | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [mine, setMine] = useState<Booking[]>([])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [drag, setDrag] = useState<{ room: string; a: number; b: number } | null>(null)
  const load = useCallback(() => {
    setFailed(null)
    api<{ rooms: Room[] }>(`/campus/day?date=${date}`)
      .then((r) => setRooms(r.rooms))
      .catch((e) => setFailed((e as Error).message))
    api<{ items: Booking[] }>('/campus/bookings?mine=1').then((r) => setMine(r.items)).catch(() => setMine([]))
  }, [date])
  useEffect(load, [load])

  const at = (e: React.PointerEvent, el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    const m = OPEN + ((e.clientX - r.left) / r.width) * SPAN
    return Math.round(m / 15) * 15
  }
  if (failed) return <LoadError message={failed} onRetry={load} />
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center rounded-full border hairline">
          <button aria-label="Previous day" onClick={() => setDate((d) => shift(d, -1))} className="p-2 text-mute hover:text-paper">
            <ChevronLeft size={16} />
          </button>
          <input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} className="bg-transparent px-1 py-1.5 font-mono text-sm outline-none" />
          <button aria-label="Next day" onClick={() => setDate((d) => shift(d, 1))} className="p-2 text-mute hover:text-paper">
            <ChevronRight size={16} />
          </button>
        </div>
        <span className="flex items-center gap-3 text-xs text-mute">
          <i className="h-3 w-5 rounded bg-lilac/70" /> Class
          <i className="h-3 w-5 rounded bg-paper/25" /> Booked
          <i className="h-3 w-5 rounded" style={{ background: HUE }} /> Yours
          <i className="cleaning h-3 w-5 rounded" /> Cleaning
        </span>
        <button onClick={() => setDraft({ room_id: rooms?.[0]?.id ?? '', date, from: '10:00', to: '11:00', attendees: 20, purpose: '' })} className="ml-auto flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-medium text-ink" style={{ background: HUE }}>
          <CalendarPlus size={15} /> Book a room
        </button>
      </div>
      <p className="text-xs text-mute">Drag across a free part of a row to book it.</p>

      <div className="overflow-x-auto rounded-3xl border hairline bg-ink-2 p-3 md:p-4">
        <div className="min-w-[860px]">
          <div className="ml-40 flex justify-between pb-2 font-mono text-[10px] text-mute">
            {Array.from({ length: 14 }, (_, i) => (
              <span key={i}>{hm(OPEN + i * 60)}</span>
            ))}
          </div>
          {!rooms && Array.from({ length: 6 }, (_, i) => <div key={i} className="mb-1.5 h-11 animate-pulse rounded-xl bg-ink-3" />)}
          {rooms?.map((r, ri) => (
            <motion.div key={r.id} initial={{ opacity: 0, x: -12 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: ri * 0.03 }} className="mb-1.5 flex items-stretch gap-2">
              <div className="w-38 shrink-0 truncate pr-2 text-sm">
                {r.name}
                <span className="block font-mono text-[10px] text-mute">
                  {r.capacity} seats{r.type !== 'classroom' ? ' · needs approval' : ''}
                </span>
              </div>
              <div
                className="relative h-11 flex-1 cursor-crosshair touch-none rounded-xl bg-ink-3/70"
                onPointerDown={(e) => {
                  if ((e.target as HTMLElement).dataset.block) return
                  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
                  const m = at(e, e.currentTarget)
                  setDrag({ room: r.id, a: m, b: m + 60 })
                }}
                onPointerMove={(e) => drag?.room === r.id && e.buttons && setDrag({ ...drag, b: Math.max(drag.a + 30, at(e, e.currentTarget)) })}
                onPointerUp={() => {
                  if (!drag || drag.room !== r.id) return
                  setDraft({ room_id: r.id, date, from: hm(drag.a), to: hm(Math.min(CLOSE, drag.b)), attendees: Math.min(r.capacity, 20), purpose: '' })
                  setDrag(null)
                }}
              >
                {Array.from({ length: 13 }, (_, i) => (
                  <span key={i} className="pointer-events-none absolute inset-y-0 w-px bg-paper/5" style={{ left: pct(OPEN + (i + 1) * 60) }} />
                ))}
                {r.blocks.map((b, i) => {
                  const s = minutesIST(b.starts_at)
                  const e = minutesIST(b.ends_at)
                  const c = minutesIST(b.blocked_until)
                  const bg = b.kind === 'class' ? 'rgba(183,156,255,.7)' : b.mine ? HUE : 'rgba(242,235,221,.25)'
                  return (
                    <motion.div key={i} data-block="1" title={`${b.label} · ${time(b.starts_at)}–${time(b.ends_at)}${b.status === 'requested' ? ' · waiting for approval' : ''}`} initial={{ scaleX: 0 }} animate={{ scaleX: 1 }} transition={{ delay: 0.15 + i * 0.04, type: 'spring', stiffness: 200, damping: 24 }} className="absolute inset-y-1 flex origin-left overflow-hidden rounded-lg" style={{ left: pct(s), width: `calc(${pct(c)} - ${pct(s)})` }}>
                      <span data-block="1" className={`flex min-w-0 flex-1 items-center truncate px-2 text-[11px] ${b.kind === 'class' || b.mine ? 'text-ink' : 'text-paper'} ${b.status === 'requested' ? 'opacity-70' : ''} ${b.status === 'at_risk' ? 'animate-pulse' : ''}`} style={{ background: bg, flexBasis: `${((e - s) / Math.max(1, c - s)) * 100}%` }}>
                        {b.label}
                      </span>
                      {c > e && <span data-block="1" className="cleaning shrink-0" style={{ flexBasis: `${((c - e) / (c - s)) * 100}%` }} />}
                    </motion.div>
                  )
                })}
                {drag?.room === r.id && <motion.div layout className="pointer-events-none absolute inset-y-1 rounded-lg border-2 border-dashed" style={{ left: pct(drag.a), width: `calc(${pct(drag.b)} - ${pct(drag.a)})`, borderColor: HUE, background: `${HUE}33` }} />}
              </div>
            </motion.div>
          ))}
        </div>
      </div>

      <section>
        <h2 className="mb-3 font-display text-2xl">Your bookings</h2>
        {!mine.length && <p className="rounded-2xl border hairline p-6 text-sm text-mute">No bookings yet.</p>}
        <ul className="grid grid-cols-1 gap-2 md:grid-cols-2">
          {mine.map((b) => (
            <li key={b.id} className="flex items-center gap-3 rounded-2xl border hairline bg-ink-2 p-4">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">{b.purpose}</p>
                <p className="font-mono text-[11px] text-mute">
                  {b.room} · {day(b.starts_at)} {time(b.starts_at)}–{time(b.ends_at)}
                </p>
                {b.decision_note && <p className="mt-1 text-xs text-coral">{b.decision_note}</p>}
              </div>
              <span className={`rounded-full px-2 py-0.5 font-mono text-[10px] uppercase ${b.status === 'confirmed' ? 'bg-leaf/20 text-leaf' : b.status === 'at_risk' || b.status === 'rejected' ? 'bg-coral/20 text-coral' : 'bg-paper/10 text-mute'}`}>{b.status.replace('_', ' ')}</span>
              {['requested', 'confirmed', 'at_risk'].includes(b.status) && (
                <button
                  onClick={async () => {
                    try {
                      say((await api<{ message: string }>(`/campus/bookings/${b.id}/cancel`, { method: 'POST', body: {} })).message)
                      load()
                    } catch (e) {
                      say((e as Error).message, true)
                    }
                  }}
                  className="text-xs text-mute underline hover:text-paper"
                >
                  Cancel
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>
      <BookingSheet key={draft ? `${draft.room_id}${draft.date}${draft.from}${draft.to}` : 'closed'} draft={draft} rooms={rooms ?? []} onClose={() => setDraft(null)} onDone={(m) => { say(m); setDraft(null); load() }} />
    </div>
  )
}

function BookingSheet({ draft, rooms, onClose, onDone }: { draft: Draft | null; rooms: Room[]; onClose: () => void; onDone: (m: string) => void }) {
  // Remounted (by key) for every new draft, so the form starts from it.
  const [d, setD] = useState<Draft | null>(draft)
  const [refused, setRefused] = useState<{ message: string; alternatives: Alt[] } | null>(null)
  const [busy, setBusy] = useState(false)
  const send = async (x: Draft) => {
    setBusy(true)
    setRefused(null)
    try {
      const r = await api<{ message: string }>('/campus/bookings', { method: 'POST', body: { room_id: x.room_id, starts_at: `${x.date}T${x.from}:00+05:30`, ends_at: `${x.date}T${x.to}:00+05:30`, attendees: x.attendees, purpose: x.purpose } })
      onDone(r.message)
    } catch (e) {
      if (e instanceof ApiError && e.code === 'ROOM_TAKEN') setRefused({ message: e.message, alternatives: (e.extra.alternatives as Alt[]) ?? [] })
      else setRefused({ message: (e as Error).message, alternatives: [] })
    } finally {
      setBusy(false)
    }
  }
  const room = rooms.find((r) => r.id === d?.room_id)
  return (
    <Sheet open={!!d} onClose={onClose} title="Book a room" hue={HUE}>
      {d && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            send(d)
          }}
          className="space-y-3 text-sm"
        >
          <label className="block">
            <span className="text-xs text-mute">Room</span>
            <select value={d.room_id} onChange={(e) => setD({ ...d, room_id: e.target.value })} className={field}>
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} · {r.capacity} seats
                </option>
              ))}
            </select>
          </label>
          <div className="grid grid-cols-3 gap-2">
            <label className="col-span-3 block sm:col-span-1">
              <span className="text-xs text-mute">Date</span>
              <input type="date" value={d.date} onChange={(e) => setD({ ...d, date: e.target.value })} className={field} />
            </label>
            <label className="block">
              <span className="text-xs text-mute">From</span>
              <input type="time" step={900} value={d.from} onChange={(e) => setD({ ...d, from: e.target.value })} className={field} />
            </label>
            <label className="block">
              <span className="text-xs text-mute">To</span>
              <input type="time" step={900} value={d.to} onChange={(e) => setD({ ...d, to: e.target.value })} className={field} />
            </label>
          </div>
          <label className="block">
            <span className="text-xs text-mute">People {room && `(at most ${room.capacity})`}</span>
            <input type="number" min={1} value={d.attendees} onChange={(e) => setD({ ...d, attendees: Number(e.target.value) })} className={field} />
          </label>
          <label className="block">
            <span className="text-xs text-mute">Purpose</span>
            <input required minLength={5} maxLength={200} value={d.purpose} onChange={(e) => setD({ ...d, purpose: e.target.value })} placeholder="Employer talk for final-year students" className={field} />
          </label>
          <AnimatePresence>
            {refused && (
              <motion.div initial={{ opacity: 0, x: 0 }} animate={{ opacity: 1, x: [0, -8, 8, -4, 0] }} exit={{ opacity: 0 }} className="rounded-2xl border border-coral/40 bg-coral/10 p-3" role="alert">
                <p className="text-coral">{refused.message}</p>
                {refused.alternatives.length > 0 && <p className="mt-2 text-xs text-mute">Two ways out:</p>}
                <div className="mt-2 grid gap-2">
                  {refused.alternatives.map((a) => (
                    <motion.button
                      key={a.why}
                      type="button"
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      onClick={() => {
                        const next = { ...d, room_id: a.room_id, from: time(a.starts_at), to: time(a.ends_at) }
                        setD(next)
                        send(next)
                      }}
                      className="flex items-center justify-between rounded-xl bg-ink px-3 py-2 text-left hover:bg-ink-3"
                    >
                      <span>
                        {a.why}
                        <span className="block font-mono text-[10px] text-mute">
                          {time(a.starts_at)}–{time(a.ends_at)} · {a.capacity} seats
                        </span>
                      </span>
                      <span className="rounded-full px-3 py-1 text-xs font-medium text-ink" style={{ background: HUE }}>
                        Take this
                      </span>
                    </motion.button>
                  ))}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
          <button disabled={busy} className="w-full rounded-full py-2.5 font-medium text-ink disabled:opacity-50" style={{ background: HUE }}>
            {busy ? 'Checking the room…' : room?.type === 'classroom' ? 'Book' : 'Request'}
          </button>
        </form>
      )}
    </Sheet>
  )
}

// ---------- Requests ----------
type Req = {
  id: string
  request_no: string
  category: string
  location: string
  description: string
  priority: 'critical' | 'high' | 'normal' | 'low'
  priority_reason: string
  emergency: boolean
  respond_by: string
  resolve_by: string
  status: string
  technician: string | null
  requested_by_name: string
  requested_by: string
  also_reported: number
  overdue: boolean
  waiting_for_staff: boolean
  version: number
  created_at: string
}
type Detail = Req & { events: { kind: string; note: string | null; created_at: string; by: string | null }[]; can_reopen: boolean }
const CATS = [
  ['electrical', 'Electrical'],
  ['plumbing', 'Plumbing'],
  ['it_av', 'Projector / IT'],
  ['furniture', 'Furniture'],
  ['cleaning', 'Cleaning'],
  ['painting', 'Painting'],
  ['other', 'Other'],
] as const
const STEPS = ['received', 'assigned', 'in_progress', 'resolved'] as const
const PRIORITY: Record<string, string> = { critical: 'bg-coral text-ink', high: 'bg-marigold text-ink', normal: 'bg-paper/15 text-paper', low: 'bg-paper/5 text-mute' }

function Requests({ say }: { say: (m: string, bad?: boolean) => void }) {
  const { can } = useSession()
  const admin = can('service.manage')
  const [items, setItems] = useState<Req[] | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [emergency, setEmergency] = useState<{ label: string; phone: string; note: string } | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [techs, setTechs] = useState<{ id: string; full_name: string; trade: string; available: boolean; open: number }[]>([])
  const load = useCallback(() => {
    api<{ items: Req[] }>('/service-requests')
      .then((r) => {
        setItems(r.items)
        setFailed(null)
      })
      .catch((e) => setFailed((e as Error).message))
    if (admin) api<{ items: typeof techs }>('/campus/technicians').then((r) => setTechs(r.items)).catch(() => {})
  }, [admin])
  useEffect(load, [load])
  if (failed) return <LoadError message={failed} onRetry={load} />
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
      <div className="min-w-0 space-y-3 lg:order-1">
        <AnimatePresence>
          {emergency && (
            <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }} role="alert" className="relative overflow-hidden rounded-3xl bg-coral p-5 text-ink">
              <span className="absolute -right-6 -top-6 h-28 w-28 animate-ping rounded-full bg-ink/10" />
              <p className="flex items-center gap-2 font-mono text-xs uppercase tracking-widest">
                <AlertTriangle size={14} /> Danger reported
              </p>
              <p className="mt-2 font-display text-3xl">
                <Phone className="mr-2 inline" size={24} />
                {emergency.phone}
              </p>
              <p className="text-sm">
                {emergency.label}. {emergency.note}
              </p>
              <button onClick={() => setEmergency(null)} className="mt-3 text-xs underline">
                I have called
              </button>
            </motion.div>
          )}
        </AnimatePresence>
        <h2 className="font-display text-2xl">{admin ? 'All open requests' : 'Your requests'}</h2>
        {!items && Array.from({ length: 3 }, (_, i) => <div key={i} className="h-28 animate-pulse rounded-3xl bg-ink-2" />)}
        {items && !items.length && <p className="rounded-2xl border hairline p-6 text-sm text-mute">Nothing reported. Use the form to report a problem.</p>}
        {items?.map((r, i) => (
          <motion.article key={r.id} layout initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.03 }} className="rounded-3xl border hairline bg-ink-2 p-5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs text-mute">{r.request_no}</span>
              <span className={`rounded-full px-2 py-0.5 font-mono text-[10px] uppercase ${PRIORITY[r.priority]}`}>{r.priority}</span>
              {r.overdue && <span className="rounded-full bg-coral/20 px-2 py-0.5 font-mono text-[10px] uppercase text-coral">overdue</span>}
              {r.waiting_for_staff && <span className="rounded-full bg-marigold/20 px-2 py-0.5 font-mono text-[10px] uppercase text-marigold">waiting for staff</span>}
              {r.also_reported > 0 && <span className="font-mono text-[10px] text-mute">+{r.also_reported} reported the same</span>}
              <button onClick={() => setOpen(r.id)} className="ml-auto text-xs text-mute underline hover:text-paper">
                History
              </button>
            </div>
            <p className="mt-2">{r.description}</p>
            <p className="text-xs text-mute">
              {r.location} · {r.priority_reason} · solve by {day(r.resolve_by)} {time(r.resolve_by)}
              {admin && ` · reported by ${r.requested_by_name}`}
            </p>
            <StatusLine status={r.status} />
            {admin && <AdminActions r={r} techs={techs} say={say} reload={load} />}
            {!admin && r.status === 'resolved' && <OwnerActions r={r} say={say} reload={load} />}
          </motion.article>
        ))}
      </div>
      <ReportForm say={say} onEmergency={setEmergency} onSent={load} />
      <HistorySheet id={open} onClose={() => setOpen(null)} />
    </div>
  )
}

/** The request as a line from Received to Solved (§6.5 J). */
function StatusLine({ status }: { status: string }) {
  const at = status === 'closed' ? 3 : status === 'reopened' ? 0 : Math.max(0, STEPS.indexOf(status as (typeof STEPS)[number]))
  const labels = ['Received', 'Assigned', 'In progress', 'Solved']
  return (
    <div className="mt-4">
      <div className="relative h-1.5 rounded-full bg-paper/10">
        <motion.div className="absolute inset-y-0 left-0 rounded-full" style={{ background: status === 'reopened' ? 'var(--color-coral)' : HUE }} initial={{ width: 0 }} animate={{ width: `${(at / 3) * 100}%` }} transition={{ duration: 0.9, ease: [0.16, 1, 0.3, 1] }} />
        {labels.map((_, i) => (
          <motion.span key={i} className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-ink-2" style={{ left: `${(i / 3) * 100}%`, background: i <= at ? HUE : 'var(--color-ink-3)' }} animate={i === at ? { scale: [1, 1.35, 1] } : {}} transition={{ repeat: i === at && status !== 'closed' ? Infinity : 0, duration: 1.6 }} />
        ))}
      </div>
      <div className="mt-2 flex justify-between font-mono text-[10px] text-mute">
        {labels.map((l, i) => (
          <span key={l} className={i <= at ? 'text-paper' : ''}>
            {status === 'reopened' && i === 0 ? 'Reopened' : status === 'closed' && i === 3 ? 'Confirmed' : l}
          </span>
        ))}
      </div>
    </div>
  )
}

function AdminActions({ r, techs, say, reload }: { r: Req; techs: { id: string; full_name: string; trade: string; available: boolean; open: number }[]; say: (m: string, bad?: boolean) => void; reload: () => void }) {
  const [note, setNote] = useState('')
  const act = async (path: string, body: object) => {
    try {
      say((await api<{ message: string }>(`/service-requests/${r.id}/${path}`, { method: 'POST', body, version: r.version })).message)
      setNote('')
      reload()
    } catch (e) {
      say((e as Error).message, true)
    }
  }
  if (r.status === 'closed') return null
  return (
    <div className="mt-4 flex flex-wrap items-center gap-2 border-t hairline pt-3 text-xs">
      <Wrench size={13} className="text-mute" />
      <select aria-label="Assign technician" value="" onChange={(e) => e.target.value && act('assign', { technician_id: e.target.value })} className="rounded-full border hairline bg-ink px-2 py-1">
        <option value="">{r.technician ? `With ${r.technician} · reassign` : 'Assign a technician'}</option>
        {techs.map((t) => (
          <option key={t.id} value={t.id} disabled={!t.available}>
            {t.full_name} · {t.trade.replace('_', '/')} · {t.available ? `${t.open} open` : 'not available'}
          </option>
        ))}
      </select>
      {r.technician && r.status !== 'in_progress' && r.status !== 'resolved' && (
        <button onClick={() => act('progress', { status: 'in_progress' })} className="rounded-full border hairline px-3 py-1 hover:border-paper/40">
          Work started
        </button>
      )}
      {r.technician && r.status !== 'resolved' && (
        <>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What was done" className="min-w-0 flex-1 rounded-full border hairline bg-ink px-3 py-1" />
          <button onClick={() => act('progress', { status: 'resolved', note })} className="rounded-full px-3 py-1 font-medium text-ink" style={{ background: HUE }}>
            Mark solved
          </button>
        </>
      )}
      <select aria-label="Change priority" value="" onChange={(e) => e.target.value && act('priority', { priority: e.target.value, reason: 'Changed by the campus administrator after checking' })} className="rounded-full border hairline bg-ink px-2 py-1">
        <option value="">Priority…</option>
        {['critical', 'high', 'normal', 'low'].filter((p) => p !== r.priority).map((p) => (
          <option key={p} value={p}>
            Make it {p}
          </option>
        ))}
      </select>
    </div>
  )
}

function OwnerActions({ r, say, reload }: { r: Req; say: (m: string, bad?: boolean) => void; reload: () => void }) {
  const [note, setNote] = useState('')
  const act = async (path: 'confirm' | 'reopen') => {
    try {
      say((await api<{ message: string }>(`/service-requests/${r.id}/${path}`, { method: 'POST', body: note ? { note } : {} })).message)
      reload()
    } catch (e) {
      say((e as Error).message, true)
    }
  }
  return (
    <div className="mt-4 flex flex-wrap items-center gap-2 border-t hairline pt-3 text-xs">
      <span className="text-mute">Is it fixed?</span>
      <button onClick={() => act('confirm')} className="rounded-full bg-leaf px-3 py-1 font-medium text-ink">
        Yes, close it
      </button>
      <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What is still wrong" className="min-w-0 flex-1 rounded-full border hairline bg-ink px-3 py-1" />
      <button onClick={() => act('reopen')} className="rounded-full border border-coral/50 px-3 py-1 text-coral">
        Reopen
      </button>
    </div>
  )
}

function HistorySheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const [d, setD] = useState<Detail | null>(null)
  useEffect(() => {
    setD(null)
    if (id) api<Detail>(`/service-requests/${id}`).then(setD).catch(() => onClose())
  }, [id, onClose])
  return (
    <Sheet open={!!id} onClose={onClose} title={d?.request_no ?? 'History'} hue={HUE}>
      {!d && <div className="h-40 animate-pulse rounded-2xl bg-ink-3" />}
      {d && (
        <ol className="relative space-y-4 border-l hairline pl-5">
          {d.events.map((e, i) => (
            <motion.li key={i} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.06 }} className="relative">
              <span className="absolute -left-[26px] top-1 h-3 w-3 rounded-full" style={{ background: e.kind === 'reopened' ? 'var(--color-coral)' : HUE }} />
              <p className="text-sm capitalize">{e.kind.replace('_', ' ')}</p>
              {e.note && <p className="text-xs text-paper/80">{e.note}</p>}
              <p className="font-mono text-[10px] text-mute">
                {day(e.created_at)} {time(e.created_at)}
                {e.by ? ` · ${e.by}` : ''}
              </p>
            </motion.li>
          ))}
        </ol>
      )}
    </Sheet>
  )
}

/** Three steps: place, problem, send (§6.5 J). */
function ReportForm({ say, onEmergency, onSent }: { say: (m: string, bad?: boolean) => void; onEmergency: (e: { label: string; phone: string; note: string }) => void; onSent: () => void }) {
  const [step, setStep] = useState(0)
  const [rooms, setRooms] = useState<{ id: string; name: string }[]>([])
  const [f, setF] = useState({ room_id: '', location: '', category: '', description: '' })
  const [similar, setSimilar] = useState<{ id: string; request_no: string; description: string; status: string }[] | null>(null)
  useEffect(() => {
    api<{ items: { id: string; name: string }[] }>('/campus/rooms').then((r) => setRooms(r.items)).catch(() => {})
  }, [])
  const send = async (anyway = false) => {
    try {
      const r = await api<{ message: string; emergency_contact: { label: string; phone: string; note: string } | null }>('/service-requests', {
        method: 'POST',
        body: { category: f.category, description: f.description, ...(f.room_id ? { room_id: f.room_id } : { location: f.location }), report_anyway: anyway },
      })
      if (r.emergency_contact) onEmergency(r.emergency_contact)
      say(r.message)
      setF({ room_id: '', location: '', category: '', description: '' })
      setSimilar(null)
      setStep(0)
      onSent()
    } catch (e) {
      if (e instanceof ApiError && e.code === 'SIMILAR_OPEN') setSimilar(e.extra.open as typeof similar)
      else say((e as Error).message, true)
    }
  }
  const place = f.room_id ? rooms.find((r) => r.id === f.room_id)?.name : f.location
  return (
    <aside className="h-fit rounded-3xl border hairline bg-ink-2 p-5 lg:sticky lg:top-6 lg:order-2">
      <h2 className="font-display text-2xl">Report a problem</h2>
      <div className="mt-3 flex gap-1">
        {['Place', 'Problem', 'Send'].map((s, i) => (
          <span key={s} className="h-1 flex-1 rounded-full bg-paper/10">
            <motion.span className="block h-full rounded-full" style={{ background: HUE }} animate={{ width: i <= step ? '100%' : '0%' }} />
          </span>
        ))}
      </div>
      <AnimatePresence mode="wait">
        <motion.div key={step} initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} className="mt-4 space-y-3 text-sm">
          {step === 0 && (
            <>
              <p className="text-mute">Where is it?</p>
              <select value={f.room_id} onChange={(e) => setF({ ...f, room_id: e.target.value, location: '' })} className={field}>
                <option value="">Not a room in the list</option>
                {rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
              {!f.room_id && <input value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} placeholder="e.g. Annexe washroom, first floor" className={field} />}
              <button disabled={!place || place.length < 2} onClick={() => setStep(1)} className="w-full rounded-full py-2 font-medium text-ink disabled:opacity-40" style={{ background: HUE }}>
                Next
              </button>
            </>
          )}
          {step === 1 && (
            <>
              <p className="text-mute">What kind of problem?</p>
              <div className="flex flex-wrap gap-1.5">
                {CATS.map(([id, label]) => (
                  <button key={id} onClick={() => setF({ ...f, category: id })} className={`rounded-full border px-3 py-1 text-xs ${f.category === id ? 'border-transparent text-ink' : 'hairline text-mute'}`} style={f.category === id ? { background: HUE } : {}}>
                    {label}
                  </button>
                ))}
              </div>
              <textarea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} rows={4} placeholder="What do you see? e.g. Spark from the switch near the door" className={field} />
              <div className="flex gap-2">
                <button onClick={() => setStep(0)} className="rounded-full border hairline px-4 py-2 text-mute">
                  Back
                </button>
                <button disabled={!f.category || f.description.trim().length < 5} onClick={() => setStep(2)} className="flex-1 rounded-full py-2 font-medium text-ink disabled:opacity-40" style={{ background: HUE }}>
                  Next
                </button>
              </div>
            </>
          )}
          {step === 2 && (
            <>
              <dl className="space-y-1 rounded-2xl bg-ink p-3 text-xs">
                <div className="flex justify-between gap-3">
                  <dt className="text-mute">Place</dt>
                  <dd>{place}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-mute">Problem</dt>
                  <dd>{CATS.find(([id]) => id === f.category)?.[1]}</dd>
                </div>
                <p className="pt-1 text-paper/80">{f.description}</p>
              </dl>
              <p className="text-xs text-mute">Rules set the priority and the target time. If anything is dangerous, call campus security as well: a form is not an emergency service.</p>
              {similar && (
                <div className="rounded-2xl border border-marigold/40 bg-marigold/10 p-3 text-xs">
                  <p>Someone already reported this. Join their request to see its progress:</p>
                  {similar.map((s) => (
                    <button
                      key={s.id}
                      onClick={async () => {
                        try {
                          say((await api<{ message: string }>(`/service-requests/${s.id}/join`, { method: 'POST', body: {} })).message)
                          setSimilar(null)
                          setStep(0)
                          onSent()
                        } catch (e) {
                          say((e as Error).message, true)
                        }
                      }}
                      className="mt-2 block w-full rounded-xl bg-ink px-3 py-2 text-left hover:bg-ink-3"
                    >
                      <span className="font-mono text-mute">{s.request_no}</span> {s.description} <span className="text-marigold">Join</span>
                    </button>
                  ))}
                  <button onClick={() => send(true)} className="mt-2 underline">
                    Mine is different: report anyway
                  </button>
                </div>
              )}
              <div className="flex gap-2">
                <button onClick={() => setStep(1)} className="rounded-full border hairline px-4 py-2 text-mute">
                  Back
                </button>
                <button onClick={() => send(false)} className="flex-1 rounded-full py-2 font-medium text-ink" style={{ background: HUE }}>
                  Send
                </button>
              </div>
            </>
          )}
        </motion.div>
      </AnimatePresence>
    </aside>
  )
}

// ---------- Approvals ----------
function Approvals({ say }: { say: (m: string, bad?: boolean) => void }) {
  const [items, setItems] = useState<Booking[] | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [notes, setNotes] = useState<Record<string, string>>({})
  const load = useCallback(() => {
    Promise.all([api<{ items: Booking[] }>('/campus/bookings?status=requested'), api<{ items: Booking[] }>('/campus/bookings?status=at_risk')])
      .then(([a, b]) => {
        setItems([...b.items, ...a.items])
        setFailed(null)
      })
      .catch((e) => setFailed((e as Error).message))
  }, [])
  useEffect(load, [load])
  if (failed) return <LoadError message={failed} onRetry={load} />
  if (!items) return <div className="h-40 animate-pulse rounded-3xl bg-ink-2" />
  if (!items.length) return <p className="rounded-3xl border hairline bg-ink-2 p-10 text-center text-mute">No bookings wait for you.</p>
  const decide = async (b: Booking, decision: 'approve' | 'reject') => {
    try {
      say((await api<{ message: string }>(`/campus/bookings/${b.id}/decision`, { method: 'POST', body: { decision, ...(notes[b.id] ? { note: notes[b.id] } : {}) }, version: b.version })).message)
      load()
    } catch (e) {
      say((e as Error).message, true)
    }
  }
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      <AnimatePresence>
        {items.map((b) => (
          <motion.article key={b.id} layout exit={{ opacity: 0, scale: 0.95 }} className={`rounded-3xl border bg-ink-2 p-5 ${b.status === 'at_risk' ? 'border-coral/50' : 'hairline'}`}>
            {b.status === 'at_risk' && <p className="mb-2 font-mono text-[10px] uppercase tracking-widest text-coral">At risk: {b.decision_note}</p>}
            <p className="font-display text-xl">{b.purpose}</p>
            <p className="text-xs text-mute">
              {b.room} · {day(b.starts_at)} {time(b.starts_at)}–{time(b.ends_at)} · {b.attendees} people · {b.requested_by_name}
            </p>
            <input value={notes[b.id] ?? ''} onChange={(e) => setNotes({ ...notes, [b.id]: e.target.value })} placeholder="Note (needed to reject)" className={`${field} mt-3`} />
            <div className="mt-3 flex gap-2">
              <button onClick={() => decide(b, 'approve')} className="flex-1 rounded-full bg-leaf py-2 text-sm font-medium text-ink">
                Approve
              </button>
              <button onClick={() => decide(b, 'reject')} className="flex-1 rounded-full border border-coral/50 py-2 text-sm text-coral">
                Reject
              </button>
            </div>
          </motion.article>
        ))}
      </AnimatePresence>
    </div>
  )
}
