import { motion, useMotionTemplate, useMotionValue, useSpring, useTransform } from 'motion/react'
import type { ReactNode } from 'react'

/** 3D tilt that follows the pointer, with a spotlight in the card's own colour. */
export function TiltCard({ children, hue = '#FFB020', className = '', cursor }: { children: ReactNode; hue?: string; className?: string; cursor?: string }) {
  const px = useMotionValue(0.5)
  const py = useMotionValue(0.5)
  const rx = useSpring(useTransform(py, [0, 1], [9, -9]), { stiffness: 160, damping: 16 })
  const ry = useSpring(useTransform(px, [0, 1], [-11, 11]), { stiffness: 160, damping: 16 })
  const sx = useTransform(px, (v) => `${v * 100}%`)
  const sy = useTransform(py, (v) => `${v * 100}%`)
  const glow = useMotionTemplate`radial-gradient(420px circle at ${sx} ${sy}, ${hue}2e, transparent 60%)`
  return (
    <motion.div
      data-cursor={cursor}
      className={`group relative [transform-style:preserve-3d] ${className}`}
      style={{ rotateX: rx, rotateY: ry, transformPerspective: 900 }}
      onPointerMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect()
        px.set((e.clientX - r.left) / r.width)
        py.set((e.clientY - r.top) / r.height)
      }}
      onPointerLeave={() => {
        px.set(0.5)
        py.set(0.5)
      }}
    >
      <motion.div aria-hidden className="pointer-events-none absolute inset-0 rounded-[inherit] opacity-0 transition-opacity duration-500 group-hover:opacity-100" style={{ background: glow }} />
      {children}
    </motion.div>
  )
}
