import { AnimatePresence, motion } from 'motion/react'
import { useState } from 'react'
import { useSession } from '../../lib/session'
import { AiTab } from './AiTab'
import { HistoryTab } from './HistoryTab'
import { UsersTab } from './UsersTab'

/** CI-S8 — Administration and audit history. Tabs appear only for permitted roles. */
export default function AdminPage() {
  const { can } = useSession()
  const tabs = [
    can('user.manage') && { id: 'users', label: 'People', body: <UsersTab /> },
    can('audit.read') && { id: 'history', label: 'History', body: <HistoryTab /> },
    can('audit.read') && { id: 'ai', label: 'AI use', body: <AiTab /> },
  ].filter(Boolean) as { id: string; label: string; body: React.ReactNode }[]
  const [tab, setTab] = useState(tabs[0]?.id)
  const current = tabs.find((t) => t.id === tab) ?? tabs[0]

  return (
    <div className="mx-auto max-w-[1200px] px-5 py-8 md:px-8 md:py-10">
      <p className="font-mono text-[11px] uppercase tracking-[0.3em] text-mute">CI-S8 · Administration</p>
      <h1 className="font-display mt-3 text-4xl leading-none md:text-6xl">
        Access &amp; <span className="italic text-marigold">history</span>
      </h1>
      <p className="mt-3 max-w-xl text-paper/60">Who can sign in, with which role and until when — and a record of who did what that nobody can edit.</p>

      <div className="mt-8 flex gap-6 border-b hairline">
        {tabs.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} className={`relative pb-3 text-sm transition-colors ${current?.id === t.id ? 'text-paper' : 'text-mute hover:text-paper/80'}`}>
            {t.label}
            {current?.id === t.id && <motion.span layoutId="admin-tab" className="absolute inset-x-0 -bottom-px h-[2px] bg-marigold" transition={{ type: 'spring', stiffness: 400, damping: 32 }} />}
          </button>
        ))}
      </div>

      <AnimatePresence mode="wait">
        <motion.div key={current?.id} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.25 }} className="mt-6">
          {current?.body}
        </motion.div>
      </AnimatePresence>
    </div>
  )
}
