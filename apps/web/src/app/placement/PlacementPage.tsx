import { AnimatePresence, motion } from 'motion/react'
import { Briefcase, Check, Download, Plus, Scale, ShieldCheck, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { api } from '../../lib/api'
import { useSession } from '../../lib/session'
import { LoadError } from '../../components/LoadError'
import { PageHeader, Ring, Sheet, Tabs, field, rupees, useToast } from '../../components/ui'

const HUE = 'var(--color-leaf)'

type Line = { skill: string; weight: number; must: boolean; level: number; evidence: 'verified' | 'self' | null; points: number; ok: boolean }
type Opening = { id: string; title: string; place: string; positions: number; last_date: string; pay_min_paise: number; pay_max_paise: number; status: string; version: number; employer: string; employer_status: string; matched: number; ready: number; applied: number; shortlisted: number }
type Row = { student_id: string; student_no: string; name: string; programme: string; score: number; must_ok: boolean; explanation: string; details: { lines: Line[]; missing_must: string[]; to_improve: string[]; summary: string }; application_id: string | null; application_status: string | null; shortlist: 'add' | 'remove' | null; shortlist_reason: string | null }
type Detail = Opening & { formula: string; skills: { skill: string; weight: number; must: boolean; min_level: number }[]; matches: Row[]; shares: { created_at: string; students: number; fields: string[] }[] }

/** Placement, CI-M8: skills against openings, with consent checked on every read (CI-S12). */
export default function PlacementPage() {
  const { can } = useSession()
  const [toast, say] = useToast()
  const officer = can('placement.manage')
  const registrar = can('employer.approve')
  const student = can('placement.self')
  type T = 'openings' | 'employers' | 'me'
  const tabs = [officer && { id: 'openings' as T, label: 'Openings' }, (officer || registrar) && { id: 'employers' as T, label: officer ? 'Employers' : 'Employers to approve' }, student && { id: 'me' as T, label: 'My placement' }].filter(Boolean) as { id: T; label: string }[]
  const [tab, setTab] = useState<T>(tabs[0]?.id ?? 'me')
  return (
    <div className="mx-auto max-w-[1400px] px-5 py-8 md:px-8 md:py-10">
      <PageHeader kicker="Placement" title={<>Skills first, <em className="text-leaf">and only with consent.</em></>} hue={HUE}>
        A match is a formula you can read: weight × level, verified skills count fully. Photo, age and gender are never asked. A student who withdraws consent leaves every list at once.
      </PageHeader>
      <Tabs tabs={tabs} value={tab} onChange={setTab} id="placement-tab" hue={HUE} />
      <AnimatePresence mode="wait">
        <motion.div key={tab} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}>
          {tab === 'openings' && <Openings say={say} />}
          {tab === 'employers' && <Employers say={say} officer={officer} />}
          {tab === 'me' && <Me say={say} />}
        </motion.div>
      </AnimatePresence>
      {toast}
    </div>
  )
}

// ---------- Officer ----------
function Openings({ say }: { say: (m: string, bad?: boolean) => void }) {
  const [items, setItems] = useState<Opening[] | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const load = useCallback(() => {
    api<{ items: Opening[] }>('/placement/openings')
      .then((r) => {
        setItems(r.items)
        setFailed(null)
        setOpen((cur) => cur ?? r.items.find((o) => o.status === 'published')?.id ?? null)
      })
      .catch((e) => setFailed((e as Error).message))
  }, [])
  useEffect(load, [load])
  if (failed) return <LoadError message={failed} onRetry={load} />
  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-[340px_minmax(0,1fr)]">
      <aside className="space-y-2">
        <button onClick={() => setCreating(true)} className="flex w-full items-center justify-center gap-1.5 rounded-full bg-leaf py-2 text-sm font-medium text-ink">
          <Plus size={15} /> New opening
        </button>
        {!items && Array.from({ length: 3 }, (_, i) => <div key={i} className="h-24 animate-pulse rounded-3xl bg-ink-2" />)}
        {items?.map((o, i) => (
          <motion.button key={o.id} initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.05 }} onClick={() => setOpen(o.id)} className={`relative w-full overflow-hidden rounded-3xl border p-4 text-left ${open === o.id ? 'border-leaf/60 bg-leaf/5' : 'hairline bg-ink-2 hover:border-paper/20'}`}>
            <span className={`rounded-full px-2 py-0.5 font-mono text-[10px] uppercase ${o.status === 'published' ? 'bg-leaf/20 text-leaf' : o.status === 'draft' ? 'bg-marigold/20 text-marigold' : 'bg-paper/10 text-mute'}`}>{o.status}</span>
            <p className="mt-2 font-display text-xl leading-tight">{o.title}</p>
            <p className="text-xs text-mute">
              {o.employer}
              {o.employer_status !== 'approved' && <span className="text-marigold"> · employer {o.employer_status}</span>}
            </p>
            <p className="mt-2 font-mono text-[10px] text-mute">
              {o.matched} matched · {o.ready} with every required skill · {o.applied} applied · {o.shortlisted}/{o.positions} shortlisted
            </p>
          </motion.button>
        ))}
      </aside>
      <div className="min-w-0">{open ? <OpeningDetail key={open} id={open} say={say} reloadList={load} /> : <p className="rounded-3xl border hairline p-10 text-center text-mute">Choose an opening.</p>}</div>
      <NewOpening open={creating} onClose={() => setCreating(false)} onSaved={(m, id) => { say(m); setCreating(false); setOpen(id); load() }} />
    </div>
  )
}

function OpeningDetail({ id, say, reloadList }: { id: string; say: (m: string, bad?: boolean) => void; reloadList: () => void }) {
  const [d, setD] = useState<Detail | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [why, setWhy] = useState<Row | null>(null)
  const [decide, setDecide] = useState<{ row: Row; action: 'add' | 'remove' } | null>(null)
  const [fair, setFair] = useState(false)
  const [only, setOnly] = useState<'all' | 'applied'>('applied')
  const load = useCallback(() => {
    api<Detail>(`/placement/openings/${id}`)
      .then((r) => {
        setD(r)
        setFailed(null)
      })
      .catch((e) => setFailed((e as Error).message))
  }, [id])
  useEffect(load, [load])
  const act = async (path: string, body: object = {}, version?: number) => {
    try {
      say((await api<{ message: string }>(`/placement/${path}`, { method: 'POST', body, version })).message)
      load()
      reloadList()
    } catch (e) {
      say((e as Error).message, true)
    }
  }
  const share = async () => {
    try {
      const r = await api<{ csv: string; message: string }>(`/placement/openings/${id}/share`, { method: 'POST', body: {} })
      const url = URL.createObjectURL(new Blob([r.csv], { type: 'text/csv' }))
      const a = document.createElement('a')
      a.href = url
      a.download = `shortlist-${d?.title.replace(/\W+/g, '-').toLowerCase()}.csv`
      a.click()
      URL.revokeObjectURL(url)
      say(r.message)
      load()
    } catch (e) {
      say((e as Error).message, true)
    }
  }
  if (failed) return <LoadError message={failed} onRetry={load} />
  if (!d) return <div className="h-96 animate-pulse rounded-3xl bg-ink-2" />
  const rows = d.matches.filter((r) => only === 'all' || r.application_id)
  return (
    <section className="rounded-3xl border hairline bg-ink-2 p-5 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-3xl">{d.title}</h2>
          <p className="text-sm text-mute">
            {d.employer} · {d.place} · {d.positions} positions · {rupees(d.pay_min_paise)}–{rupees(d.pay_max_paise)} a year · last date {d.last_date}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 text-xs">
          {d.status === 'draft' && (
            <button onClick={() => act(`openings/${id}/publish`, {}, d.version)} className="rounded-full bg-leaf px-3 py-1.5 font-medium text-ink">
              Publish
            </button>
          )}
          {d.status === 'published' && (
            <>
              <button onClick={() => setFair(true)} className="flex items-center gap-1 rounded-full border hairline px-3 py-1.5 hover:border-paper/40">
                <Scale size={13} /> Fairness
              </button>
              <button onClick={share} className="flex items-center gap-1 rounded-full border hairline px-3 py-1.5 hover:border-paper/40">
                <Download size={13} /> Share shortlist
              </button>
              <button onClick={() => act(`openings/${id}/close`, {}, d.version)} className="rounded-full border border-coral/40 px-3 py-1.5 text-coral">
                Close
              </button>
            </>
          )}
        </div>
      </div>
      <div className="mt-4 flex flex-wrap gap-1.5">
        {d.skills.map((s) => (
          <span key={s.skill} className={`rounded-full px-2.5 py-1 text-xs ${s.must ? 'bg-leaf/15 text-leaf' : 'bg-paper/5 text-mute'}`}>
            {s.skill} · weight {s.weight}
            {s.must ? ` · needs ${s.min_level}/4` : ''}
          </span>
        ))}
      </div>
      <p className="mt-2 font-mono text-[10px] text-mute">{d.formula}</p>
      {d.shares.length > 0 && (
        <p className="mt-1 text-[11px] text-mute">
          Shared with the employer: {d.shares.map((s) => `${new Date(s.created_at).toLocaleDateString('en-IN')} (${s.students} students)`).join(', ')}
        </p>
      )}

      <div className="mt-5 flex items-center gap-2 text-xs">
        {(['applied', 'all'] as const).map((k) => (
          <button key={k} onClick={() => setOnly(k)} className={`rounded-full border px-3 py-1 ${only === k ? 'border-transparent bg-leaf text-ink' : 'hairline text-mute'}`}>
            {k === 'applied' ? 'Applicants' : 'Every consenting student'}
          </button>
        ))}
        <span className="ml-auto text-mute">{rows.length} shown</span>
      </div>
      <ul className="mt-3 space-y-2">
        {!rows.length && <li className="rounded-2xl border hairline p-6 text-center text-sm text-mute">{d.status === 'draft' ? 'Publish to match students.' : 'No one here yet.'}</li>}
        {rows.map((r, i) => (
          <motion.li key={r.student_id} layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i, 12) * 0.03 }} className="flex flex-wrap items-center gap-3 rounded-2xl bg-ink p-3 md:flex-nowrap">
            <Ring value={r.score} size={50} hue={r.must_ok ? 'var(--color-leaf)' : 'var(--color-marigold)'} />
            <button onClick={() => setWhy(r)} className="min-w-0 flex-1 text-left">
              <p className="truncate text-sm">
                {r.name} <span className="font-mono text-[10px] text-mute">{r.student_no} · {r.programme}</span>
              </p>
              <p className="truncate text-xs text-mute">{r.must_ok ? r.details.summary.replace(/^You have/, 'Has') : `Missing a required skill: ${r.details.missing_must.join(', ')}`}</p>
              {r.shortlist_reason && <p className="truncate text-[11px] text-paper/70">“{r.shortlist_reason}”</p>}
            </button>
            {r.application_status && <span className={`rounded-full px-2 py-0.5 font-mono text-[10px] uppercase ${r.application_status === 'shortlisted' || r.application_status === 'offer' || r.application_status === 'accepted' ? 'bg-leaf/20 text-leaf' : 'bg-paper/10 text-mute'}`}>{r.application_status}</span>}
            {d.status === 'published' && r.application_status === 'applied' && (
              <button onClick={() => setDecide({ row: r, action: 'add' })} className="flex items-center gap-1 rounded-full bg-leaf px-3 py-1 text-xs font-medium text-ink">
                <Check size={12} /> Shortlist
              </button>
            )}
            {d.status === 'published' && r.application_status === 'shortlisted' && (
              <>
                <button onClick={() => act(`applications/${r.application_id}/result`, { status: 'interview' })} className="rounded-full border hairline px-3 py-1 text-xs hover:border-paper/40">
                  Interview
                </button>
                <button onClick={() => setDecide({ row: r, action: 'remove' })} className="rounded-full border border-coral/40 p-1.5 text-coral" aria-label="Remove from shortlist">
                  <X size={12} />
                </button>
              </>
            )}
            {r.application_status === 'interview' && (
              <button onClick={() => act(`applications/${r.application_id}/result`, { status: 'offer' })} className="rounded-full border hairline px-3 py-1 text-xs hover:border-paper/40">
                Offer
              </button>
            )}
          </motion.li>
        ))}
      </ul>

      <Sheet open={!!why} onClose={() => setWhy(null)} title={why ? `${why.name}: ${Math.round(why.score)}%` : ''} hue={HUE}>
        {why && (
          <div className="space-y-3 text-sm">
            <p>{why.explanation}</p>
            <table className="w-full text-xs">
              <thead className="text-left text-mute">
                <tr>
                  <th className="py-1 font-normal">Skill</th>
                  <th className="font-normal">Weight</th>
                  <th className="font-normal">Level</th>
                  <th className="font-normal">Evidence</th>
                  <th className="text-right font-normal">Points</th>
                </tr>
              </thead>
              <tbody>
                {why.details.lines.map((l, i) => (
                  <motion.tr key={l.skill} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: i * 0.07 }} className="border-t hairline">
                    <td className="py-1.5">
                      {l.skill}
                      {l.must && <span className={l.ok ? 'text-leaf' : 'text-coral'}> · required</span>}
                    </td>
                    <td>{l.weight}</td>
                    <td>{l.level}/4</td>
                    <td className="text-mute">{l.evidence === 'verified' ? 'verified ×1' : l.evidence === 'self' ? 'own statement ×½' : 'none'}</td>
                    <td className="text-right font-mono">{l.points}</td>
                  </motion.tr>
                ))}
              </tbody>
            </table>
            <p className="font-mono text-[10px] text-mute">{d.formula}</p>
          </div>
        )}
      </Sheet>
      <ReasonSheet decide={decide} onClose={() => setDecide(null)} onSend={(reason) => decide && act(`openings/${id}/shortlist`, { student_id: decide.row.student_id, action: decide.action, reason }).then(() => setDecide(null))} />
      <FairnessSheet id={fair ? id : null} onClose={() => setFair(false)} />
    </section>
  )
}

/** No shortlist change without a reason (§6.8 AC3). */
function ReasonSheet({ decide, onClose, onSend }: { decide: { row: Row; action: 'add' | 'remove' } | null; onClose: () => void; onSend: (reason: string) => void }) {
  const [reason, setReason] = useState('')
  const quick = decide?.action === 'add' ? ['Every required skill, verified', 'Strong SQL from the lab project', 'Teacher recommendation'] : ['Student asked to be removed', 'Took another offer', 'Required skill not verified yet']
  return (
    <Sheet open={!!decide} onClose={onClose} title={decide?.action === 'add' ? `Shortlist ${decide.row.name}` : `Remove ${decide?.row.name ?? ''}`} hue={HUE}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          onSend(reason)
          setReason('')
        }}
        className="space-y-3 text-sm"
      >
        <p className="text-mute">The reason is kept with the decision and shown to the next person who looks.</p>
        <div className="flex flex-wrap gap-1.5">
          {quick.map((q) => (
            <button type="button" key={q} onClick={() => setReason(q)} className="rounded-full border hairline px-3 py-1 text-xs text-mute hover:text-paper">
              {q}
            </button>
          ))}
        </div>
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={300} placeholder="Why?" className={field} />
        <button disabled={reason.trim().length < 5} className="w-full rounded-full bg-leaf py-2.5 font-medium text-ink disabled:opacity-40">
          {decide?.action === 'add' ? 'Add to shortlist' : 'Remove'}
        </button>
      </form>
    </Sheet>
  )
}

type Group = { group: string; applied: number; shortlisted: number; rate: number; look: boolean }
function FairnessSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const [f, setF] = useState<{ applied: number; shortlisted: number; rate: number; by_programme: Group[]; by_gender: Group[] } | null>(null)
  useEffect(() => {
    setF(null)
    if (id) api<NonNullable<typeof f>>(`/placement/openings/${id}/fairness`).then(setF).catch(() => onClose())
  }, [id, onClose])
  const bars = (title: string, gs: Group[]) => (
    <div>
      <p className="mb-2 font-mono text-[11px] uppercase tracking-widest text-mute">{title}</p>
      {gs.map((g, i) => (
        <div key={g.group} className="mb-2">
          <div className="flex justify-between text-xs">
            <span>
              {g.group} {g.look && <span className="text-marigold">· look for the cause</span>}
            </span>
            <span className="font-mono text-mute">
              {g.shortlisted}/{g.applied} · {g.rate}%
            </span>
          </div>
          <div className="mt-1 h-2 rounded-full bg-paper/10">
            <motion.div className="h-full rounded-full" style={{ background: g.look ? 'var(--color-marigold)' : 'var(--color-leaf)' }} initial={{ width: 0 }} animate={{ width: `${g.rate}%` }} transition={{ delay: 0.1 + i * 0.08, duration: 0.8 }} />
          </div>
        </div>
      ))}
    </div>
  )
  return (
    <Sheet open={!!id} onClose={onClose} title="Who gets shortlisted" hue={HUE}>
      {!f && <div className="h-40 animate-pulse rounded-2xl bg-ink-3" />}
      {f && (
        <div className="space-y-5 text-sm">
          <p>
            {f.shortlisted} of {f.applied} applicants are shortlisted ({f.rate}%). Totals only, no names. A group far below the rest is a reason for a person to look, not proof.
          </p>
          {bars('By programme', f.by_programme)}
          {bars('By gender (used for these totals only)', f.by_gender)}
        </div>
      )}
    </Sheet>
  )
}

function NewOpening({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: (m: string, id: string) => void }) {
  const [employers, setEmployers] = useState<{ id: string; name: string; status: string }[]>([])
  const [f, setF] = useState({ employer_id: '', title: '', place: 'Indore', positions: 2, last_date: '', pay_min_rupees: 200000, pay_max_rupees: 300000, description: '' })
  const [skills, setSkills] = useState([{ skill: '', weight: 3, must: true, min_level: 2 }])
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    if (open) api<{ items: { id: string; name: string; status: string }[] }>('/placement/employers').then((r) => setEmployers(r.items.filter((e) => e.status !== 'rejected'))).catch(() => {})
  }, [open])
  return (
    <Sheet open={open} onClose={onClose} title="New opening" hue={HUE}>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          setErr(null)
          try {
            const r = await api<{ id: string; message: string }>('/placement/openings', { method: 'POST', body: { ...f, description: f.description || undefined, skills: skills.filter((s) => s.skill.trim()) } })
            onSaved(r.message, r.id)
          } catch (e) {
            setErr((e as Error).message)
          }
        }}
        className="space-y-3 text-sm"
      >
        <select required value={f.employer_id} onChange={(e) => setF({ ...f, employer_id: e.target.value })} className={field}>
          <option value="">Employer</option>
          {employers.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name}
              {e.status === 'pending' ? ' (waiting for the registrar)' : ''}
            </option>
          ))}
        </select>
        <input required value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Job title" className={field} />
        <div className="grid grid-cols-2 gap-2">
          <input required value={f.place} onChange={(e) => setF({ ...f, place: e.target.value })} placeholder="Place" className={field} />
          <input type="number" min={1} value={f.positions} onChange={(e) => setF({ ...f, positions: Number(e.target.value) })} className={field} aria-label="Positions" />
          <input type="number" min={1} value={f.pay_min_rupees} onChange={(e) => setF({ ...f, pay_min_rupees: Number(e.target.value) })} className={field} aria-label="Pay from (₹ a year)" />
          <input type="number" min={1} value={f.pay_max_rupees} onChange={(e) => setF({ ...f, pay_max_rupees: Number(e.target.value) })} className={field} aria-label="Pay to (₹ a year)" />
        </div>
        <label className="block">
          <span className="text-xs text-mute">Last date to apply</span>
          <input required type="date" value={f.last_date} onChange={(e) => setF({ ...f, last_date: e.target.value })} className={field} />
        </label>
        <div className="space-y-2">
          <p className="text-xs text-mute">Skills (weight 1–5; required skills need the level shown)</p>
          {skills.map((s, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 text-xs">
              <input value={s.skill} onChange={(e) => setSkills(skills.map((x, j) => (j === i ? { ...x, skill: e.target.value } : x)))} placeholder="e.g. SQL basics" className={`${field} min-w-0 flex-1`} />
              <input type="number" min={1} max={5} value={s.weight} onChange={(e) => setSkills(skills.map((x, j) => (j === i ? { ...x, weight: Number(e.target.value) } : x)))} className="w-14 rounded-xl border hairline bg-ink px-2 py-2" aria-label="Weight" />
              <label className="flex items-center gap-1">
                <input type="checkbox" checked={s.must} onChange={(e) => setSkills(skills.map((x, j) => (j === i ? { ...x, must: e.target.checked } : x)))} /> required
              </label>
            </div>
          ))}
          <button type="button" onClick={() => setSkills([...skills, { skill: '', weight: 2, must: false, min_level: 1 }])} className="text-xs text-mute underline">
            Add a skill
          </button>
        </div>
        <p className="flex items-start gap-2 rounded-xl bg-ink p-2 text-[11px] text-mute">
          <ShieldCheck size={14} className="mt-0.5 shrink-0 text-leaf" /> There is no field for photo, age, gender, religion or caste. Employers who ask are told it is not collected.
        </p>
        {err && <p className="rounded-xl bg-coral/10 p-2 text-coral">{err}</p>}
        <button className="w-full rounded-full bg-leaf py-2.5 font-medium text-ink">Save as draft</button>
      </form>
    </Sheet>
  )
}

function Employers({ say, officer }: { say: (m: string, bad?: boolean) => void; officer: boolean }) {
  type E = { id: string; name: string; city: string; contact_name: string; contact_email: string; status: string; version: number; openings?: string[]; added_by?: string }
  const [items, setItems] = useState<E[] | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [f, setF] = useState({ name: '', city: 'Indore', contact_name: '', contact_email: '' })
  const { can } = useSession()
  const load = useCallback(() => {
    api<{ items: E[] }>(officer ? '/placement/employers' : '/placement/employers/pending')
      .then((r) => {
        setItems(r.items)
        setFailed(null)
      })
      .catch((e) => setFailed((e as Error).message))
  }, [officer])
  useEffect(load, [load])
  if (failed) return <LoadError message={failed} onRetry={load} />
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
      <ul className="space-y-2">
        {!items && <li className="h-40 animate-pulse rounded-3xl bg-ink-2" />}
        {items && !items.length && <li className="rounded-3xl border hairline p-10 text-center text-mute">No employers wait for approval.</li>}
        {items?.map((e, i) => (
          <motion.li key={e.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.05 }} className="flex flex-wrap items-center gap-3 rounded-3xl border hairline bg-ink-2 p-4">
            <Briefcase size={18} className="text-leaf" />
            <div className="min-w-0 flex-1">
              <p className="font-display text-xl">{e.name}</p>
              <p className="text-xs text-mute">
                {e.city} · {e.contact_name}, {e.contact_email}
                {e.openings?.length ? ` · drafted: ${e.openings.join(', ')}` : ''}
              </p>
            </div>
            <span className={`rounded-full px-2 py-0.5 font-mono text-[10px] uppercase ${e.status === 'approved' ? 'bg-leaf/20 text-leaf' : e.status === 'pending' ? 'bg-marigold/20 text-marigold' : 'bg-coral/20 text-coral'}`}>{e.status}</span>
            {can('employer.approve') && e.status === 'pending' && (
              <div className="flex gap-2">
                {(['approve', 'reject'] as const).map((decision) => (
                  <button
                    key={decision}
                    onClick={async () => {
                      try {
                        say((await api<{ message: string }>(`/placement/employers/${e.id}/decision`, { method: 'POST', body: { decision }, version: e.version })).message)
                        load()
                      } catch (err) {
                        say((err as Error).message, true)
                      }
                    }}
                    className={decision === 'approve' ? 'rounded-full bg-leaf px-3 py-1 text-xs font-medium text-ink' : 'rounded-full border border-coral/40 px-3 py-1 text-xs text-coral'}
                  >
                    {decision === 'approve' ? 'Approve' : 'Reject'}
                  </button>
                ))}
              </div>
            )}
          </motion.li>
        ))}
      </ul>
      {officer && (
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            try {
              say((await api<{ message: string }>('/placement/employers', { method: 'POST', body: f })).message)
              setF({ name: '', city: 'Indore', contact_name: '', contact_email: '' })
              load()
            } catch (err) {
              say((err as Error).message, true)
            }
          }}
          className="h-fit space-y-2 rounded-3xl border hairline bg-ink-2 p-5 text-sm"
        >
          <h2 className="font-display text-2xl">Add an employer</h2>
          <p className="text-xs text-mute">The registrar approves an employer before any opening is published.</p>
          <input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Company name" className={field} />
          <input required value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} placeholder="City" className={field} />
          <input required value={f.contact_name} onChange={(e) => setF({ ...f, contact_name: e.target.value })} placeholder="Contact person" className={field} />
          <input required type="email" value={f.contact_email} onChange={(e) => setF({ ...f, contact_email: e.target.value })} placeholder="Contact email" className={field} />
          <button className="w-full rounded-full bg-leaf py-2 font-medium text-ink">Add</button>
        </form>
      )}
    </div>
  )
}

// ---------- Student ----------
type MyOpening = { id: string; title: string; place: string; positions: number; last_date: string; pay_min_paise: number; pay_max_paise: number; status: string; employer: string; application_status: string | null; score: number; must_ok: boolean; summary: string; explanation: string; lines: Line[] }
type Mine = { student: { student_no: string; name: string; programme: string }; consent: { valid_until: string; withdrawn_at: string | null; active: boolean } | null; skills: { skill: string; level: number; evidence: string }[]; openings: MyOpening[] }

function Me({ say }: { say: (m: string, bad?: boolean) => void }) {
  const [m, setM] = useState<Mine | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [until, setUntil] = useState(() => `${new Date().getFullYear() + 1}-06-30`)
  const [edit, setEdit] = useState<Record<string, number>>({})
  const [newSkill, setNewSkill] = useState('')
  const load = useCallback(() => {
    api<Mine>('/placement/me')
      .then((r) => {
        setM(r)
        setFailed(null)
        setEdit(Object.fromEntries(r.skills.map((s) => [s.skill, s.level])))
      })
      .catch((e) => setFailed((e as Error).message))
  }, [])
  useEffect(load, [load])
  const call = async (path: string, method: 'PUT' | 'POST', body: object) => {
    try {
      say((await api<{ message: string }>(path, { method, body })).message)
      load()
    } catch (e) {
      say((e as Error).message, true)
    }
  }
  if (failed) return <LoadError message={failed} onRetry={load} />
  if (!m) return <div className="h-80 animate-pulse rounded-3xl bg-ink-2" />
  const active = !!m.consent?.active
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[360px_minmax(0,1fr)]">
      <aside className="space-y-4">
        <div className={`rounded-3xl border p-5 ${active ? 'border-leaf/40 bg-leaf/5' : 'border-marigold/40 bg-marigold/5'}`}>
          <p className="font-mono text-[11px] uppercase tracking-widest text-mute">Your consent</p>
          <p className="mt-1 font-display text-2xl">{active ? `Shared until ${m.consent!.valid_until}` : 'Not shared'}</p>
          <p className="mt-1 text-xs text-mute">The placement office sees your skills only while you agree. Employers get only your number, name, programme, match and skills, and only if you are shortlisted.</p>
          {active ? (
            <button onClick={() => call('/placement/me/consent', 'PUT', { agree: false })} className="mt-3 rounded-full border border-coral/50 px-4 py-1.5 text-sm text-coral">
              Withdraw
            </button>
          ) : (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
              <input type="date" value={until} onChange={(e) => setUntil(e.target.value)} className="rounded-full border hairline bg-ink px-3 py-1.5" aria-label="Agree until" />
              <button onClick={() => call('/placement/me/consent', 'PUT', { agree: true, valid_until: until })} className="rounded-full bg-leaf px-4 py-1.5 font-medium text-ink">
                I agree
              </button>
            </div>
          )}
        </div>
        <div className="rounded-3xl border hairline bg-ink-2 p-5">
          <p className="font-display text-2xl">Your skills</p>
          <p className="text-xs text-mute">Levels 0–4. What you state yourself counts half until a teacher verifies it.</p>
          <ul className="mt-3 space-y-2">
            {Object.entries(edit).map(([skill, level]) => {
              const verified = m.skills.find((s) => s.skill === skill)?.evidence === 'verified'
              return (
                <li key={skill} className="flex items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1 truncate">
                    {skill} {verified && <ShieldCheck size={12} className="inline text-leaf" aria-label="verified" />}
                  </span>
                  <div className="flex gap-0.5">
                    {[1, 2, 3, 4].map((n) => (
                      <button key={n} onClick={() => setEdit({ ...edit, [skill]: n === level ? n - 1 : n })} aria-label={`${skill} level ${n}`} className="h-4 w-4 rounded-sm" style={{ background: n <= level ? 'var(--color-leaf)' : 'color-mix(in oklab, var(--color-paper) 10%, transparent)' }} />
                    ))}
                  </div>
                </li>
              )
            })}
          </ul>
          <div className="mt-3 flex gap-2">
            <input value={newSkill} onChange={(e) => setNewSkill(e.target.value)} placeholder="Add a skill" className={`${field} min-w-0 flex-1`} />
            <button
              onClick={() => {
                if (newSkill.trim()) setEdit({ ...edit, [newSkill.trim()]: 2 })
                setNewSkill('')
              }}
              className="rounded-full border hairline px-3 text-sm"
            >
              Add
            </button>
          </div>
          <button onClick={() => call('/placement/me/skills', 'PUT', { skills: Object.entries(edit).filter(([s, l]) => m.skills.find((x) => x.skill === s)?.level !== l || !m.skills.find((x) => x.skill === s)).map(([skill, level]) => ({ skill, level })) })} className="mt-3 w-full rounded-full bg-leaf py-2 text-sm font-medium text-ink">
            Save skills
          </button>
        </div>
      </aside>
      <div className="min-w-0 space-y-3">
        <h2 className="font-display text-3xl">Openings for {m.student.programme}</h2>
        {!active && <p className="rounded-3xl border hairline p-8 text-center text-mute">Agree to placement use to see openings and how you match.</p>}
        {active && !m.openings.length && <p className="rounded-3xl border hairline p-8 text-center text-mute">No openings for your programme right now.</p>}
        {m.openings.map((o, i) => (
          <motion.article key={o.id} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.06 }} className="flex flex-wrap gap-4 rounded-3xl border hairline bg-ink-2 p-5">
            <Ring value={o.score} size={72} hue={o.must_ok ? 'var(--color-leaf)' : 'var(--color-marigold)'} />
            <div className="min-w-0 flex-1">
              <p className="font-display text-2xl leading-tight">{o.title}</p>
              <p className="text-xs text-mute">
                {o.employer} · {o.place} · {rupees(o.pay_min_paise)}–{rupees(o.pay_max_paise)} a year · apply by {o.last_date}
              </p>
              <p className="mt-2 text-sm">{o.summary}</p>
              <div className="mt-2 flex flex-wrap gap-1">
                {o.lines.map((l) => (
                  <span key={l.skill} className={`rounded-full px-2 py-0.5 text-[11px] ${l.ok ? 'bg-leaf/15 text-leaf' : l.must ? 'bg-coral/15 text-coral' : 'bg-paper/5 text-mute'}`}>
                    {l.skill} {l.level}/4
                  </span>
                ))}
              </div>
            </div>
            <div className="flex flex-col items-end justify-between gap-2">
              {o.application_status ? <span className="rounded-full bg-paper/10 px-2 py-0.5 font-mono text-[10px] uppercase">{o.application_status}</span> : null}
              {!o.application_status || o.application_status === 'withdrawn' ? (
                <button disabled={o.status !== 'published'} onClick={() => call(`/placement/openings/${o.id}/apply`, 'POST', {})} className="rounded-full bg-leaf px-4 py-1.5 text-sm font-medium text-ink disabled:opacity-40">
                  Apply
                </button>
              ) : ['applied', 'shortlisted'].includes(o.application_status) ? (
                <button onClick={() => call(`/placement/openings/${o.id}/withdraw`, 'POST', {})} className="text-xs text-mute underline">
                  Withdraw
                </button>
              ) : null}
            </div>
          </motion.article>
        ))}
      </div>
    </div>
  )
}
