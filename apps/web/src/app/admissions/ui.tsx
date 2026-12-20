import { motion } from 'motion/react'
import { Loader2 } from 'lucide-react'

export function Panel({ title, hue, children }: { title: string; hue: string; children: React.ReactNode }) {
  return (
    <motion.section initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} className="rounded-3xl border hairline bg-ink-2 p-5">
      <h2 className="mb-4 flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.25em]" style={{ color: hue }}>
        <span className="h-1.5 w-1.5 rounded-full" style={{ background: hue }} /> {title}
      </h2>
      {children}
    </motion.section>
  )
}

export function Action({ label, onClick, busy, disabled, hint, tone = 'teal' }: { label: string; onClick: () => void; busy?: boolean; disabled?: boolean; hint?: string; tone?: 'teal' | 'coral' | 'leaf' }) {
  const bg = { teal: 'bg-teal', coral: 'bg-coral', leaf: 'bg-leaf' }[tone]
  return (
    <div>
      <motion.button whileTap={{ scale: 0.96 }} onClick={onClick} disabled={busy || disabled} className={`flex items-center gap-2 rounded-full ${bg} px-5 py-2.5 text-sm font-medium text-ink disabled:opacity-45`}>
        {busy && <Loader2 size={14} className="animate-spin" />} {label}
      </motion.button>
      {hint && <p className="mt-1.5 text-xs text-mute">{hint}</p>}
    </div>
  )
}

