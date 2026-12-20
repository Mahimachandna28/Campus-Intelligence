import { AnimatePresence, motion } from 'motion/react'
import { useRef, useState } from 'react'
import { FileText, Loader2, RotateCcw, Sparkles, Upload } from 'lucide-react'
import type { Application, ChecklistItem, Doc } from './types'

type Fields = { name_on_document?: string; percent?: number; issued_on?: string }

const REASONS = ['The scan is blurred. Please upload a clear photo of the whole page.', 'Part of the page is cut off. Please upload the whole page.', 'This is a different document. Please upload the one asked for.']

/**
 * The file on the left, the check on the right (PRD §6.1 I). Suggestions read
 * from the file are only suggestions: the officer types what the paper says.
 */
export function DocumentDesk({
  app,
  item,
  doc,
  canVerify,
  canUpload,
  busy,
  onVerify,
  onReturn,
  onUpload,
}: {
  app: Application
  item: ChecklistItem | null
  doc: Doc | null
  canVerify: boolean
  canUpload: boolean
  busy: string | null
  onVerify: (d: Doc, fields: Fields) => Promise<unknown>
  onReturn: (d: Doc, reason: string) => Promise<unknown>
  onUpload: (kind: string, file: File) => Promise<unknown>
}) {
  const s = (doc?.suggested ?? {}) as Fields
  const [percent, setPercent] = useState(s.percent !== undefined ? String(s.percent) : '')
  const [name, setName] = useState(s.name_on_document ?? '')
  const [mode, setMode] = useState<'verify' | 'return'>('verify')
  const [reason, setReason] = useState('')
  const [stamped, setStamped] = useState(false)
  const [drag, setDrag] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  if (!item) return null

  const marksheet = item.kind === 'class_12_marksheet'
  const verify = async () => {
    if (!doc) return
    const fields: Fields = {}
    if (name.trim()) fields.name_on_document = name.trim()
    if (marksheet && percent.trim()) fields.percent = Number(percent)
    try {
      await onVerify(doc, fields)
      setStamped(true)
    } catch {
      // The page shows the message.
    }
  }
  const send = (file: File | undefined) => {
    if (file) onUpload(item.kind, file).catch(() => {})
  }
  const canReplace = canUpload && (item.status === 'missing' || item.status === 'returned' || item.status === 'uploaded')

  return (
    <div className="grid gap-4 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
      <div
        className={`relative min-h-[420px] overflow-hidden rounded-3xl border bg-ink-2 ${drag ? 'border-teal' : 'hairline'}`}
        onDragOver={(e) => {
          if (!canReplace) return
          e.preventDefault()
          setDrag(true)
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault()
          setDrag(false)
          if (canReplace) send(e.dataTransfer.files[0])
        }}
      >
        {doc ? (
          doc.mime === 'application/pdf' ? (
            <object key={doc.url} data={doc.url} type="application/pdf" className="h-[520px] w-full" aria-label={doc.label}>
              <div className="flex h-[420px] flex-col items-center justify-center gap-3 text-mute">
                <FileText size={40} />
                <a href={doc.url} target="_blank" rel="noreferrer" className="text-teal underline-offset-4 hover:underline">
                  Open {doc.original_name ?? 'the PDF'}
                </a>
              </div>
            </object>
          ) : (
            <img key={doc.url} src={doc.url} alt={doc.label} className="h-[520px] w-full object-contain" />
          )
        ) : (
          <div className="flex h-[420px] flex-col items-center justify-center gap-3 p-8 text-center text-mute">
            <Upload size={36} />
            <p>No {item.label.toLowerCase()} yet.</p>
            {canUpload && <p className="text-xs">Drop a PDF, JPG or PNG here (10 MB at most).</p>}
          </div>
        )}

        <AnimatePresence>
          {item.status === 'verified' && (
            <motion.div
              key="stamp"
              initial={stamped ? { scale: 3, rotate: -30, opacity: 0 } : false}
              animate={{ scale: 1, rotate: -12, opacity: 1 }}
              transition={{ type: 'spring', stiffness: 260, damping: 14 }}
              className="pointer-events-none absolute right-6 top-6 rounded-xl border-4 border-leaf px-4 py-1.5 font-display text-2xl uppercase tracking-widest text-leaf"
              style={{ mixBlendMode: 'screen' }}
              data-testid="verified-stamp"
            >
              Verified
            </motion.div>
          )}
          {item.status === 'returned' && (
            <motion.div initial={{ y: -40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} className="absolute inset-x-4 top-4 rounded-2xl bg-coral/90 p-3 text-sm text-ink">
              <strong>Returned:</strong> {item.return_reason}
            </motion.div>
          )}
        </AnimatePresence>
        {drag && <div className="absolute inset-0 flex items-center justify-center bg-teal/10 font-display text-2xl text-teal">Drop to upload</div>}
      </div>

      <div className="flex flex-col gap-3">
        {doc && (
          <p className="font-mono text-[11px] text-mute">
            {doc.original_name ?? doc.label} · {(doc.size_bytes / 1024).toFixed(0)} KB · uploaded {new Date(doc.uploaded_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
          </p>
        )}

        {doc && item.status === 'uploaded' && canVerify && (
          <div className="rounded-3xl border hairline bg-ink-2 p-5">
            <div className="glass mb-4 flex rounded-full p-1">
              {(['verify', 'return'] as const).map((m) => (
                <button key={m} onClick={() => setMode(m)} className="relative flex-1 rounded-full py-1.5 text-xs">
                  {mode === m && <motion.span layoutId="desk-mode" className={`absolute inset-0 rounded-full ${m === 'verify' ? 'bg-leaf' : 'bg-coral'}`} />}
                  <span className={`relative ${mode === m ? 'text-ink' : 'text-paper/70'}`}>{m === 'verify' ? 'Verify' : 'Return'}</span>
                </button>
              ))}
            </div>
            <AnimatePresence mode="wait">
              {mode === 'verify' ? (
                <motion.form
                  key="v"
                  initial={{ opacity: 0, x: -10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 10 }}
                  onSubmit={(e) => {
                    e.preventDefault()
                    verify()
                  }}
                  className="flex flex-col gap-3"
                >
                  {Object.keys(s).length > 0 && (
                    <p className="flex items-start gap-2 rounded-xl bg-lilac/10 p-3 text-xs text-lilac">
                      <Sparkles size={13} className="mt-0.5 shrink-0" /> Read from the file. Check each value against the paper before you verify.
                    </p>
                  )}
                  <label className="block">
                    <span className="text-xs text-paper/70">Name on the document</span>
                    <input value={name} onChange={(e) => setName(e.target.value)} placeholder={app.full_name} className="mt-1 w-full rounded-xl border hairline bg-ink px-3 py-2.5 text-sm outline-none focus:border-leaf" />
                  </label>
                  {marksheet && (
                    <label className="block">
                      <span className="text-xs text-paper/70">Class 12 result (%) — counts for the rules</span>
                      <input value={percent} onChange={(e) => setPercent(e.target.value)} inputMode="decimal" required className="mt-1 w-full rounded-xl border hairline bg-ink px-3 py-2.5 font-mono text-sm outline-none focus:border-leaf" aria-label="Class 12 percent" />
                    </label>
                  )}
                  <motion.button whileTap={{ scale: 0.96 }} disabled={busy === 'verify'} className="mt-1 flex items-center justify-center gap-2 rounded-full bg-leaf py-2.5 text-sm font-medium text-ink disabled:opacity-50">
                    {busy === 'verify' && <Loader2 size={14} className="animate-spin" />} Verify {item.label.toLowerCase()}
                  </motion.button>
                </motion.form>
              ) : (
                <motion.form
                  key="r"
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -10 }}
                  onSubmit={(e) => {
                    e.preventDefault()
                    onReturn(doc, reason).catch(() => {})
                  }}
                  className="flex flex-col gap-2"
                >
                  <span className="text-xs text-paper/70">Tell the applicant what to fix, in simple words</span>
                  {REASONS.map((r) => (
                    <button type="button" key={r} onClick={() => setReason(r)} className={`rounded-xl border px-3 py-2 text-left text-xs ${reason === r ? 'border-coral text-paper' : 'hairline text-paper/60 hover:text-paper'}`}>
                      {r}
                    </button>
                  ))}
                  <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} className="rounded-xl border hairline bg-ink px-3 py-2 text-sm outline-none focus:border-coral" aria-label="Reason" />
                  <button disabled={busy === 'return' || reason.trim().length < 5} className="mt-1 flex items-center justify-center gap-2 rounded-full bg-coral py-2.5 text-sm font-medium text-ink disabled:opacity-45">
                    <RotateCcw size={14} /> Return to the applicant
                  </button>
                </motion.form>
              )}
            </AnimatePresence>
          </div>
        )}

        {doc?.fields && item.status === 'verified' && (
          <div className="rounded-3xl border border-leaf/30 bg-leaf/5 p-4 text-sm">
            <p className="mb-1 font-mono text-[10px] uppercase tracking-[0.2em] text-leaf">Checked values</p>
            {doc.fields.name_on_document ? <p>Name: {String(doc.fields.name_on_document)}</p> : null}
            {doc.fields.percent !== undefined ? <p>Result: {String(doc.fields.percent)}%</p> : null}
          </div>
        )}

        {canReplace && (
          <>
            <input ref={input} type="file" accept="application/pdf,image/jpeg,image/png" className="hidden" onChange={(e) => send(e.target.files?.[0])} data-testid="staff-upload" />
            <button onClick={() => input.current?.click()} disabled={busy === 'upload'} className="flex items-center justify-center gap-2 rounded-2xl border border-dashed border-paper/20 py-3 text-sm text-paper/70 hover:border-teal hover:text-teal">
              {busy === 'upload' ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />} {doc ? 'Upload a new file' : `Upload the ${item.label.toLowerCase()}`}
            </button>
          </>
        )}
      </div>
    </div>
  )
}
