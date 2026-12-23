import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useMemo, useState } from 'react'
import { LoadError } from '../../components/LoadError'
import { AlertTriangle, ArrowLeft, ArrowRight, CheckCircle2, Languages, Send, Users } from 'lucide-react'
import { api, newIdempotencyKey } from '../../lib/api'

type Template = { code: string; language: string; topic: string; subject: string; body: string }
type Section = { id: string; code: string; programme: string; intake: string; students: number }
export type Preview = {
  students: number
  to_send: number
  not_sent: number
  by_language: { hi: number; en: number }
  by_reason: Record<string, number>
  excluded: { student: string; guardian: string | null; status: string; reason: string }[]
  samples: Record<string, { subject: string; body: string; to: string; missing: string[] }>
  needs_approval: boolean
  missing: string[]
}

const STEPS = ['Topic', 'Students', 'Text', 'Preview'] as const
const TOPIC_LABEL: Record<string, string> = { timetable: 'Timetable', fees: 'Fees', general: 'General', attendance: 'Attendance' }

/** Compose in four steps: topic, students, text, preview (§6.3 J). */
export function Compose({ onSent }: { onSent: (msg: string) => void }) {
  const [step, setStep] = useState(0)
  const [templates, setTemplates] = useState<Template[]>([])
  const [sections, setSections] = useState<Section[]>([])
  const [code, setCode] = useState('TT-CHANGE-02')
  const [picked, setPicked] = useState<string[]>([])
  const [nos, setNos] = useState('')
  const [title, setTitle] = useState('Timetable version 4 changes laboratory groups')
  const [vars, setVars] = useState<Record<string, string>>({ version: '4' })
  const [urgent, setUrgent] = useState(false)
  const [p, setP] = useState<Preview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const start = () => {
    setFailed(null)
    Promise.all([api<{ items: Template[] }>('/notice-templates'), api<{ sections: Section[] }>('/notices/audiences')])
      .then(([t, a]) => {
        setTemplates(t.items)
        setSections(a.sections)
        setPicked(a.sections.filter((s) => s.code.endsWith('B')).map((s) => s.id).slice(0, 1))
      })
      .catch((e) => setFailed((e as Error).message))
  }
  useEffect(start, [])
  const codes = [...new Set(templates.map((t) => t.code))]
  const tpl = templates.filter((t) => t.code === code)
  const topic = tpl[0]?.topic ?? 'general'
  // Placeholders the office fills in; student, section and guardian come from each recipient.
  const fields = useMemo(() => [...new Set(tpl.flatMap((t) => [...`${t.subject} ${t.body}`.matchAll(/\{(\w+)\}/g)].map((m) => m[1])))].filter((f) => !['student', 'section', 'guardian'].includes(f)), [tpl])
  const body = () => ({
    topic,
    template_code: code,
    title,
    urgency: urgent ? 'urgent' : 'normal',
    audience: { section_ids: picked, ...(nos.trim() ? { application_nos: nos.split(/[\s,]+/).filter(Boolean) } : {}) },
    vars: Object.fromEntries(fields.map((f) => [f, vars[f] ?? ''])),
  })
  const goPreview = async () => {
    setError(null)
    try {
      setP(await api<Preview>('/notices/preview', { method: 'POST', body: body() }))
      setStep(3)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const send = async () => {
    setBusy(true)
    setError(null)
    try {
      const n = await api<{ id: string; version: number }>('/notices', { method: 'POST', body: body(), idempotencyKey: newIdempotencyKey() })
      const r = await api<{ message: string }>(`/notices/${n.id}/send`, { method: 'POST', body: {}, version: n.version })
      onSent(r.message)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (failed) return <LoadError message={failed} onRetry={start} />
  return (
    <div className="max-w-4xl">
      <ol className="mb-6 flex items-center gap-2">
        {STEPS.map((s, i) => (
          <li key={s} className="flex flex-1 items-center gap-2">
            <button onClick={() => i < step && setStep(i)} className={`grid h-8 w-8 place-items-center rounded-full font-mono text-xs transition-colors ${i <= step ? 'bg-coral text-ink' : 'border hairline text-mute'}`}>
              {i + 1}
            </button>
            <span className={`hidden text-sm sm:inline ${i === step ? 'text-paper' : 'text-mute'}`}>{s}</span>
            {i < STEPS.length - 1 && (
              <span className="relative h-px flex-1 bg-paper/10">
                <motion.span className="absolute inset-y-0 left-0 bg-coral" animate={{ width: i < step ? '100%' : '0%' }} />
              </span>
            )}
          </li>
        ))}
      </ol>
      {error && <p className="mb-4 flex items-center gap-2 rounded-2xl border border-coral/40 bg-coral/10 p-3 text-sm text-coral"><AlertTriangle size={14} /> {error}</p>}
      <AnimatePresence mode="wait">
        <motion.div key={step} initial={{ opacity: 0, x: 30 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -30 }} transition={{ type: 'spring', stiffness: 300, damping: 30 }} className="rounded-3xl border hairline bg-ink-2 p-6">
          {step === 0 && (
            <div className="grid gap-3 sm:grid-cols-3">
              {codes.map((c) => {
                const t = templates.find((x) => x.code === c)!
                return (
                  <button key={c} onClick={() => setCode(c)} className={`rounded-2xl border p-4 text-left transition ${c === code ? 'border-coral bg-coral/10' : 'hairline hover:border-paper/30'}`}>
                    <p className="font-mono text-[10px] uppercase tracking-[0.25em] text-coral">{TOPIC_LABEL[t.topic]}</p>
                    <p className="mt-1 font-medium">{c}</p>
                    <p className="mt-1 line-clamp-2 text-xs text-mute">{t.body}</p>
                  </button>
                )
              })}
            </div>
          )}
          {step === 1 && (
            <div>
              <p className="mb-3 text-sm text-mute">Choose sections. Guardians who have not agreed to {TOPIC_LABEL[topic].toLowerCase()} messages are left out automatically.</p>
              <div className="flex flex-wrap gap-2">
                {sections.map((s) => (
                  <button key={s.id} onClick={() => setPicked((x) => (x.includes(s.id) ? x.filter((y) => y !== s.id) : [...x, s.id]))} className={`rounded-full border px-4 py-2 text-sm ${picked.includes(s.id) ? 'border-coral bg-coral/15 text-paper' : 'hairline text-mute'}`}>
                    <Users size={13} className="mr-1.5 inline" />
                    {s.code} <span className="font-mono text-xs">· {s.students}</span>
                  </button>
                ))}
              </div>
              <label className="mt-4 block text-sm text-mute">
                Also these applications (optional)
                <input value={nos} onChange={(e) => setNos(e.target.value)} placeholder="APP-2026-0187" className="mt-1 w-full rounded-xl border hairline bg-ink px-3 py-2 font-mono text-sm text-paper" />
              </label>
            </div>
          )}
          {step === 2 && (
            <div className="grid gap-3">
              <label className="text-sm text-mute">
                Title (for the office and the portal)
                <input value={title} onChange={(e) => setTitle(e.target.value)} className="mt-1 w-full rounded-xl border hairline bg-ink px-3 py-2 text-paper" />
              </label>
              {fields.map((f) => (
                <label key={f} className="text-sm text-mute">
                  {`{${f}}`}
                  <input value={vars[f] ?? ''} onChange={(e) => setVars({ ...vars, [f]: e.target.value })} className={`mt-1 w-full rounded-xl border bg-ink px-3 py-2 text-paper ${!vars[f]?.trim() ? 'border-marigold/60' : 'hairline'}`} />
                </label>
              ))}
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} /> Urgent (sent in quiet hours, needs a second person)
              </label>
              <div className="grid gap-2 sm:grid-cols-2">
                {tpl.map((t) => (
                  <div key={t.language} className="rounded-2xl bg-ink p-3 text-sm">
                    <p className="font-mono text-[10px] uppercase tracking-[0.25em] text-mute">{t.language === 'hi' ? 'Hindi' : 'English'}</p>
                    <p className="mt-1 font-medium">{t.subject}</p>
                    <p className="text-mute">{t.body}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
          {step === 3 && p && <PreviewView p={p} />}
        </motion.div>
      </AnimatePresence>
      <div className="mt-4 flex justify-between">
        <button disabled={step === 0} onClick={() => setStep(step - 1)} className="flex items-center gap-1.5 rounded-full border hairline px-4 py-2 text-sm disabled:opacity-30">
          <ArrowLeft size={14} /> Back
        </button>
        {step < 2 && (
          <button disabled={step === 1 && !picked.length && !nos.trim()} onClick={() => setStep(step + 1)} className="flex items-center gap-1.5 rounded-full bg-paper px-5 py-2 text-sm font-medium text-ink disabled:opacity-40">
            Next <ArrowRight size={14} />
          </button>
        )}
        {step === 2 && (
          <button onClick={goPreview} className="flex items-center gap-1.5 rounded-full bg-paper px-5 py-2 text-sm font-medium text-ink">
            Preview <ArrowRight size={14} />
          </button>
        )}
        {step === 3 && p && (
          <button disabled={busy || !!p.missing.length || !p.to_send} onClick={send} className="flex items-center gap-1.5 rounded-full bg-coral px-5 py-2 text-sm font-medium text-ink disabled:opacity-40">
            <Send size={14} /> {p.needs_approval ? 'Ask the registrar to approve' : `Send ${p.to_send} messages`}
          </button>
        )}
      </div>
    </div>
  )
}

/** Who receives it, who does not and why (AC1), and a sample in each language. */
export function PreviewView({ p }: { p: Preview }) {
  const total = p.to_send + p.not_sent
  return (
    <div>
      <div className="grid gap-4 md:grid-cols-[220px_1fr]">
        <Donut send={p.to_send} total={total} />
        <div className="space-y-2">
          <p className="font-display text-3xl">
            <span className="text-leaf">{p.to_send}</span> to send · <span className="text-coral">{p.not_sent}</span> not sent
          </p>
          <p className="flex items-center gap-2 text-sm text-mute">
            <Languages size={14} /> {p.by_language.hi} in Hindi · {p.by_language.en} in English · {p.students} students see it in their portal
          </p>
          <ul className="space-y-1.5 pt-2">
            {Object.entries(p.by_reason).map(([reason, n], i) => (
              <motion.li key={reason} initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0, transition: { delay: 0.3 + i * 0.1 } }} className="flex items-center justify-between rounded-xl bg-ink px-3 py-2 text-sm">
                <span>{reason}</span>
                <span className="font-mono text-coral">{n}</span>
              </motion.li>
            ))}
          </ul>
          {p.missing.length > 0 && <p className="text-sm text-marigold">Fill in {p.missing.map((m) => `{${m}}`).join(', ')} before sending.</p>}
          {p.needs_approval && <p className="text-sm text-marigold">More than 100 people, or urgent: the registrar approves before it leaves.</p>}
        </div>
      </div>
      <div className="mt-5 grid gap-3 md:grid-cols-2">
        {Object.entries(p.samples).map(([lang, s]) => (
          <div key={lang} className="rounded-2xl border hairline bg-ink p-4 text-sm">
            <p className="font-mono text-[10px] uppercase tracking-[0.25em] text-mute">Sample · {lang === 'hi' ? 'Hindi' : 'English'} · to {s.to}</p>
            <p className="mt-2 font-medium">{s.subject}</p>
            <p className="mt-1 text-paper/80">{s.body}</p>
          </div>
        ))}
      </div>
      {p.excluded.length > 0 && (
        <details className="mt-4 text-sm">
          <summary className="cursor-pointer text-mute">Not sent: {p.excluded.length} names</summary>
          <ul className="mt-2 grid gap-1 sm:grid-cols-2">
            {p.excluded.map((x, i) => (
              <li key={i} className="rounded-lg bg-ink px-3 py-1.5">
                {x.student} <span className="text-mute">· {x.guardian ?? 'no guardian'} · {x.reason}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

function Donut({ send, total }: { send: number; total: number }) {
  const c = 2 * Math.PI * 70
  return (
    <div className="relative mx-auto h-[180px] w-[180px]">
      <svg viewBox="0 0 180 180" className="-rotate-90">
        <circle cx="90" cy="90" r="70" stroke="#FF5D5D" strokeOpacity={0.5} strokeWidth="18" fill="none" />
        <motion.circle cx="90" cy="90" r="70" stroke="#7EE081" strokeWidth="18" fill="none" strokeDasharray={c} initial={{ strokeDashoffset: c }} animate={{ strokeDashoffset: c * (1 - send / Math.max(1, total)) }} transition={{ duration: 1.1, ease: 'easeOut' }} />
      </svg>
      <div className="absolute inset-0 grid place-items-center text-center">
        <div>
          <p className="font-display text-4xl">{total}</p>
          <p className="font-mono text-[10px] uppercase tracking-widest text-mute">guardians</p>
        </div>
      </div>
      <CheckCircle2 className="absolute -right-1 top-2 text-leaf" size={18} />
    </div>
  )
}
