import { animate, motion } from 'motion/react'
import { useEffect, useState } from 'react'

/** Counter 000 → 100 while "stitching" the record, then a curtain lifts. */
export function Preloader({ onDone }: { onDone: () => void }) {
  const [n, setN] = useState(0)
  const [lift, setLift] = useState(false)
  useEffect(() => {
    const c = animate(0, 100, {
      duration: 1.7,
      ease: [0.65, 0, 0.35, 1],
      onUpdate: (v) => setN(Math.round(v)),
      onComplete: () => {
        setLift(true)
        setTimeout(onDone, 900)
      },
    })
    return () => c.stop()
  }, [onDone])
  const words = ['admissions', 'fees', 'timetable', 'faculty', 'guardians', 'placement']
  return (
    <motion.div
      className="fixed inset-0 z-[90] flex flex-col justify-between bg-paper p-8 text-ink md:p-12"
      initial={{ clipPath: 'inset(0 0 0% 0)' }}
      animate={{ clipPath: lift ? 'inset(0 0 100% 0)' : 'inset(0 0 0% 0)' }}
      transition={{ duration: 0.9, ease: [0.76, 0, 0.24, 1] }}
    >
      <div className="flex justify-between font-mono text-xs uppercase tracking-[0.3em]">
        <span>Campus Intelligence</span>
        <span>Stitching one record</span>
      </div>
      <div className="font-mono text-sm uppercase tracking-widest text-ink/60">
        {words.slice(0, Math.min(words.length, Math.floor(n / 16) + 1)).map((w, i) => (
          <motion.span key={w} initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} className="mr-4 inline-block">
            {i > 0 && '→ '}
            {w}
          </motion.span>
        ))}
      </div>
      <div className="flex items-end justify-between">
        <div className="h-[2px] w-1/2 overflow-hidden bg-ink/10">
          <div className="h-full bg-ink" style={{ width: `${n}%` }} />
        </div>
        <span className="font-display text-[22vw] leading-[0.8] tabular-nums md:text-[16vw]" style={{ fontVariationSettings: `'opsz' 144, 'wght' ${200 + n * 6}, 'SOFT' ${n}` }}>
          {String(n).padStart(3, '0')}
        </span>
      </div>
    </motion.div>
  )
}
