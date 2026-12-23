import { motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { Sparkles } from 'lucide-react'
import { api } from '../../lib/api'

type TaskRow = { task: string; prompt_version: number; calls: number; ok: number; manual: number; accepted: number; edited: number; rejected: number; cost_paise: number; avg_ms: number }
type Call = { id: string; task: string; prompt_version: number; model: string | null; status: string; problems: string[] | null; input_tokens: number; output_tokens: number; cost_paise: number; latency_ms: number; review: string | null; reviewer: string | null; created_at: string }
type Usage = { enabled: boolean; model: string; limit_paise: number; spent_today_paise: number; tasks: TaskRow[]; recent: Call[] }

const TASK: Record<string, string> = { 'read-marksheet': 'Document Reader', 'sort-reply': 'Reply Sorter' }
const STATUS: Record<string, [string, string]> = {
  ok: ['Checked', 'text-leaf'],
  invalid: ['Could not be checked', 'text-marigold'],
  check_failed: ['Failed the checks', 'text-marigold'],
  refused: ['Declined', 'text-coral'],
  timeout: ['Too slow', 'text-coral'],
  error: ['Not reached', 'text-coral'],
}
const rupees = (p: number) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/**
 * What AI costs and how often people keep what it suggests (PRD §13.3). The
 * gauge turns marigold at 80% of the daily limit and coral at 100%.
 */
export function AiTab() {
  const [u, setU] = useState<Usage | null>(null)
  useEffect(() => {
    api<Usage>('/ai/usage').then(setU).catch(() => {})
  }, [])
  if (!u) return <div className="h-48 animate-pulse rounded-3xl bg-ink-2" />
  const share = u.limit_paise ? Math.min(1, u.spent_today_paise / u.limit_paise) : 0
  const tone = share >= 1 ? '#FF5D5D' : share >= 0.8 ? '#FFB020' : '#B79CFF'
  const R = 54
  const C = 2 * Math.PI * R
  return (
    <div className="grid gap-6 lg:grid-cols-[320px_minmax(0,1fr)]">
      <div className="rounded-3xl border hairline bg-ink-2 p-6">
        <p className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.25em] text-lilac">
          <Sparkles size={12} /> Today
        </p>
        <div className="relative mx-auto mt-4 h-40 w-40">
          <svg viewBox="0 0 120 120" className="-rotate-90">
            <circle cx="60" cy="60" r={R} fill="none" stroke="rgba(242,235,221,0.08)" strokeWidth="10" />
            <motion.circle cx="60" cy="60" r={R} fill="none" stroke={tone} strokeWidth="10" strokeLinecap="round" strokeDasharray={C} initial={{ strokeDashoffset: C }} animate={{ strokeDashoffset: C * (1 - share) }} transition={{ duration: 1.1, ease: 'easeOut' }} />
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <span className="font-display text-3xl">{Math.round(share * 100)}%</span>
            <span className="text-[11px] text-mute">of the daily limit</span>
          </div>
        </div>
        <p className="mt-4 text-center text-sm">
          {rupees(u.spent_today_paise)} <span className="text-mute">of {rupees(u.limit_paise)}</span>
        </p>
        <p className="mt-3 text-center text-xs text-mute">
          {u.enabled ? (
            <>
              Model <span className="font-mono text-paper/80">{u.model}</span>
            </>
          ) : (
            'AI is off here: people type every value.'
          )}
        </p>
      </div>

      <div className="flex flex-col gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          {u.tasks.length === 0 && <p className="rounded-2xl border hairline p-5 text-sm text-mute">No AI calls in the last 30 days.</p>}
          {u.tasks.map((t, i) => {
            const reviewed = t.accepted + t.edited + t.rejected
            const parts: [number, string, string][] = [
              [t.accepted, 'bg-leaf', 'kept'],
              [t.edited, 'bg-marigold', 'changed'],
              [t.rejected, 'bg-coral', 'rejected'],
            ]
            return (
              <motion.div key={t.task} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.08 }} className="rounded-2xl border hairline bg-ink-2 p-5">
                <div className="flex items-baseline justify-between">
                  <p className="font-medium">{TASK[t.task] ?? t.task}</p>
                  <p className="font-mono text-[10px] text-mute">prompt v{t.prompt_version}</p>
                </div>
                <p className="mt-1 text-xs text-mute">
                  {t.calls} calls · {t.manual} handed to a person · {rupees(t.cost_paise)} · {(t.avg_ms / 1000).toFixed(1)} s on average
                </p>
                <div className="mt-4 flex h-2 overflow-hidden rounded-full bg-paper/5">
                  {parts.map(([n, c], j) =>
                    n ? <motion.div key={j} className={c} initial={{ width: 0 }} animate={{ width: `${(n / reviewed) * 100}%` }} transition={{ duration: 0.8, delay: 0.2 + j * 0.1 }} /> : null,
                  )}
                </div>
                <p className="mt-2 flex flex-wrap gap-3 text-[11px] text-mute">
                  {reviewed === 0 ? 'No decisions yet' : parts.map(([n, c, l]) => (
                    <span key={l} className="flex items-center gap-1">
                      <span className={`h-1.5 w-1.5 rounded-full ${c}`} /> {n} {l}
                    </span>
                  ))}
                </p>
              </motion.div>
            )
          })}
        </div>

        <div className="overflow-x-auto rounded-2xl border hairline">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="font-mono text-[10px] uppercase tracking-widest text-mute">
              <tr>
                {['When', 'Task', 'Result', 'Tokens', 'Cost', 'Person decided'].map((h) => (
                  <th key={h} className="px-4 py-3 font-normal">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {u.recent.map((c) => {
                const [label, color] = STATUS[c.status] ?? [c.status, 'text-mute']
                return (
                  <tr key={c.id} className="border-t hairline">
                    <td className="px-4 py-2.5 text-xs text-mute">{new Date(c.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</td>
                    <td className="px-4 py-2.5">
                      {TASK[c.task] ?? c.task} <span className="font-mono text-[10px] text-mute">v{c.prompt_version}</span>
                    </td>
                    <td className={`px-4 py-2.5 text-xs ${color}`} title={c.problems?.join('; ')}>
                      {label}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-mute">
                      {c.input_tokens.toLocaleString('en-IN')} / {c.output_tokens.toLocaleString('en-IN')}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs">{rupees(c.cost_paise)}</td>
                    <td className="px-4 py-2.5 text-xs text-mute">{c.review ? `${c.review === 'accepted' ? 'Kept' : c.review === 'edited' ? 'Changed' : 'Rejected'}${c.reviewer ? ` · ${c.reviewer}` : ''}` : '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
