import { motion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, FileText, Upload, X } from 'lucide-react'
import { api, ApiError, uploadForm } from '../../lib/api'
import { rupees } from './types'

type Account = { id: string; name: string; bank: string; account_last4: string }
type Result = { lines: number; credits: number; debits: number; new: number; already_known: number; matched: number; in_queue: number; automatic: { application_no: string; full_name?: string; receipt_no: string; why: string }[] }

/** Import a bank statement (PRD §6.4 F3–F7): totals first, then every line is scored. */
export function ImportDrawer({ onClose, onImported }: { onClose: () => void; onImported: () => void }) {
  const [accounts, setAccounts] = useState<Account[]>([])
  const [account, setAccount] = useState('')
  const [opening, setOpening] = useState('')
  const [closing, setClosing] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [count, setCount] = useState(0)
  const [phase, setPhase] = useState<'form' | 'scoring' | 'done'>('form')
  const [scored, setScored] = useState(0)
  const [error, setError] = useState<ApiError | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const timer = useRef<number>(0)

  useEffect(() => {
    api<{ items: Account[] }>('/bank-accounts').then((r) => {
      setAccounts(r.items)
      setAccount(r.items[0]?.id ?? '')
    })
    return () => window.clearInterval(timer.current)
  }, [])

  const choose = async (f: File | null) => {
    setFile(f)
    setError(null)
    if (f) setCount(Math.max(0, (await f.text()).split(/\r?\n/).filter((l) => l.trim()).length - 1))
  }

  const submit = async () => {
    if (!file) return
    setError(null)
    setPhase('scoring')
    setScored(0)
    timer.current = window.setInterval(() => setScored((s) => Math.min(count - 1, s + 1)), Math.max(30, 900 / Math.max(1, count)))
    try {
      const r = await uploadForm<Result>('/bank-statements', { bank_account_id: account, opening_balance: opening.replace(/,/g, ''), closing_balance: closing.replace(/,/g, '') }, file)
      window.clearInterval(timer.current)
      setScored(r.lines)
      setResult(r)
      setPhase('done')
      onImported()
    } catch (e) {
      window.clearInterval(timer.current)
      setError(e as ApiError)
      setPhase('form')
    }
  }

  const rows = (error?.extra.rows as { line: number; problem: string }[] | undefined) ?? []
  return (
    <motion.div className="fixed inset-0 z-50 flex justify-end bg-ink/70 backdrop-blur-sm" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
      <motion.aside
        initial={{ x: '100%' }}
        animate={{ x: 0 }}
        exit={{ x: '100%' }}
        transition={{ type: 'spring', stiffness: 260, damping: 32 }}
        onClick={(e) => e.stopPropagation()}
        className="h-full w-full max-w-md overflow-y-auto border-l hairline bg-ink-2 p-6"
      >
        <div className="mb-6 flex items-center justify-between">
          <h2 className="font-display text-2xl">Import statement</h2>
          <button onClick={onClose} aria-label="Close" className="text-mute hover:text-paper">
            <X size={18} />
          </button>
        </div>

        {phase !== 'done' && (
          <div className="space-y-4">
            <label className="block text-sm">
              <span className="text-mute">Account</span>
              <select value={account} onChange={(e) => setAccount(e.target.value)} className="mt-1 w-full rounded-xl border hairline bg-ink px-3 py-2 outline-none">
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} · {a.bank} ****{a.account_last4}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-3">
              <Money label="Opening balance" value={opening} onChange={setOpening} />
              <Money label="Closing balance" value={closing} onChange={setClosing} />
            </div>
            <label className="flex cursor-pointer flex-col items-center gap-2 rounded-2xl border border-dashed hairline p-6 text-center hover:border-leaf">
              <input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => choose(e.target.files?.[0] ?? null)} />
              {file ? <FileText className="text-leaf" /> : <Upload className="text-mute" />}
              <span className="text-sm">{file ? file.name : 'Choose the CSV from the bank'}</span>
              {file && <span className="font-mono text-xs text-mute">{count} lines</span>}
            </label>
            <p className="text-xs text-mute">Columns: date, narration, reference, debit, credit. The balances must agree with the lines, or nothing is imported.</p>

            {error && (
              <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: [0, -4, 4, 0] }} className="rounded-2xl border border-coral/50 bg-coral/10 p-4 text-sm">
                <p className="flex items-start gap-2 text-coral">
                  <AlertTriangle size={16} className="mt-0.5 shrink-0" /> {error.message}
                </p>
                {error.code === 'TOTAL_MISMATCH' && (
                  <dl className="mt-3 grid grid-cols-2 gap-1 font-mono text-xs text-mute">
                    <dt>Lines add up to</dt>
                    <dd className="text-right text-paper">{rupees(Number(error.extra.opening_paise ?? 0) + Number(error.extra.credits_paise ?? 0) - Number(error.extra.debits_paise ?? 0))}</dd>
                    <dt>Closing balance given</dt>
                    <dd className="text-right text-paper">{rupees(Number(error.extra.closing_paise ?? 0))}</dd>
                  </dl>
                )}
                {rows.length > 0 && (
                  <ul className="mt-2 space-y-1 font-mono text-xs">
                    {rows.slice(0, 12).map((r) => (
                      <li key={r.line + r.problem}>
                        <span className="text-coral">row {r.line}</span> {r.problem}
                      </li>
                    ))}
                  </ul>
                )}
              </motion.div>
            )}

            {phase === 'scoring' ? (
              <div className="rounded-2xl bg-ink p-4">
                <p className="text-sm">
                  Scoring {count} lines… <span className="font-mono text-mute">{scored}</span>
                </p>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-paper/10">
                  <motion.div className="h-full bg-leaf" animate={{ width: `${(scored / Math.max(1, count)) * 100}%` }} />
                </div>
              </div>
            ) : (
              <motion.button whileTap={{ scale: 0.97 }} disabled={!file || !opening || !closing || !account} onClick={submit} className="w-full rounded-full bg-leaf py-2.5 text-sm font-medium text-ink disabled:opacity-45">
                Check totals and import
              </motion.button>
            )}
          </div>
        )}

        {phase === 'done' && result && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            <CheckCircle2 className="text-leaf" size={36} />
            <p className="mt-3 font-display text-xl">{result.lines} lines read.</p>
            <div className="mt-4 grid grid-cols-2 gap-3">
              {[
                ['New credits', result.new, '#F2EBDD'],
                ['Already imported', result.already_known, '#8A8F98'],
                ['Matched by rule', result.matched, '#7EE081'],
                ['Waiting for you', result.in_queue, '#FFB020'],
              ].map(([k, v, hue], i) => (
                <motion.div key={k as string} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0, transition: { delay: i * 0.08 } }} className="rounded-2xl bg-ink p-3">
                  <p className="font-display text-3xl" style={{ color: hue as string }}>
                    {v}
                  </p>
                  <p className="text-xs text-mute">{k}</p>
                </motion.div>
              ))}
            </div>
            {result.debits > 0 && <p className="mt-3 text-xs text-mute">{result.debits} debit lines kept for the bank balance, not matched.</p>}
            {result.automatic.length > 0 && (
              <ul className="mt-4 space-y-1 text-sm">
                {result.automatic.map((a) => (
                  <li key={a.receipt_no} className="flex justify-between gap-2 rounded-xl bg-ink px-3 py-2">
                    <span className="font-mono text-xs">{a.application_no}</span>
                    <span className="font-mono text-xs text-leaf">{a.receipt_no}</span>
                    <span className="text-xs text-mute">{a.why}</span>
                  </li>
                ))}
              </ul>
            )}
            <button onClick={onClose} className="mt-6 w-full rounded-full border hairline py-2.5 text-sm">
              Back to the queue
            </button>
          </motion.div>
        )}
      </motion.aside>
    </motion.div>
  )
}

function Money({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="block text-sm">
      <span className="text-mute">{label}</span>
      <div className="mt-1 flex items-center rounded-xl border hairline bg-ink px-3 focus-within:border-leaf">
        <span className="text-mute">₹</span>
        <input inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} className="w-full bg-transparent px-2 py-2 font-mono outline-none" />
      </div>
    </label>
  )
}
