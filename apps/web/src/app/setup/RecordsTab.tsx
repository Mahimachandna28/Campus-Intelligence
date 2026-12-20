import { AnimatePresence, motion } from 'motion/react'
import { useMemo, useState } from 'react'
import { AlertTriangle, BadgeCheck, FileUp, Plus, Search, Undo2 } from 'lucide-react'
import { api, ApiError } from '../../lib/api'
import { useSession } from '../../lib/session'
import { CsvImport } from './CsvImport'
import { KINDS, STATUS_HUE, type Row, type Summary } from './kinds'
import { RecordDrawer } from './RecordDrawer'
import { invalidate, useLabels, useRecords } from './useRecords'
import { WeekGrid } from './WeekGrid'

/** One kind of master record: search, add, import and (for rules) approve. */
export function RecordsTab({ s, onCount, flash }: { s: Summary; onCount: (n: number) => void; flash: (t: string, tone?: 'ok' | 'bad') => void }) {
  const kind = KINDS[s.path]
  const { session } = useSession()
  const [q, setQ] = useState('')
  const [adding, setAdding] = useState(false)
  const [importing, setImporting] = useState(false)
  const { state, reload, setState } = useRecords(s.path)
  const refs = useMemo(() => kind.columns.filter((c) => c.ref).map((c) => c.ref!), [kind])
  const labels = useLabels(refs)

  const shown = (r: Row, key: string, ref?: string) => {
    const c = kind.columns.find((x) => x.key === key)!
    const v = r[key]
    if (ref) return labels[ref]?.[String(v)] ?? '…'
    if (c.format) return c.format(v, r)
    return v === null || v === undefined || v === '' ? '—' : String(v)
  }

  const rows = state.status === 'ready' ? state.rows.filter((r) => !q.trim() || kind.columns.some((c) => shown(r, c.key, c.ref).toLowerCase().includes(q.trim().toLowerCase()))) : []

  const decide = async (r: Row, action: 'approve' | 'withdraw') => {
    try {
      const next = await api<Row>(`/masters/${s.path}/${r.id}/${action}`, { method: 'POST', version: r.version })
      setState((st) => (st.status === 'ready' ? { status: 'ready', rows: st.rows.map((x) => (x.id === r.id ? next : x)) } : st))
      flash(action === 'approve' ? 'Approved. It applies from its start date.' : 'Withdrawn. History keeps it.')
    } catch (e) {
      const err = e as ApiError
      flash(err.code === 'OVERLAP' ? 'Another approved version covers the same dates. Withdraw it first.' : err.message, 'bad')
    }
  }

  const grid = `repeat(${kind.columns.length}, minmax(0, 1fr))${s.approval ? ' 150px' : ''}`

  return (
    <div>
      <div className="flex flex-col gap-3 md:flex-row md:items-center">
        <label className="flex flex-1 items-center gap-3 rounded-2xl border hairline bg-ink-2 px-4 focus-within:border-paper/30">
          <Search size={16} className="text-mute" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${s.label.toLowerCase()}`} className="h-11 flex-1 bg-transparent text-sm outline-none placeholder:text-mute" />
        </label>
        {s.can_manage && s.csv && (
          <motion.button whileHover={{ scale: 1.03 }} whileTap={{ scale: 0.97 }} onClick={() => setImporting(true)} className="flex h-11 items-center justify-center gap-2 rounded-2xl border hairline px-4 text-sm hover:border-paper/30">
            <FileUp size={16} /> Import CSV
          </motion.button>
        )}
        {s.can_manage && (
          <motion.button whileHover={{ scale: 1.03 }} whileTap={{ scale: 0.97 }} onClick={() => setAdding(true)} className="flex h-11 items-center justify-center gap-2 rounded-2xl px-5 text-sm font-medium text-ink" style={{ background: kind.hue }}>
            <Plus size={16} /> Add
          </motion.button>
        )}
      </div>

      {s.path === 'time-slots' && state.status === 'ready' && <WeekGrid slots={state.rows} hue={kind.hue} />}

      <div className="mt-5 overflow-hidden rounded-[24px] border hairline bg-ink-2/60">
        <div className="hidden gap-4 border-b hairline px-5 py-3 font-mono text-[10px] uppercase tracking-widest text-mute md:grid md:grid-cols-(--cols)" style={{ ['--cols' as string]: grid }}>
          {kind.columns.map((c) => (
            <span key={c.key}>{c.label}</span>
          ))}
          {s.approval && <span className="text-right">Decision</span>}
        </div>
        {state.status === 'loading' && (
          <div className="space-y-px">
            {Array.from({ length: 5 }, (_, i) => (
              <div key={i} className="h-14 animate-pulse bg-paper/[0.03]" style={{ animationDelay: `${i * 90}ms` }} />
            ))}
          </div>
        )}
        {state.status === 'error' && (
          <div className="flex items-center gap-3 px-5 py-10 text-coral">
            <AlertTriangle size={18} /> {state.message}
            <button onClick={() => reload()} className="ml-auto text-sm underline">
              Try again
            </button>
          </div>
        )}
        {state.status === 'ready' && rows.length === 0 && (
          <p className="px-5 py-14 text-center text-mute">{q ? 'Nothing matches this search.' : `No ${s.label.toLowerCase()} yet.${s.can_manage ? ' Add one or import a CSV.' : ''}`}</p>
        )}
        <ul>
          <AnimatePresence initial={false}>
            {rows.map((r, i) => (
              <motion.li
                key={r.id}
                layout
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: r.status === 'withdrawn' || r.status === 'retired' ? 0.5 : 1, y: 0 }}
                exit={{ opacity: 0 }}
                transition={{ delay: Math.min(i, 14) * 0.025, type: 'spring', stiffness: 320, damping: 30 }}
                className="group relative grid grid-cols-2 gap-x-4 gap-y-1 border-b hairline px-5 py-3.5 text-sm last:border-0 md:grid-cols-(--cols) md:items-center md:gap-4"
                style={{ ['--cols' as string]: grid }}
              >
                <span className="absolute inset-y-0 left-0 w-[3px] origin-top scale-y-0 transition-transform duration-300 group-hover:scale-y-100" style={{ background: kind.hue }} />
                  {kind.columns.map((c) => (
                    <span key={c.key} className={`truncate ${c.mono ? 'font-mono text-[13px]' : ''}`} title={shown(r, c.key, c.ref)}>
                      {c.key === 'status' ? <Status v={String(r.status)} /> : shown(r, c.key, c.ref)}
                    </span>
                  ))}
                  {s.approval && (
                    <span className="col-span-2 flex justify-end gap-2 md:col-span-1">
                      {r.status === 'draft' && s.approval.can_approve && r.created_by !== session?.me.user.id && (
                        <motion.button whileHover={{ scale: 1.05 }} whileTap={{ scale: 0.95 }} onClick={() => decide(r, 'approve')} className="flex items-center gap-1.5 rounded-full bg-leaf/15 px-3 py-1.5 text-xs text-leaf">
                          <BadgeCheck size={13} /> Approve
                        </motion.button>
                      )}
                      {r.status === 'draft' && r.created_by === session?.me.user.id && <span className="text-xs text-mute">Needs a second person</span>}
                      {r.status === 'approved' && s.approval.can_approve && (
                        <button onClick={() => decide(r, 'withdraw')} className="flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs text-mute hover:bg-paper/10 hover:text-paper">
                          <Undo2 size={13} /> Withdraw
                        </button>
                      )}
                    </span>
                  )}
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>
      </div>

      <RecordDrawer
        open={adding}
        path={s.path}
        label={s.label}
        kind={kind}
        onClose={() => setAdding(false)}
        onSaved={(r) => {
          setState((st) => (st.status === 'ready' ? { status: 'ready', rows: [r, ...st.rows] } : st))
          invalidate(s.path)
          onCount(1)
          flash('Saved. It is in the history.')
        }}
      />
      <CsvImport
        open={importing}
        path={s.path}
        label={s.label}
        kind={kind}
        onClose={() => setImporting(false)}
        onImported={(n) => {
          reload()
          invalidate(s.path)
          onCount(n)
          flash(`${n} imported.`)
        }}
      />
    </div>
  )
}

function Status({ v }: { v: string }) {
  const hue = STATUS_HUE[v] ?? '#8F93A3'
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs" style={{ background: `${hue}1f`, color: hue }}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: hue }} />
      {v.replace(/_/g, ' ')}
    </span>
  )
}
