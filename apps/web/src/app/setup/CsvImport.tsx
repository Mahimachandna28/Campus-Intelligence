import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { CheckCircle2, Download, FileSpreadsheet, Loader2, UploadCloud, X } from 'lucide-react'
import { api, ApiError, newIdempotencyKey } from '../../lib/api'
import type { Kind } from './kinds'

type RowProblem = { line: number; field: string; problem: string }
type Stage =
  | { s: 'idle' }
  | { s: 'checking'; name: string }
  | { s: 'ready'; name: string; text: string; rows: number }
  | { s: 'bad'; name: string; message: string; rows: RowProblem[] }
  | { s: 'saving'; name: string; rows: number }
  | { s: 'done'; created: number }

/**
 * CSV import (PRD §5.1): drop a file, the server checks every row in a dry
 * run, problems are listed by line, and nothing is saved until every row is
 * good and the person confirms.
 */
export function CsvImport({ open, path, label, kind, onClose, onImported }: { open: boolean; path: string; label: string; kind: Kind; onClose: () => void; onImported: (n: number) => void }) {
  const [stage, setStage] = useState<Stage>({ s: 'idle' })
  const [over, setOver] = useState(false)
  const key = useRef(newIdempotencyKey())
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) {
      setStage({ s: 'idle' })
      key.current = newIdempotencyKey()
    }
  }, [open])

  const check = async (file: File) => {
    if (file.size > 1_000_000) return setStage({ s: 'bad', name: file.name, message: 'The file is larger than 1 MB. Split it into smaller files.', rows: [] })
    setStage({ s: 'checking', name: file.name })
    const text = await file.text()
    try {
      const r = await api<{ rows: number }>(`/masters/${path}/import`, { method: 'POST', body: { csv: text, dry_run: true } })
      setStage({ s: 'ready', name: file.name, text, rows: r.rows })
      key.current = newIdempotencyKey()
    } catch (e) {
      const err = e as ApiError
      setStage({ s: 'bad', name: file.name, message: err.message, rows: (err.extra.rows as RowProblem[] | undefined) ?? err.fields.map((f) => ({ line: 0, field: f.name, problem: f.problem })) })
    }
  }

  const save = async () => {
    if (stage.s !== 'ready') return
    setStage({ s: 'saving', name: stage.name, rows: stage.rows })
    try {
      const r = await api<{ created: number }>(`/masters/${path}/import`, { method: 'POST', idempotencyKey: key.current, body: { csv: stage.text } })
      setStage({ s: 'done', created: r.created })
      onImported(r.created)
    } catch (e) {
      const err = e as ApiError
      setStage({ s: 'bad', name: stage.name, message: err.message, rows: (err.extra.rows as RowProblem[] | undefined) ?? [] })
    }
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-[60] flex items-end justify-center md:items-center" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <motion.div className="absolute inset-0 bg-ink/70 backdrop-blur-sm" onClick={onClose} />
          <motion.div
            initial={{ y: 60, scale: 0.96, opacity: 0 }}
            animate={{ y: 0, scale: 1, opacity: 1 }}
            exit={{ y: 40, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 260, damping: 28 }}
            className="relative max-h-[90dvh] w-full max-w-[620px] overflow-y-auto rounded-t-[28px] border hairline bg-ink-2 p-7 md:rounded-[28px]"
          >
            <div className="flex items-start justify-between">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.3em]" style={{ color: kind.hue }}>Import · {label}</p>
                <h2 className="font-display mt-2 text-3xl">All rows, or none</h2>
                <p className="mt-1 text-sm text-paper/55">Every row is checked first. Nothing is saved until the whole file is right.</p>
              </div>
              <button onClick={onClose} aria-label="Close" className="rounded-full p-2 text-mute hover:bg-paper/10 hover:text-paper">
                <X size={18} />
              </button>
            </div>

            <a href={`/api/v1/masters/${path}/template`} className="mt-5 inline-flex items-center gap-2 rounded-full border hairline px-3 py-1.5 text-xs text-paper/70 hover:border-paper/30 hover:text-paper">
              <Download size={13} /> Template with the expected columns
            </a>

            <AnimatePresence mode="wait">
              {(stage.s === 'idle' || stage.s === 'bad') && (
                <motion.div
                  key="drop"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  onDragOver={(e) => {
                    e.preventDefault()
                    setOver(true)
                  }}
                  onDragLeave={() => setOver(false)}
                  onDrop={(e) => {
                    e.preventDefault()
                    setOver(false)
                    const f = e.dataTransfer.files[0]
                    if (f) check(f)
                  }}
                  onClick={() => input.current?.click()}
                  className="relative mt-5 flex cursor-pointer flex-col items-center justify-center overflow-hidden rounded-3xl px-6 py-10 text-center"
                >
                  {/* A dashed border that runs while a file hovers. */}
                  <svg className="pointer-events-none absolute inset-0 h-full w-full" preserveAspectRatio="none">
                    <motion.rect x="1" y="1" style={{ width: 'calc(100% - 2px)', height: 'calc(100% - 2px)' }} rx="24" fill="none" stroke={over ? kind.hue : 'rgba(242,235,221,0.18)'} strokeWidth="1.5" strokeDasharray="8 8" animate={{ strokeDashoffset: over ? [0, -32] : 0 }} transition={{ repeat: over ? Infinity : 0, duration: 0.8, ease: 'linear' }} />
                  </svg>
                  <motion.div animate={{ y: over ? -6 : 0, scale: over ? 1.1 : 1 }} transition={{ type: 'spring', stiffness: 300, damping: 18 }}>
                    <UploadCloud size={34} style={{ color: over ? kind.hue : undefined }} className="text-paper/50" />
                  </motion.div>
                  <p className="mt-3 text-sm">{over ? 'Drop to check' : 'Drop a CSV here, or click to choose'}</p>
                  <p className="mt-1 font-mono text-[10px] uppercase tracking-widest text-mute">UTF-8 · up to 2,000 rows</p>
                  <input
                    ref={input}
                    type="file"
                    accept=".csv,text/csv"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0]
                      if (f) check(f)
                      e.target.value = ''
                    }}
                  />
                </motion.div>
              )}
              {(stage.s === 'checking' || stage.s === 'saving') && (
                <motion.div key="busy" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="mt-5 flex items-center gap-3 rounded-3xl border hairline px-5 py-8">
                  <Loader2 size={18} className="animate-spin" style={{ color: kind.hue }} />
                  <span className="text-sm">{stage.s === 'checking' ? `Checking every row of ${stage.name}…` : `Saving ${stage.rows} rows…`}</span>
                </motion.div>
              )}
              {stage.s === 'ready' && (
                <motion.div key="ready" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="mt-5 rounded-3xl border border-leaf/30 bg-leaf/5 p-5">
                  <div className="flex items-center gap-3">
                    <FileSpreadsheet size={20} className="text-leaf" />
                    <p className="text-sm">
                      <span className="font-medium">{stage.name}</span>: all {stage.rows} rows pass every check.
                    </p>
                  </div>
                  <div className="mt-4 flex gap-2">
                    <motion.button whileHover={{ scale: 1.03 }} whileTap={{ scale: 0.97 }} onClick={save} className="h-11 rounded-2xl bg-leaf px-5 text-sm font-medium text-ink">
                      Import {stage.rows} rows
                    </motion.button>
                    <button onClick={() => setStage({ s: 'idle' })} className="h-11 rounded-2xl px-4 text-sm text-mute hover:text-paper">
                      Choose another file
                    </button>
                  </div>
                </motion.div>
              )}
              {stage.s === 'done' && (
                <motion.div key="done" initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} className="mt-5 flex flex-col items-center rounded-3xl border border-leaf/30 bg-leaf/5 py-10">
                  <motion.div initial={{ scale: 0, rotate: -40 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: 'spring', stiffness: 260, damping: 14 }}>
                    <CheckCircle2 size={44} className="text-leaf" />
                  </motion.div>
                  <p className="font-display mt-3 text-2xl">{stage.created} saved</p>
                  <button onClick={onClose} className="mt-4 text-sm text-mute hover:text-paper">
                    Close
                  </button>
                </motion.div>
              )}
            </AnimatePresence>

            {stage.s === 'bad' && (
              <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1, x: [0, -6, 6, -3, 0] }} className="mt-5 rounded-3xl border border-coral/30 bg-coral/5 p-5" role="alert">
                <p className="text-sm text-coral">
                  {stage.name}: {stage.message}
                </p>
                {stage.rows.length > 0 && (
                  <ol className="mt-3 max-h-64 overflow-y-auto">
                    {stage.rows.map((r, i) => (
                      <motion.li key={i} initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: Math.min(i, 20) * 0.03 }} className="grid grid-cols-[64px_1fr] gap-3 border-t border-coral/10 py-2 text-xs">
                        <span className="font-mono text-coral">{r.line ? `row ${r.line}` : '—'}</span>
                        <span>
                          <span className="font-mono text-paper/80">{r.field}</span> <span className="text-paper/60">{r.problem}</span>
                        </span>
                      </motion.li>
                    ))}
                  </ol>
                )}
                <p className="mt-3 text-xs text-paper/50">Fix the rows in your spreadsheet and drop the file again.</p>
              </motion.div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
