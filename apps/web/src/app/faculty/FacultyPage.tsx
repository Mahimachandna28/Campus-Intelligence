import { AnimatePresence, motion } from 'motion/react'
import { useSearchParams } from 'react-router-dom'
import { useSession } from '../../lib/session'
import { WorkloadBoard } from './WorkloadBoard'
import { ExceptionList, Reports } from './Exceptions'
import { MyWorkload } from './MyWorkload'

const TABS = [
  { id: 'board', label: 'Workload', perm: 'workload.read', el: WorkloadBoard },
  { id: 'exceptions', label: 'Exceptions', perm: 'workload.read', el: ExceptionList },
  { id: 'reports', label: 'Reported errors', perm: 'workload.read', el: Reports },
  { id: 'me', label: 'My week', perm: 'workload.self', el: MyWorkload },
] as const

/** Faculty, CI-M7: the workload board (CI-S5), exceptions, and each teacher's own page. */
export default function FacultyPage() {
  const { can } = useSession()
  const [params, setParams] = useSearchParams()
  const tabs = TABS.filter((t) => can(t.perm))
  const tab = tabs.find((t) => t.id === params.get('tab')) ?? tabs[0]
  if (!tab) return <p className="text-mute">Faculty workload is not part of your role.</p>
  return (
    <div>
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.3em] text-[#8EC5FF]">Faculty</p>
          <h1 className="font-display text-4xl md:text-5xl">
            Fair hours, <em className="text-[#8EC5FF]">in plain sight.</em>
          </h1>
        </div>
        {tabs.length > 1 && (
          <nav className="flex max-w-full gap-1 overflow-x-auto whitespace-nowrap rounded-full border hairline p-1 text-sm">
            {tabs.map((t) => (
              <button key={t.id} onClick={() => setParams({ tab: t.id })} className={`relative rounded-full px-4 py-1.5 ${t.id === tab.id ? 'text-ink' : 'text-mute hover:text-paper'}`}>
                {t.id === tab.id && <motion.span layoutId="fac-tab" className="absolute inset-0 rounded-full bg-[#8EC5FF]" transition={{ type: 'spring', stiffness: 400, damping: 32 }} />}
                <span className="relative">{t.label}</span>
              </button>
            ))}
          </nav>
        )}
      </header>
      <AnimatePresence mode="wait">
        <motion.div key={tab.id} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.25 }}>
          <tab.el />
        </motion.div>
      </AnimatePresence>
    </div>
  )
}
