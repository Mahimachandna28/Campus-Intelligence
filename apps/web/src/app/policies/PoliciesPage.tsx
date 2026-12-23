import { AnimatePresence, motion } from 'motion/react'
import { BookOpen, Download, Phone, Search, ThumbsDown, ThumbsUp } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { api } from '../../lib/api'
import { useSession } from '../../lib/session'
import { LoadError } from '../../components/LoadError'
import { PageHeader, Sheet, Tabs, field, useToast } from '../../components/ui'

const HUE = 'var(--color-teal)'

type Source = { n: number; code: string; policy: string; version: number; valid_from: string; section: string; heading: string; text: string; office: string; contact: string }
type Answer =
  | { question_id: string; outcome: 'answered'; sentences: { text: string; sources: number[] }[]; sources: Source[]; contact: { office: string; contact: string }; message: string }
  | { question_id: string; outcome: 'search_only'; sources: Source[]; contact: { office: string; contact: string }; message: string; reason: string }
  | { question_id: string; outcome: 'not_found'; contact: { office: string; contact: string }; message: string; sources: [] }
  | { question_id: string; outcome: 'fixed_contact'; contacts: { label: string; phone: string; email?: string }[]; message: string; sources: [] }

type Version = { code: string; title: string; owner_office: string; contact: string; version_id: string; number: number; status: string; audience: string[]; valid_from: string | null; valid_to: string | null; version: number; current: boolean; sections: { section: string; heading: string }[] | null }

/** Campus Knowledge, CI-M6: answers from approved policies only, each sentence with its source (CI-S7). */
export default function PoliciesPage() {
  const { can } = useSession()
  const [toast, say] = useToast()
  const editor = can('policy.approve')
  const tabs = [{ id: 'ask' as const, label: 'Ask' }, { id: 'library' as const, label: editor ? 'Policies and versions' : 'Policies' }, ...(editor ? [{ id: 'questions' as const, label: 'Questions asked' }] : [])]
  const [tab, setTab] = useState<'ask' | 'library' | 'questions'>('ask')
  return (
    <div className="mx-auto max-w-[1400px] px-5 py-8 md:px-8 md:py-10">
      <PageHeader kicker="Campus knowledge" title={<>Ask the rules, <em className="text-teal">see the page they came from.</em></>} hue={HUE}>
        Answers use only approved policies you are allowed to read, valid today. Every sentence names its section. The office that owns the policy decides your case.
      </PageHeader>
      <Tabs tabs={tabs} value={tab} onChange={setTab} id="policy-tab" hue={HUE} />
      <AnimatePresence mode="wait">
        <motion.div key={tab} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}>
          {tab === 'ask' && <Ask say={say} />}
          {tab === 'library' && <Library say={say} editor={editor} />}
          {tab === 'questions' && <Questions />}
        </motion.div>
      </AnimatePresence>
      {toast}
    </div>
  )
}

const SUGGEST = ['How much fee is refunded if I withdraw 10 days after classes start?', 'What is the library deposit?', 'What attendance do I need to sit the exam?']

function Ask({ say }: { say: (m: string, bad?: boolean) => void }) {
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [a, setA] = useState<Answer | null>(null)
  const [asked, setAsked] = useState('')
  const [open, setOpen] = useState<Source | null>(null)
  const [voted, setVoted] = useState(false)
  const ask = async (question: string) => {
    if (question.trim().length < 3) return
    setBusy(true)
    setA(null)
    setVoted(false)
    setAsked(question)
    try {
      setA(await api<Answer>('/policies/ask', { method: 'POST', body: { question } }))
    } catch (e) {
      say((e as Error).message, true)
    } finally {
      setBusy(false)
    }
  }
  const feedback = async (helpful: boolean) => {
    if (!a) return
    try {
      say((await api<{ message: string }>(`/policies/questions/${a.question_id}/feedback`, { method: 'POST', body: { helpful } })).message)
      setVoted(true)
    } catch (e) {
      say((e as Error).message, true)
    }
  }
  const byN = new Map((a?.sources ?? []).map((s) => [s.n, s]))
  return (
    <div className="mx-auto max-w-3xl">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          ask(q)
        }}
        className="group relative"
      >
        <motion.div className="absolute -inset-px rounded-[28px] opacity-60 blur-md" style={{ background: 'conic-gradient(from var(--a, 0deg), var(--color-teal), var(--color-lilac), var(--color-marigold), var(--color-teal))' }} animate={{ '--a': ['0deg', '360deg'] } as never} transition={{ duration: 8, repeat: Infinity, ease: 'linear' }} />
        <div className="relative flex items-center gap-3 rounded-[28px] border hairline bg-ink-2 p-2 pl-5">
          <Search size={18} className="shrink-0 text-teal" />
          <input aria-label="Your question" value={q} onChange={(e) => setQ(e.target.value)} maxLength={500} placeholder="Ask about fees, refunds, the library, attendance…" className="min-w-0 flex-1 bg-transparent py-3 text-base outline-none" />
          <button disabled={busy || q.trim().length < 3} className="rounded-full bg-teal px-5 py-2.5 text-sm font-medium text-ink disabled:opacity-40">
            {busy ? 'Reading…' : 'Ask'}
          </button>
        </div>
      </form>
      {!a && !busy && (
        <div className="mt-4 flex flex-wrap gap-2">
          {SUGGEST.map((s, i) => (
            <motion.button key={s} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 + i * 0.08 }} onClick={() => { setQ(s); ask(s) }} className="rounded-full border hairline px-3 py-1.5 text-left text-xs text-mute hover:border-teal/50 hover:text-paper">
              {s}
            </motion.button>
          ))}
        </div>
      )}
      {busy && (
        <div className="mt-8 space-y-3">
          {[90, 75, 60].map((w, i) => (
            <motion.div key={i} className="h-4 rounded-full bg-teal/15" style={{ width: `${w}%` }} animate={{ opacity: [0.3, 0.8, 0.3] }} transition={{ duration: 1.2, repeat: Infinity, delay: i * 0.15 }} />
          ))}
        </div>
      )}
      <AnimatePresence>
        {a && (
          <motion.section key={a.question_id} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} className="mt-8 rounded-3xl border hairline bg-ink-2 p-6">
            <p className="font-mono text-[11px] uppercase tracking-widest text-mute">You asked</p>
            <p className="mt-1 font-display text-2xl">{asked}</p>

            {a.outcome === 'fixed_contact' && (
              <div className="mt-5" role="alert">
                <p className="text-coral">{a.message}</p>
                <ul className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {a.contacts.map((c, i) => (
                    <motion.li key={c.label} initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} transition={{ delay: i * 0.08 }} className="rounded-2xl bg-coral/10 p-4">
                      <p className="text-sm">{c.label}</p>
                      <a href={`tel:${c.phone.replace(/\D/g, '')}`} className="mt-1 flex items-center gap-2 font-display text-2xl text-coral">
                        <Phone size={18} />
                        {c.phone}
                      </a>
                      {c.email && <p className="text-xs text-mute">{c.email}</p>}
                    </motion.li>
                  ))}
                </ul>
              </div>
            )}

            {a.outcome === 'not_found' && (
              <div className="mt-5">
                <p className="font-display text-xl text-marigold">{a.message}</p>
                <p className="mt-1 text-sm text-mute">Nothing was guessed. Ask the people who decide:</p>
                <p className="mt-3 rounded-2xl bg-ink p-4 text-sm">
                  <b>{a.contact.office}</b>
                  <br />
                  <span className="text-mute">{a.contact.contact}</span>
                </p>
              </div>
            )}

            {a.outcome === 'answered' && (
              <div className="mt-5 space-y-2 text-lg leading-relaxed">
                {a.sentences.map((s, i) => (
                  <motion.p key={i} initial={{ opacity: 0, filter: 'blur(6px)' }} animate={{ opacity: 1, filter: 'blur(0px)' }} transition={{ delay: 0.2 + i * 0.35 }}>
                    {s.text}{' '}
                    {s.sources.map((n) => (
                      <button key={n} onClick={() => byN.get(n) && setOpen(byN.get(n)!)} className="mx-0.5 inline-flex h-5 min-w-5 -translate-y-0.5 items-center justify-center rounded-full bg-teal px-1.5 align-middle font-mono text-[10px] text-ink hover:scale-110" aria-label={`Source ${n}`}>
                        {n}
                      </button>
                    ))}
                  </motion.p>
                ))}
                <p className="pt-2 text-sm text-mute">{a.message}</p>
              </div>
            )}

            {a.outcome === 'search_only' && (
              <div className="mt-5">
                <p className="text-sm">{a.message}</p>
                <p className="mt-1 text-xs text-mute">{a.reason}</p>
              </div>
            )}

            {a.sources.length > 0 && (
              <div className="mt-6">
                <p className="mb-2 font-mono text-[11px] uppercase tracking-widest text-mute">Sources</p>
                <ol className="grid grid-cols-1 gap-2">
                  {a.sources.map((s, i) => (
                    <motion.li key={s.n} initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.4 + i * 0.08 }}>
                      <button onClick={() => setOpen(s)} className="flex w-full items-start gap-3 rounded-2xl bg-ink p-3 text-left hover:bg-ink-3">
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-teal font-mono text-xs text-ink">{s.n}</span>
                        <span className="min-w-0">
                          <span className="block text-sm">
                            {s.policy} · section {s.section}: {s.heading}
                          </span>
                          <span className="block font-mono text-[10px] text-mute">
                            Version {s.version}, valid from {s.valid_from} · {s.office}
                          </span>
                        </span>
                      </button>
                    </motion.li>
                  ))}
                </ol>
              </div>
            )}

            {a.outcome !== 'fixed_contact' && (
              <div className="mt-6 flex items-center gap-2 border-t hairline pt-4 text-sm">
                <span className="text-mute">Did this help?</span>
                <button disabled={voted} onClick={() => feedback(true)} aria-label="Helpful" className="rounded-full border hairline p-2 hover:border-leaf/60 hover:text-leaf disabled:opacity-40">
                  <ThumbsUp size={14} />
                </button>
                <button disabled={voted} onClick={() => feedback(false)} aria-label="Not helpful" className="rounded-full border hairline p-2 hover:border-coral/60 hover:text-coral disabled:opacity-40">
                  <ThumbsDown size={14} />
                </button>
              </div>
            )}
          </motion.section>
        )}
      </AnimatePresence>
      <Sheet open={!!open} onClose={() => setOpen(null)} title={open ? `Section ${open.section}` : ''} hue={HUE}>
        {open && (
          <div className="space-y-3 text-sm">
            <p className="font-display text-xl">{open.heading}</p>
            <p className="font-mono text-[11px] text-mute">
              {open.policy} · version {open.version}, valid from {open.valid_from}
            </p>
            <p className="whitespace-pre-line rounded-2xl bg-ink p-4 leading-relaxed">{open.text}</p>
            <p className="text-xs text-mute">
              Questions about your case: {open.office}, {open.contact}
            </p>
          </div>
        )}
      </Sheet>
    </div>
  )
}

function Library({ say, editor }: { say: (m: string, bad?: boolean) => void; editor: boolean }) {
  const [items, setItems] = useState<Version[] | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [section, setSection] = useState<{ code: string; number: number; section: string } | null>(null)
  const [body, setBody] = useState<{ heading: string; body: string; title: string; valid_from: string } | null>(null)
  const [draft, setDraft] = useState(false)
  const [starts, setStarts] = useState<Record<string, string>>({})
  const load = useCallback(() => {
    api<{ items: Version[] }>('/policies')
      .then((r) => {
        setItems(r.items)
        setFailed(null)
      })
      .catch((e) => setFailed((e as Error).message))
  }, [])
  useEffect(load, [load])
  useEffect(() => {
    setBody(null)
    if (section) api<{ heading: string; body: string; title: string; valid_from: string }>(`/policies/${section.code}/versions/${section.number}/sections/${section.section}`).then(setBody).catch((e) => say((e as Error).message, true))
  }, [section, say])
  if (failed) return <LoadError message={failed} onRetry={load} />
  if (!items) return <div className="h-60 animate-pulse rounded-3xl bg-ink-2" />
  const docs = [...new Set(items.map((v) => v.code))].map((code) => items.filter((v) => v.code === code))
  return (
    <div className="space-y-4">
      {editor && (
        <div className="flex justify-end">
          <button onClick={() => setDraft(true)} className="rounded-full bg-teal px-4 py-2 text-sm font-medium text-ink">
            New version
          </button>
        </div>
      )}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {docs.map((vs, i) => (
          <motion.article key={vs[0].code} initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.06 }} className="rounded-3xl border hairline bg-ink-2 p-5">
            <div className="flex items-start gap-3">
              <BookOpen size={18} className="mt-1 shrink-0 text-teal" />
              <div className="min-w-0">
                <h2 className="font-display text-2xl">{vs[0].title}</h2>
                <p className="text-xs text-mute">
                  {vs[0].owner_office} · {vs[0].contact}
                </p>
              </div>
            </div>
            <ol className="mt-4 space-y-3">
              {vs.map((v) => (
                <li key={v.version_id} className={`rounded-2xl p-3 ${v.current ? 'bg-teal/10' : 'bg-ink'}`}>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-mono">Version {v.number}</span>
                    <span className={`rounded-full px-2 py-0.5 font-mono text-[10px] uppercase ${v.current ? 'bg-teal text-ink' : v.status === 'draft' ? 'bg-marigold/20 text-marigold' : 'bg-paper/10 text-mute'}`}>{v.current ? 'in force' : v.status}</span>
                    <span className="text-mute">{v.valid_from ? `${v.valid_from} → ${v.valid_to ?? 'open'}` : 'not approved'}</span>
                    {editor && <span className="text-mute">· for {v.audience.join(', ')}</span>}
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {(v.sections ?? []).map((s) => (
                      <button key={s.section} disabled={v.status !== 'approved'} onClick={() => setSection({ code: v.code, number: v.number, section: s.section })} className="rounded-full border hairline px-2 py-0.5 text-[11px] text-mute hover:border-teal/50 hover:text-paper disabled:cursor-default">
                        {s.section} {s.heading}
                      </button>
                    ))}
                  </div>
                  {editor && v.status === 'draft' && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                      <span className="text-mute">Applies from</span>
                      <input type="date" value={starts[v.version_id] ?? ''} onChange={(e) => setStarts({ ...starts, [v.version_id]: e.target.value })} className="rounded-full border hairline bg-ink px-2 py-1" />
                      <button
                        disabled={!starts[v.version_id]}
                        onClick={async () => {
                          try {
                            say((await api<{ message: string }>(`/policies/versions/${v.version_id}/approve`, { method: 'POST', body: { valid_from: starts[v.version_id] }, version: v.version })).message)
                            load()
                          } catch (e) {
                            say((e as Error).message, true)
                          }
                        }}
                        className="rounded-full bg-leaf px-3 py-1 font-medium text-ink disabled:opacity-40"
                      >
                        Approve
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ol>
          </motion.article>
        ))}
      </div>
      <Sheet open={!!section} onClose={() => setSection(null)} title={section ? `Section ${section.section}` : ''} hue={HUE}>
        {!body && <div className="h-32 animate-pulse rounded-2xl bg-ink-3" />}
        {body && (
          <div className="space-y-2 text-sm">
            <p className="font-display text-xl">{body.heading}</p>
            <p className="font-mono text-[11px] text-mute">
              {body.title} · version {section?.number}, valid from {body.valid_from}
            </p>
            <p className="whitespace-pre-line rounded-2xl bg-ink p-4 leading-relaxed">{body.body}</p>
          </div>
        )}
      </Sheet>
      {editor && <DraftSheet open={draft} onClose={() => setDraft(false)} onSaved={(m) => { say(m); setDraft(false); load() }} items={items} />}
    </div>
  )
}

function DraftSheet({ open, onClose, onSaved, items }: { open: boolean; onClose: () => void; onSaved: (m: string) => void; items: Version[] }) {
  const [f, setF] = useState({ code: '', title: '', owner_office: '', contact: '', audience: ['student', 'guardian', 'staff'], text: '## 1 Purpose\n\n' })
  const [err, setErr] = useState<string | null>(null)
  const sections = [...f.text.matchAll(/^#{1,3}\s+(\d+(?:\.\d+)*)\s+(.+)$/gm)].map((m) => `${m[1]} ${m[2]}`)
  return (
    <Sheet open={open} onClose={onClose} title="New policy version" hue={HUE}>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          setErr(null)
          try {
            onSaved((await api<{ message: string }>('/policies', { method: 'POST', body: f })).message)
          } catch (e) {
            setErr((e as Error).message)
          }
        }}
        className="space-y-3 text-sm"
      >
        <label className="block">
          <span className="text-xs text-mute">Policy</span>
          <input
            list="policy-codes"
            required
            value={f.code}
            onChange={(e) => {
              const code = e.target.value.toUpperCase()
              const known = items.find((v) => v.code === code)
              setF(known ? { ...f, code, title: known.title, owner_office: known.owner_office, contact: known.contact } : { ...f, code })
            }}
            placeholder="FEE-POLICY"
            className={field}
          />
          <datalist id="policy-codes">
            {[...new Set(items.map((v) => v.code))].map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </label>
        <input required value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Title" className={field} />
        <div className="grid grid-cols-2 gap-2">
          <input required value={f.owner_office} onChange={(e) => setF({ ...f, owner_office: e.target.value })} placeholder="Owner office" className={field} />
          <input required value={f.contact} onChange={(e) => setF({ ...f, contact: e.target.value })} placeholder="Contact" className={field} />
        </div>
        <fieldset className="flex gap-3 text-xs">
          <legend className="mb-1 text-mute">Who may read it</legend>
          {['student', 'guardian', 'staff'].map((a) => (
            <label key={a} className="flex items-center gap-1">
              <input type="checkbox" checked={f.audience.includes(a)} onChange={(e) => setF({ ...f, audience: e.target.checked ? [...f.audience, a] : f.audience.filter((x) => x !== a) })} />
              {a}
            </label>
          ))}
        </fieldset>
        <label className="block">
          <span className="text-xs text-mute">The text, with numbered headings such as “## 4.2 Withdrawal after classes start”</span>
          <textarea value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} rows={10} className={`${field} font-mono text-xs`} />
        </label>
        <p className="text-xs text-mute">{sections.length ? `${sections.length} sections: ${sections.slice(0, 4).join(' · ')}${sections.length > 4 ? ' …' : ''}` : 'No numbered headings yet.'}</p>
        {err && <p className="rounded-xl bg-coral/10 p-2 text-coral">{err}</p>}
        <button className="w-full rounded-full bg-teal py-2.5 font-medium text-ink">Save as draft</button>
      </form>
    </Sheet>
  )
}

function Questions() {
  const [data, setData] = useState<{ items: { id: string; question: string; asker_role: string; outcome: string; helpful: boolean | null; asked_at: string }[]; counts: Record<string, number>; not_helpful: number } | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [only, setOnly] = useState<string>('')
  const load = useCallback(() => {
    api<NonNullable<typeof data>>(`/policies/questions${only ? `?outcome=${only}` : ''}`)
      .then((r) => {
        setData(r)
        setFailed(null)
      })
      .catch((e) => setFailed((e as Error).message))
  }, [only])
  useEffect(load, [load])
  if (failed) return <LoadError message={failed} onRetry={load} />
  const OUT: Record<string, string> = { answered: 'Answered', search_only: 'Search results', not_found: 'Not found', fixed_contact: 'Safety contacts' }
  return (
    <div className="space-y-4">
      <p className="text-sm text-mute">No names are kept: only the role. Questions that found nothing show which policies to write next.</p>
      <div className="flex flex-wrap items-center gap-2">
        {['', 'not_found', 'search_only', 'answered', 'fixed_contact'].map((o) => (
          <button key={o} onClick={() => setOnly(o)} className={`rounded-full border px-3 py-1 text-xs ${only === o ? 'border-transparent bg-teal text-ink' : 'hairline text-mute'}`}>
            {o ? OUT[o] : 'All'} {o && data?.counts[o] !== undefined && !only ? `· ${data.counts[o]}` : ''}
          </button>
        ))}
        <a href="/api/v1/policies/questions?format=csv" className="ml-auto flex items-center gap-1 text-xs text-mute underline hover:text-paper">
          <Download size={12} /> CSV
        </a>
      </div>
      {!data && <div className="h-40 animate-pulse rounded-3xl bg-ink-2" />}
      {data && !data.items.length && <p className="rounded-2xl border hairline p-6 text-sm text-mute">No questions yet.</p>}
      <ul className="divide-y divide-paper/5 rounded-3xl border hairline bg-ink-2">
        {data?.items.map((q) => (
          <li key={q.id} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm">
            <span className="min-w-0 flex-1">{q.question}</span>
            <span className="font-mono text-[10px] text-mute">{q.asker_role}</span>
            <span className={`rounded-full px-2 py-0.5 font-mono text-[10px] uppercase ${q.outcome === 'not_found' ? 'bg-marigold/20 text-marigold' : q.outcome === 'answered' ? 'bg-teal/20 text-teal' : 'bg-paper/10 text-mute'}`}>{OUT[q.outcome]}</span>
            {q.helpful === false && <ThumbsDown size={12} className="text-coral" aria-label="Not helpful" />}
            {q.helpful === true && <ThumbsUp size={12} className="text-leaf" aria-label="Helpful" />}
            <span className="font-mono text-[10px] text-mute">{q.asked_at}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
