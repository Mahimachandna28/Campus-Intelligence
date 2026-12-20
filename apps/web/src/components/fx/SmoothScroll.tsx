import Lenis from 'lenis'
import { useEffect } from 'react'
import { useReducedMotion } from 'motion/react'

/** Inertia scrolling for the public pages. Turned off for reduced motion. */
export function useSmoothScroll() {
  const reduce = useReducedMotion()
  useEffect(() => {
    if (reduce) return
    const lenis = new Lenis({ lerp: 0.09, wheelMultiplier: 1 })
    let id = 0
    const raf = (t: number) => {
      lenis.raf(t)
      id = requestAnimationFrame(raf)
    }
    id = requestAnimationFrame(raf)
    return () => {
      cancelAnimationFrame(id)
      lenis.destroy()
    }
  }, [reduce])
}
