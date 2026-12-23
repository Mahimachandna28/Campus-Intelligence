import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { CornerDownLeft, Search, Zap, FileSearch } from 'lucide-react'
import type { NAV } from './Shell'

type Item = { label: string; hint: string; to: string; hue: string; kind: 'Go to' | 'Action' | 'Record' }

export function CommandPalette({ open, onClose, items }: { open: boolean; onClose: () => void; items: typeof NAV }) {
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const navigate = useNavigate()

  const all: Item[] = useMemo(
    () => [
      ...items.map((n) => ({ label: n.label, hint: n.to, to: n.to, hue: n.hue, kind: 'Go to' as const })),
      { label: 'APP-2026-0187 · Riya Verma', hint: 'Application · enrolled', to: '/app/admissions', hue: '#3DDBD9', kind: 'Record' },
      { label: 'STU-27-0034 · DCA Section B', hint: 'Student', to: '/app/admissions', hue: '#3DDBD9', kind: 'Record' },
      { label: 'RCT-2026-1129', hint: 'Receipt · ₹28,600', to: '/app/finance', hue: '#7EE081', kind: 'Record' },
      { label: 'Import bank statement', hint: 'Finance', to: '/app/finance', hue: '#7EE081', kind: 'Action' },
      { label: 'Check timetable v4 for clashes', hint: 'Timetable', to: '/app/timetable', hue: '#B79CFF', kind: 'Action' },
      { label: 'Ask a policy question', hint: 'Campus Knowledge', to: '/app/policies', hue: '#FFD166', kind: 'Action' },
      { label: 'Book a room', hint: 'Campus desk', to: '/app/campus', hue: '#FF8A5B', kind: 'Action' },
      { label: 'Report a broken fan, leak or spark', hint: 'Campus desk · service request', to: '/app/campus', hue: '#FF8A5B', kind: 'Action' },
      { label: 'Junior Database Assistant · shortlist', hint: 'Placement', to: '/app/placement', hue: '#F78FB3', kind: 'Record' },
    ],
    [items],
  )
  const results = useMemo(() => {
    const s = q.trim().toLowerCase()
    if (!s) return all
    return all.filter((i) => (i.label + ' ' + i.hint).toLowerCase().includes(s))
  }, [q, all])

  useEffect(() => {
    if (open) {
      setQ('')
      setSel(0)
      setTimeout(() => input.current?.focus(), 30)
    }
  }, [open])

  const go = (i: Item | undefined) => {
    if (!i) return
    navigate(i.to)
    onClose()
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-[70] flex items-start justify-center px-4 pt-[14vh]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <motion.div className="absolute inset-0 bg-ink/60 backdrop-blur-md" onClick={onClose} />
          <motion.div
            role="dialog"
            aria-label="Command palette"
            initial={{ y: -20, scale: 0.94, opacity: 0, rotateX: 12 }}
            animate={{ y: 0, scale: 1, opacity: 1, rotateX: 0 }}
            exit={{ y: -10, scale: 0.96, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 360, damping: 28 }}
            style={{ transformPerspective: 900 }}
            className="glass relative w-full max-w-xl overflow-hidden rounded-3xl shadow-2xl shadow-black/60"
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose()
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setSel((s) => Math.min(results.length - 1, s + 1))
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault()
                setSel((s) => Math.max(0, s - 1))
              }
              if (e.key === 'Enter') go(results[sel])
            }}
          >
            <div className="flex items-center gap-3 border-b hairline px-5 py-4">
              <Search size={18} className="text-marigold" />
              <input
                ref={input}
                value={q}
                onChange={(e) => {
                  setQ(e.target.value)
                  setSel(0)
                }}
                placeholder="Find a student, receipt, office or action…"
                className="flex-1 bg-transparent text-lg outline-none placeholder:text-mute"
              />
              <kbd className="rounded-md bg-ink-3 px-2 py-1 font-mono text-[10px] text-mute">ESC</kbd>
            </div>
            <ul className="no-scrollbar max-h-[50vh] overflow-y-auto p-2">
              {results.length === 0 && <li className="px-4 py-10 text-center text-mute">Nothing matches “{q}”.</li>}
              {results.map((r, i) => {
                const Icon = r.kind === 'Action' ? Zap : r.kind === 'Record' ? FileSearch : CornerDownLeft
                return (
                  <motion.li key={r.label} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.02 }}>
                    <button onMouseEnter={() => setSel(i)} onClick={() => go(r)} className="relative flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left">
                      {sel === i && <motion.span layoutId="pal-sel" className="absolute inset-0 rounded-2xl bg-paper/[0.07]" transition={{ type: 'spring', stiffness: 500, damping: 35 }} />}
                      <span className="relative flex h-8 w-8 items-center justify-center rounded-xl" style={{ background: r.hue + '22', color: r.hue }}>
                        <Icon size={15} />
                      </span>
                      <span className="relative flex-1">
                        <span className="block text-sm">{r.label}</span>
                        <span className="block font-mono text-[10px] uppercase tracking-widest text-mute">
                          {r.kind} · {r.hint}
                        </span>
                      </span>
                      {sel === i && <CornerDownLeft size={14} className="relative text-mute" />}
                    </button>
                  </motion.li>
                )
              })}
            </ul>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
