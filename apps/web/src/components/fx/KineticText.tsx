import { motion, useReducedMotion } from 'motion/react'
import { useEffect, useRef } from 'react'

/**
 * Display headline whose letters swell and soften as the pointer comes near
 * (Fraunces variable axes: weight, SOFT, WONK). Lines rise in on mount.
 */
export function KineticText({ lines, className = '', delay = 0, accent = [] as number[], as: Tag = 'div' }: { lines: string[]; className?: string; delay?: number; accent?: number[]; as?: 'div' | 'h1' | 'h2' }) {
  const root = useRef<HTMLDivElement>(null)
  const reduce = useReducedMotion()

  useEffect(() => {
    if (reduce || !root.current || !window.matchMedia('(pointer: fine)').matches) return
    const letters = Array.from(root.current.querySelectorAll<HTMLSpanElement>('[data-l]'))
    let mx = -9999
    let my = -9999
    let raf = 0
    const cur = letters.map(() => 0)
    const onMove = (e: PointerEvent) => {
      mx = e.clientX
      my = e.clientY
    }
    const tick = () => {
      letters.forEach((el, i) => {
        const r = el.getBoundingClientRect()
        const d = Math.hypot(mx - (r.left + r.width / 2), my - (r.top + r.height / 2))
        const target = Math.max(0, 1 - d / 260)
        cur[i] += (target - cur[i]) * 0.14
        const t = cur[i]
        el.style.fontVariationSettings = `'opsz' 144, 'wght' ${300 + t * 600}, 'SOFT' ${t * 100}, 'WONK' ${t > 0.4 ? 1 : 0}`
        el.style.transform = `translateY(${-t * 6}px)`
      })
      raf = requestAnimationFrame(tick)
    }
    window.addEventListener('pointermove', onMove)
    raf = requestAnimationFrame(tick)
    return () => {
      window.removeEventListener('pointermove', onMove)
      cancelAnimationFrame(raf)
    }
  }, [reduce])

  let n = 0
  return (
    <Tag ref={root as React.RefObject<HTMLHeadingElement & HTMLDivElement>} className={`font-display ${className}`} aria-label={lines.join(' ')}>
      {lines.map((line, li) => (
        <span key={li} className="block overflow-hidden pb-[0.08em]" aria-hidden>
          <motion.span
            initial={{ y: '110%', rotate: 4 }}
            animate={{ y: '0%', rotate: 0 }}
            transition={{ delay: delay + li * 0.12, duration: 1.1, ease: [0.16, 1, 0.3, 1] }}
            className={`block origin-left whitespace-nowrap ${accent.includes(li) ? 'italic text-marigold' : ''}`}
          >
            {line.split('').map((ch) => {
              n++
              return (
                <span key={n} data-l className="inline-block will-change-transform" style={{ fontVariationSettings: "'opsz' 144, 'wght' 300, 'SOFT' 0" }}>
                  {ch === ' ' ? '\u00A0' : ch}
                </span>
              )
            })}
          </motion.span>
        </span>
      ))}
    </Tag>
  )
}
