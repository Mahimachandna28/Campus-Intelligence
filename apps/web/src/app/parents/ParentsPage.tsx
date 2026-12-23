import { AnimatePresence, motion } from 'motion/react'
import { useState } from 'react'
import { useSession } from '../../lib/session'
import { Compose } from './Compose'
import { Conversations, Guardians, Notices } from './Office'
import { Portal } from './Portal'

/** ParentConnect (CI-M3): the office side, or the guardian's own portal. */
export default function ParentsPage() {
  const { can } = useSession()
  const [toast, setToast] = useState<string | null>(null)
  const say = (m: string) => {
    setToast(m)
    setTimeout(() => setToast(null), 4000)
  }
  const tabs = [
    can('notice.send') && { id: 'compose', label: 'New notice' },
    can('notice.send') && { id: 'notices', label: 'Notices' },
    can('guardian_contact.read') && { id: 'conversations', label: 'Conversations' },
    can('guardian_contact.read') && { id: 'guardians', label: 'Guardians' },
  ].filter(Boolean) as { id: string; label: string }[]
  const [tab, setTab] = useState(tabs[0]?.id ?? 'portal')
  if (can('guardian.portal') && !tabs.length)
    return (
      <div className="px-5 py-8 md:px-8 md:py-10">
        <Portal />
      </div>
    )
  return (
    <div className="mx-auto max-w-[1400px] px-5 py-8 md:px-8 md:py-10">
      <header className="mb-6">
        <p className="font-mono text-[11px] uppercase tracking-[0.3em] text-coral">ParentConnect</p>
        <h1 className="font-display text-4xl">Guardians</h1>
        <p className="mt-1 max-w-xl text-sm text-mute">Only guardians who agreed hear about each topic, in their language, outside quiet hours. Every message also waits in their portal.</p>
      </header>
      <nav className="mb-6 flex gap-1 overflow-x-auto rounded-full border hairline bg-ink-2 p-1">
        {tabs.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} className="relative shrink-0 rounded-full px-4 py-2 text-sm">
            {tab === t.id && <motion.span layoutId="parents-tab" className="absolute inset-0 rounded-full bg-paper" transition={{ type: 'spring', stiffness: 400, damping: 32 }} />}
            <span className={`relative ${tab === t.id ? 'text-ink' : 'text-mute'}`}>{t.label}</span>
          </button>
        ))}
      </nav>
      {tab === 'compose' && (
        <Compose
          onSent={(m) => {
            say(m)
            setTab('notices')
          }}
        />
      )}
      {tab === 'notices' && <Notices toast={say} />}
      {tab === 'conversations' && <Conversations toast={say} />}
      {tab === 'guardians' && <Guardians toast={say} />}
      <AnimatePresence>
        {toast && (
          <motion.p initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 40, opacity: 0 }} className="fixed bottom-6 right-6 z-50 max-w-sm rounded-2xl bg-paper px-4 py-3 text-sm text-ink shadow-xl">
            {toast}
          </motion.p>
        )}
      </AnimatePresence>
    </div>
  )
}
