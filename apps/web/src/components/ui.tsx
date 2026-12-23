import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useState, type ReactNode } from 'react'

/** The top of a module page: kicker, heading, one line of purpose. */
export function PageHeader({ kicker, title, hue, children, right }: { kicker: string; title: ReactNode; hue: string; children?: ReactNode; right?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <p className="font-mono text-[11px] uppercase tracking-[0.3em]" style={{ color: hue }}>
          {kicker}
        </p>
        <h1 className="font-display text-4xl md:text-5xl">{title}</h1>
        {children && <p className="mt-1 max-w-2xl text-sm text-mute">{children}</p>}
      </div>
      {right}
    </header>
  )
}

/** Pill tabs with a sliding highlight. */
export function Tabs<T extends string>({ tabs, value, onChange, id, hue = 'var(--color-paper)' }: { tabs: { id: T; label: string; count?: number }[]; value: T; onChange: (t: T) => void; id: string; hue?: string }) {
  if (tabs.length < 2) return null
  return (
    <nav className="mb-6 flex max-w-full gap-1 overflow-x-auto rounded-full border hairline bg-ink-2 p-1">
      {tabs.map((t) => (
        <button key={t.id} onClick={() => onChange(t.id)} className="relative shrink-0 rounded-full px-4 py-2 text-sm">
          {value === t.id && <motion.span layoutId={id} className="absolute inset-0 rounded-full" style={{ background: hue }} transition={{ type: 'spring', stiffness: 400, damping: 32 }} />}
          <span className={`relative ${value === t.id ? 'text-ink' : 'text-mute hover:text-paper'}`}>
            {t.label}
            {t.count !== undefined && t.count > 0 && <span className="ml-1.5 rounded-full bg-coral px-1.5 font-mono text-[10px] text-ink">{t.count}</span>}
          </span>
        </button>
      ))}
    </nav>
  )
}

/** A short message at the bottom right: `say(text)` shows it for four seconds. */
export function useToast() {
  const [text, setText] = useState<{ t: string; bad: boolean } | null>(null)
  const say = useCallback((t: string, bad = false) => {
    setText({ t, bad })
    window.setTimeout(() => setText((cur) => (cur?.t === t ? null : cur)), 4500)
  }, [])
  const node = (
    <AnimatePresence>
      {text && (
        <motion.p
          role="status"
          initial={{ y: 40, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: 40, opacity: 0 }}
          className={`fixed bottom-24 right-6 z-[70] max-w-sm rounded-2xl md:bottom-6 px-4 py-3 text-sm shadow-xl ${text.bad ? 'bg-coral text-ink' : 'bg-paper text-ink'}`}
        >
          {text.t}
        </motion.p>
      )}
    </AnimatePresence>
  )
  return [node, say] as const
}

/** A ring that fills to a percentage: matches, fills, shares. */
export function Ring({ value, size = 56, hue, label }: { value: number; size?: number; hue: string; label?: string }) {
  const r = size / 2 - 5
  const c = 2 * Math.PI * r
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} aria-label={label ?? `${Math.round(value)}%`}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeOpacity={0.1} strokeWidth={5} />
        <motion.circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={hue} strokeWidth={5} strokeLinecap="round" strokeDasharray={c} initial={{ strokeDashoffset: c }} animate={{ strokeDashoffset: c * (1 - Math.min(100, value) / 100) }} transition={{ duration: 1, ease: [0.16, 1, 0.3, 1] }} />
      </svg>
      <span className="absolute inset-0 flex items-center justify-center font-mono text-xs">{Math.round(value)}%</span>
    </div>
  )
}

/** A centred panel over the page. */
export function Sheet({ open, onClose, title, children, hue = 'var(--color-paper)' }: { open: boolean; onClose: () => void; title: string; children: ReactNode; hue?: string }) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-[60] flex items-end justify-center bg-ink/70 p-3 backdrop-blur-sm md:items-center" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
          <motion.div
            role="dialog"
            aria-label={title}
            initial={{ y: 40, scale: 0.97 }}
            animate={{ y: 0, scale: 1 }}
            exit={{ y: 40, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 320, damping: 30 }}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-3xl border hairline bg-ink-2 p-6"
          >
            <div className="mb-4 flex items-center justify-between gap-3">
              <h2 className="font-display text-2xl" style={{ color: hue }}>
                {title}
              </h2>
              <button onClick={onClose} className="rounded-full border hairline px-3 py-1 text-xs text-mute hover:text-paper">
                Close
              </button>
            </div>
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

export const field = 'w-full rounded-xl border hairline bg-ink px-3 py-2 text-sm outline-none focus:border-paper/40'
export const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
export const time = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' })
export const day = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
