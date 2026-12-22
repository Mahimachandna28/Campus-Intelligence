import { AnimatePresence, motion } from 'motion/react'
import { useSearchParams } from 'react-router-dom'
import { useSession } from '../../lib/session'
import { MatchingDesk } from './MatchingDesk'
import { Approvals } from './Approvals'
import { LedgerView } from './Ledger'
import { Collection } from './Collection'

const TABS = [
  { id: 'matching', label: 'Matching', perm: 'payment.read', el: MatchingDesk },
  { id: 'approvals', label: 'Approvals', perm: 'payment.read', el: Approvals },
  { id: 'ledgers', label: 'Ledgers', perm: 'fee_plan.read', el: LedgerView },
  { id: 'collection', label: 'Collection', perm: 'report.collection', el: Collection },
] as const

/** Campus Finance, CI-M4: matching (CI-S3), approvals (CI-S13), ledgers and collection. */
export default function FinancePage() {
  const { can } = useSession()
  const [params, setParams] = useSearchParams()
  const tabs = TABS.filter((t) => can(t.perm))
  const tab = tabs.find((t) => t.id === params.get('tab')) ?? tabs[0]
  if (!tab) return <p className="text-mute">Finance is not part of your role.</p>
  return (
    <div>
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.3em] text-leaf">Campus finance</p>
          <h1 className="font-display text-4xl md:text-5xl">
            Every rupee, <em className="text-leaf">accounted for.</em>
          </h1>
        </div>
        <nav className="flex max-w-full gap-1 overflow-x-auto whitespace-nowrap rounded-full border hairline p-1 text-sm">
          {tabs.map((t) => (
            <button key={t.id} onClick={() => setParams({ tab: t.id })} className={`relative rounded-full px-4 py-1.5 ${t.id === tab.id ? 'text-ink' : 'text-mute hover:text-paper'}`}>
              {t.id === tab.id && <motion.span layoutId="fin-tab" className="absolute inset-0 rounded-full bg-leaf" transition={{ type: 'spring', stiffness: 400, damping: 32 }} />}
              <span className="relative">{t.label}</span>
            </button>
          ))}
        </nav>
      </header>
      <AnimatePresence mode="wait">
        <motion.div key={tab.id} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.25 }}>
          <tab.el />
        </motion.div>
      </AnimatePresence>
    </div>
  )
}
