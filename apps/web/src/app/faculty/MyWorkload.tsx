import { motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { CheckCircle2, Send } from 'lucide-react'
import { api } from '../../lib/api'
import { LoadBar } from './LoadBar'
import type { Teacher } from './types'

type Me = {
  id: string
  full_name: string
  department: string
  weekly_limit_h: number
  other_duties_h: number
  teaching_h: number
  total_h: number
  limit_h: number
  remaining_h: number
  over_limit: boolean
  exceptions: Teacher['exceptions']
  assignments: { id: string; hours: number; group_code: string; students: number; section: string; course_code: string; course_name: string; intake: string }[]
  qualified: { code: string; name: string }[]
  reports: { id: string; message: string; status: string; answer: string | null; created_at: string; resolved_by: string | null }[]
}

/** A teacher checks their own data and reports an error (PRD §6.7 F5). */
export function MyWorkload() {
  const [me, setMe] = useState<Me | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [sent, setSent] = useState(false)
  const load = () => api<Me>('/me/workload').then(setMe).catch((e) => setError((e as Error).message))
  useEffect(() => {
    load()
  }, [])
  if (error) return <p className="rounded-3xl border hairline bg-ink-2 p-8 text-mute">{error}</p>
  if (!me) return <div className="h-72 animate-pulse rounded-3xl bg-ink-2" />
  const asTeacher: Teacher = {
    ...me,
    status: 'active',
    shared: false,
    other_department_h: 0,
    ended_exceptions: [],
    qualified_course_ids: [],
    assignments: me.assignments.map((a) => ({ id: a.id, group_id: a.id, code: a.group_code, section: a.section, course_code: a.course_code, course_name: a.course_name, hours: a.hours, version: 0 })),
  }
  const report = async () => {
    await api('/me/workload/reports', { method: 'POST', body: { message: text } })
    setText('')
    setSent(true)
    load()
  }
  return (
    <div className="grid max-w-5xl gap-4 lg:grid-cols-[1.4fr_1fr]">
      <section className="rounded-3xl border hairline bg-ink-2 p-6">
        <p className="font-mono text-[10px] uppercase tracking-[0.25em] text-mute">My week</p>
        <p className="mt-2 font-display text-5xl">
          {me.total_h}
          <span className="text-2xl text-mute"> / {me.limit_h} h</span>
        </p>
        <p className="text-sm text-mute">
          {me.teaching_h} teaching + {me.other_duties_h} other duties · {me.remaining_h >= 0 ? `${me.remaining_h} h free` : `${-me.remaining_h} h above the limit`}
        </p>
        <div className="mt-5">
          <LoadBar t={asTeacher} height="h-9" />
        </div>
        <ul className="mt-6 space-y-2">
          {me.assignments.map((a, i) => (
            <motion.li key={a.id} initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0, transition: { delay: i * 0.06 } }} className="flex items-baseline justify-between gap-3 rounded-2xl bg-ink px-4 py-3">
              <span>
                {a.course_name}
                <span className="ml-2 font-mono text-xs text-mute">
                  {a.section} · {a.group_code} · {a.students} students
                </span>
              </span>
              <span className="font-mono text-sm">{a.hours} h</span>
            </motion.li>
          ))}
        </ul>
      </section>
      <section className="space-y-4">
        <div className="rounded-3xl border hairline bg-ink-2 p-5">
          <p className="font-mono text-[10px] uppercase tracking-[0.25em] text-mute">May teach</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {me.qualified.map((q) => (
              <span key={q.code} className="rounded-full border hairline px-3 py-1 text-xs">
                {q.name}
              </span>
            ))}
          </div>
        </div>
        <div className="rounded-3xl border hairline bg-ink-2 p-5">
          <p className="font-mono text-[10px] uppercase tracking-[0.25em] text-mute">Something wrong?</p>
          <textarea value={text} onChange={(e) => { setText(e.target.value); setSent(false) }} rows={3} placeholder="e.g. I also run the coding club, 2 hours a week" className="mt-3 w-full resize-none rounded-2xl border hairline bg-ink p-3 text-sm outline-none" />
          <div className="mt-2 flex items-center justify-between">
            {sent ? (
              <motion.span initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex items-center gap-1.5 text-sm text-leaf">
                <CheckCircle2 size={14} /> Sent to your head of department
              </motion.span>
            ) : (
              <span />
            )}
            <button disabled={text.trim().length < 5} onClick={report} className="flex items-center gap-1.5 rounded-full bg-teal px-4 py-2 text-sm font-medium text-ink disabled:opacity-45">
              <Send size={13} /> Report
            </button>
          </div>
          <ul className="mt-4 space-y-2 text-sm">
            {me.reports.map((r) => (
              <li key={r.id} className="rounded-xl bg-ink px-3 py-2">
                <p>“{r.message}”</p>
                <p className="mt-1 font-mono text-[11px] text-mute">{r.answer ? `${r.resolved_by}: ${r.answer}` : 'waiting for an answer'}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  )
}
