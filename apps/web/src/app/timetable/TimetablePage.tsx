import { AnimatePresence, motion } from 'motion/react'
import { useSearchParams } from 'react-router-dom'
import { useSession } from '../../lib/session'
import { Studio } from './Studio'
import { Approvals, MyWeek } from './Review'

const TABS = [
  { id: 'studio', label: 'Studio', ok: (can: (p: string) => boolean) => can('timetable.draft'), el: Studio },
  { id: 'approvals', label: 'Approvals', ok: (can: (p: string) => boolean) => can('timetable.approve'), el: Approvals },
  { id: 'me', label: 'My week', ok: (can: (p: string) => boolean) => can('timetable.read') && !can('timetable.draft') && !can('timetable.approve'), el: MyWeek },
] as const

/** TimeTable, CI-M2: the studio (CI-S4), approvals, and everyone's own week. */
export default function TimetablePage() {
  const { can } = useSession()
  const [params, setParams] = useSearchParams()
  const tabs = TABS.filter((t) => t.ok(can))
  const tab = tabs.find((t) => t.id === params.get('tab')) ?? tabs[0]
  if (!tab) return <p className="text-mute">The timetable is not part of your role.</p>
  return (
    <div className="mx-auto max-w-[1500px] px-5 py-8 md:px-8 md:py-10">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.3em] text-lilac">Timetable</p>
          <h1 className="font-display text-4xl md:text-5xl">
            Nothing overlaps, <em className="text-lilac">and it proves it.</em>
          </h1>
        </div>
        {tabs.length > 1 && (
          <nav className="flex max-w-full gap-1 overflow-x-auto whitespace-nowrap rounded-full border hairline p-1 text-sm">
            {tabs.map((t) => (
              <button key={t.id} onClick={() => setParams({ tab: t.id })} className={`relative rounded-full px-4 py-1.5 ${t.id === tab.id ? 'text-ink' : 'text-mute hover:text-paper'}`}>
                {t.id === tab.id && <motion.span layoutId="tt-tab" className="absolute inset-0 rounded-full bg-lilac" transition={{ type: 'spring', stiffness: 400, damping: 32 }} />}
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
