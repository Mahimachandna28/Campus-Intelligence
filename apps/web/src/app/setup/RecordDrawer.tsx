import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { Loader2, X } from 'lucide-react'
import { api, ApiError, newIdempotencyKey } from '../../lib/api'
import type { Field, Kind, Row } from './kinds'
import { useLabels } from './useRecords'

/** Add one record. The form is built from the kind's fields; the API checks everything again. */
export function RecordDrawer({ open, path, label, kind, onClose, onSaved }: { open: boolean; path: string; label: string; kind: Kind; onClose: () => void; onSaved: (r: Row) => void }) {
  const [values, setValues] = useState<Record<string, string | boolean>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const key = useRef(newIdempotencyKey())
  const refs = kind.form.filter((f) => f.type === 'ref').map((f) => (f as { to: string }).to)
  const labels = useLabels(refs)

  useEffect(() => {
    if (open) {
      key.current = newIdempotencyKey()
      setValues({})
      setError(null)
    }
  }, [open])

  const problem = (name: string) => error?.fields.find((f) => f.name === name || f.name.startsWith(`${name} `))?.problem

  const body = () =>
    Object.fromEntries(
      kind.form
        .map((f) => [f, values[f.key]] as const)
        .filter(([, v]) => v !== undefined && v !== '')
        .map(([f, v]) => [f.key, f.type === 'number' ? Number(v) : f.type === 'list' ? String(v).split(',').map((s) => s.trim()).filter(Boolean) : v]),
    )

  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      const r = await api<Row>(`/masters/${path}`, { method: 'POST', idempotencyKey: key.current, body: body() })
      onSaved(r)
      onClose()
    } catch (e) {
      setError(e as ApiError)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-[60] flex justify-end" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <motion.div className="absolute inset-0 bg-ink/60 backdrop-blur-sm" onClick={onClose} />
          <motion.form
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'spring', stiffness: 260, damping: 30 }}
            onSubmit={(e) => {
              e.preventDefault()
              submit()
            }}
            className="relative flex h-full w-full max-w-[460px] flex-col overflow-y-auto border-l hairline bg-ink-2 p-7"
          >
            <div className="flex items-start justify-between">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.3em]" style={{ color: kind.hue }}>New · {label}</p>
                <h2 className="font-display mt-2 text-3xl">Add a record</h2>
                <p className="mt-1 text-sm text-paper/55">{kind.blurb}</p>
              </div>
              <button type="button" onClick={onClose} aria-label="Close" className="rounded-full p-2 text-mute hover:bg-paper/10 hover:text-paper">
                <X size={18} />
              </button>
            </div>

            <div className="mt-7 flex flex-col gap-4">
              {kind.form.map((f, i) => (
                <motion.label key={f.key} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.08 + i * 0.04 }} className="block">
                  <span className="flex items-baseline justify-between text-xs text-paper/70">
                    {f.label}
                    {f.optional && <span className="font-mono text-[9px] uppercase tracking-widest text-mute">optional</span>}
                  </span>
                  <Input f={f} value={values[f.key]} options={f.type === 'ref' ? labels[f.to] : undefined} onChange={(v) => setValues((s) => ({ ...s, [f.key]: v }))} />
                  <AnimatePresence>
                    {problem(f.key) && (
                      <motion.span initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} className="mt-1 block text-xs text-coral">
                        {problem(f.key)}
                      </motion.span>
                    )}
                  </AnimatePresence>
                </motion.label>
              ))}
            </div>

            <AnimatePresence>
              {error && !kind.form.some((f) => problem(f.key)) && (
                <motion.p initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: [0, -6, 6, -3, 0] }} exit={{ opacity: 0 }} role="alert" className="mt-5 rounded-2xl border border-coral/30 bg-coral/10 px-4 py-3 text-sm text-coral">
                  {error.message}
                  {error.fields.map((f) => (
                    <span key={f.name} className="mt-1 block text-xs opacity-80">
                      {f.name}: {f.problem}
                    </span>
                  ))}
                </motion.p>
              )}
            </AnimatePresence>

            <motion.button whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.98 }} disabled={busy} className="mt-auto flex h-12 items-center justify-center gap-2 rounded-2xl text-sm font-medium text-ink disabled:opacity-60" style={{ background: kind.hue }}>
              {busy ? <Loader2 size={16} className="animate-spin" /> : 'Save'}
            </motion.button>
          </motion.form>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

const inputCls = 'mt-1.5 h-11 w-full rounded-xl border hairline bg-ink px-3 text-sm outline-none transition-colors focus:border-paper/40'

function Input({ f, value, options, onChange }: { f: Field; value: string | boolean | undefined; options?: Record<string, string>; onChange: (v: string | boolean) => void }) {
  const v = typeof value === 'string' ? value : ''
  switch (f.type) {
    case 'select':
      return (
        <select className={inputCls} value={v} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose…</option>
          {f.options.map((o) => (
            <option key={o} value={o}>
              {o.replace(/_/g, ' ')}
            </option>
          ))}
        </select>
      )
    case 'ref':
      return (
        <select className={inputCls} value={v} onChange={(e) => onChange(e.target.value)}>
          <option value="">{options ? 'Choose…' : 'Loading…'}</option>
          {Object.entries(options ?? {}).map(([id, t]) => (
            <option key={id} value={id}>
              {t}
            </option>
          ))}
        </select>
      )
    case 'bool':
      return (
        <button type="button" onClick={() => onChange(!value)} className={`mt-1.5 flex h-7 w-12 items-center rounded-full p-1 transition-colors ${value ? 'bg-leaf' : 'bg-ink-3'}`}>
          <motion.span layout className={`h-5 w-5 rounded-full bg-paper ${value ? 'ml-auto' : ''}`} />
        </button>
      )
    case 'number':
      return <input className={inputCls} type="number" min={f.min} max={f.max} value={v} onChange={(e) => onChange(e.target.value)} />
    default:
      return (
        <input
          className={`${inputCls} ${'upper' in f && f.upper ? 'font-mono uppercase' : ''}`}
          type={f.type === 'date' ? 'date' : f.type === 'time' ? 'time' : 'text'}
          placeholder={'placeholder' in f ? f.placeholder : undefined}
          value={v}
          onChange={(e) => onChange(e.target.value)}
        />
      )
  }
}
