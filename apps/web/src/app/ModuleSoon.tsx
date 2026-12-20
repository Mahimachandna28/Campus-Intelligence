import { motion } from 'motion/react'
import { useLocation } from 'react-router-dom'
import { NAV } from './Shell'
import { TiltCard } from '../components/fx/TiltCard'

// What each module screen will do, and the phase it is built in (see the plan).
const PLAN: Record<string, { phase: string; screen: string; features: string[] }> = {
  admissions: { phase: 'Phase 3', screen: 'CI-S9 board · CI-S2 document check · CI-S10 public form', features: ['Kanban board that cards fly across as status changes', 'Document viewer beside AI suggestions, verify with a stamp animation', 'Live seat counter that locks while an offer is saved', 'Checklist that fills as files arrive'] },
  finance: { phase: 'Phase 4', screen: 'CI-S3 payment matching · CI-S13 approvals', features: ['Three-column matcher with score bars that build up per signal', 'Statement import with a live line-by-line progress stream', 'Keyboard-driven queue: J/K to move, M to match', 'Receipt that prints itself in'] },
  timetable: { phase: 'Phase 6', screen: 'CI-S4 timetable studio', features: ['Drag-and-drop grid with spring physics', 'Clashes pulse red, repairs animate meetings into new cells', 'Before/after compare slider between versions', 'Live generation progress: “Placing meetings 41 of 64”'] },
  faculty: { phase: 'Phase 5', screen: 'CI-S5 workload board', features: ['Load bars that grow as you hover an assignment', 'Limit line that shakes when an assignment would cross it', 'Side-by-side proposals'] },
  parents: { phase: 'Phase 7', screen: 'CI-S6 guardian portal', features: ['Phone-first cards in order of importance', 'Consent switches with clear, animated confirmation', 'Hindi and English side by side'] },
  campus: { phase: 'Phase 11 (P1)', screen: 'CI-S11 room calendar and requests', features: ['Rooms × time day view with drag to book', 'Overlap refused with suggested alternatives', 'Request status as a moving line from Received to Solved'] },
  policies: { phase: 'Phase 11 (P1)', screen: 'CI-S7 policy answer', features: ['Answer that types in with numbered sources', 'Source passage highlights as you hover a citation'] },
  placement: { phase: 'Phase 11 (P1)', screen: 'CI-S12 opening and shortlist', features: ['Skill match rings per student', 'Reasons required for every shortlist change'] },
  admin: { phase: 'Phase 8', screen: 'CI-S8 administration and audit', features: ['Audit timeline that scrubs through history', 'Time-limited access with a countdown'] },
}

export default function ModuleSoon() {
  const loc = useLocation()
  const key = loc.pathname.split('/')[2] ?? ''
  const nav = NAV.find((n) => n.to === `/app/${key}`)!
  const plan = PLAN[key]
  return (
    <div className="relative mx-auto flex min-h-[80vh] max-w-[1400px] flex-col justify-center overflow-hidden px-5 py-12 md:px-8">
      <motion.div aria-hidden className="absolute -right-40 top-10 h-[34rem] w-[34rem] rounded-full blur-[120px]" style={{ background: nav.hue }} initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 0.18, scale: 1 }} transition={{ duration: 1.4 }} />
      <motion.div initial={{ rotate: -90, scale: 0 }} animate={{ rotate: 0, scale: 1 }} transition={{ type: 'spring', stiffness: 120, damping: 12 }} className="mb-8 flex h-20 w-20 items-center justify-center rounded-3xl" style={{ background: nav.hue }}>
        <nav.icon size={34} className="text-ink" />
      </motion.div>
      <p className="font-mono text-xs uppercase tracking-[0.3em]" style={{ color: nav.hue }}>
        Built in {plan.phase}
      </p>
      <h1 className="font-display mt-3 text-6xl leading-[0.9] md:text-[8rem]">
        {nav.label.split('').map((c, i) => (
          <motion.span key={i} className="inline-block" initial={{ y: 80, opacity: 0, rotate: 12 }} animate={{ y: 0, opacity: 1, rotate: 0 }} transition={{ delay: 0.1 + i * 0.03, type: 'spring', stiffness: 200, damping: 16 }}>
            {c === ' ' ? '\u00A0' : c}
          </motion.span>
        ))}
      </h1>
      <p className="mt-4 font-mono text-sm text-mute">{plan.screen}</p>
      <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {plan.features.map((f, i) => (
          <motion.div key={f} initial={{ opacity: 0, y: 30 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.5 + i * 0.1 }}>
            <TiltCard hue={nav.hue} className="h-full rounded-3xl">
              <div className="h-full rounded-3xl border hairline bg-ink-2/80 p-6">
                <span className="font-mono text-xs" style={{ color: nav.hue }}>
                  0{i + 1}
                </span>
                <p className="mt-3 text-paper/80">{f}</p>
              </div>
            </TiltCard>
          </motion.div>
        ))}
      </div>
    </div>
  )
}
