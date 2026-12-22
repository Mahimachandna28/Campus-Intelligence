import { motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { FileDown, GraduationCap, X } from 'lucide-react'
import { api } from '../../lib/api'
import { rupees, type Allocated } from './types'

type Ledger = { application: { status: string; student_no: string | null; section: string | null } }

/**
 * The receipt prints itself in, line by line, like paper from a till (PRD
 * §3.3). Then it waits for Admissions: paying the first instalment enrols
 * the student, through the worker, a moment later.
 */
export function Receipt({ result, name, app, onClose }: { result: Allocated; name: string; app: string; onClose: () => void }) {
  const r = result.receipts[0]
  const firstPaid = result.events.includes('first_instalment_paid')
  const [student, setStudent] = useState<Ledger['application'] | null>(null)

  useEffect(() => {
    if (!firstPaid) return
    let stop = false
    let tries = 0
    const tick = async () => {
      if (stop || tries++ > 20) return
      const l = await api<Ledger>(`/ledgers/${app}`).catch(() => null)
      if (l?.application.status === 'enrolled') setStudent(l.application)
      else setTimeout(tick, 1500)
    }
    tick()
    return () => {
      stop = true
    }
  }, [app, firstPaid])

  const rows = [
    ['Received from', name],
    ['For', app],
    ...result.receipts.map((x) => [result.receipts.length > 1 ? x.receipt_no : 'Amount', rupees(x.amount_paise)]),
    ...(result.credit_paise ? [['Kept as credit', rupees(result.credit_paise)]] : []),
  ]
  return (
    <motion.div initial={{ opacity: 0, y: -20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -20, transition: { duration: 0.25 } }} className="mb-5 grid gap-4 md:grid-cols-[minmax(0,340px)_1fr]">
      <div className="relative overflow-hidden rounded-3xl">
        <motion.div initial={{ clipPath: 'inset(0 0 100% 0)' }} animate={{ clipPath: 'inset(0 0 0% 0)' }} transition={{ duration: 1.1, ease: [0.65, 0, 0.35, 1] }} className="bg-paper p-5 font-mono text-ink">
          <p className="text-[10px] uppercase tracking-[0.3em] opacity-60">Fee receipt</p>
          <p className="mt-1 font-display text-2xl">{r.receipt_no}</p>
          <div className="my-3 border-t border-dashed border-ink/30" />
          {rows.map(([k, v], i) => (
            <motion.p key={k + i} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.35 + i * 0.12 }} className="flex justify-between gap-3 text-xs">
              <span className="opacity-60">{k}</span>
              <span className="text-right">{v}</span>
            </motion.p>
          ))}
          <div className="my-3 border-t border-dashed border-ink/30" />
          <a href={`/api/v1/receipts/${r.receipt_no}/pdf`} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 text-xs underline">
            <FileDown size={13} /> PDF
          </a>
        </motion.div>
        {/* Torn edge */}
        <div className="h-3 bg-[radial-gradient(circle_at_6px_0,transparent_6px,#F2EBDD_6.5px)] bg-[length:12px_12px]" />
      </div>
      <div className="relative rounded-3xl border border-leaf/40 bg-leaf/10 p-5">
        <button onClick={onClose} className="absolute right-4 top-4 text-mute hover:text-paper" aria-label="Close">
          <X size={16} />
        </button>
        <p className="font-display text-2xl">
          Receipt {r.receipt_no} created.
        </p>
        {firstPaid ? (
          student ? (
            <motion.p initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="mt-2 flex items-center gap-2 text-lg text-leaf">
              <GraduationCap size={20} /> {name} is enrolled{student.student_no ? ` as ${student.student_no}` : ''}
              {student.section ? ` in ${student.section}` : ''}.
            </motion.p>
          ) : (
            <p className="mt-2 flex items-center gap-2 text-sm text-mute">
              <motion.span animate={{ opacity: [0.3, 1, 0.3] }} transition={{ duration: 1.2, repeat: Infinity }} className="h-2 w-2 rounded-full bg-leaf" />
              First instalment paid. Admissions is enrolling {name.split(' ')[0]}…
            </p>
          )
        ) : (
          <p className="mt-2 text-sm text-mute">The ledger is up to date. The student and guardian are told by message.</p>
        )}
      </div>
    </motion.div>
  )
}
