import { animate, useInView } from 'motion/react'
import { useEffect, useRef } from 'react'

const intl = (n: number) => Math.round(n).toLocaleString('en-IN')

/** Counts from 0 to `to` the first time it scrolls into view. */
export function CountUp({ to, duration = 1.6, format = intl, className = '' }: { to: number; duration?: number; format?: (n: number) => string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const inView = useInView(ref, { once: true, margin: '-10% 0px' })
  const fmt = useRef(format)
  fmt.current = format
  useEffect(() => {
    if (!inView || !ref.current) return
    const c = animate(0, to, {
      duration,
      ease: [0.16, 1, 0.3, 1],
      onUpdate: (v) => {
        if (ref.current) ref.current.textContent = fmt.current(v)
      },
    })
    return () => c.stop()
  }, [inView, to, duration])
  return (
    <span ref={ref} className={`tabular-nums ${className}`}>
      {format(0)}
    </span>
  )
}
