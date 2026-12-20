import { useEffect, useRef } from 'react'
import { MODULES } from '../../lib/mock'

type Packet = { from: number; to: number; t: number; speed: number; hue: string }

/**
 * The signature hero visual: one student record at the centre, eight offices
 * orbiting it, and data packets travelling along the threads between them.
 * Pure canvas so it stays smooth; it reacts to the pointer with parallax.
 */
export function Constellation({ className = '' }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current!
    const ctx = canvas.getContext('2d')!
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    let w = 0
    let h = 0
    let dpr = 1
    let raf = 0
    let mx = 0
    let my = 0
    let pmx = 0
    let pmy = 0

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2)
      w = canvas.clientWidth
      h = canvas.clientHeight
      canvas.width = w * dpr
      canvas.height = h * dpr
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(canvas)

    const dust = Array.from({ length: 140 }, () => ({
      x: Math.random(),
      y: Math.random(),
      z: Math.random() * 0.8 + 0.2,
      tw: Math.random() * Math.PI * 2,
    }))
    const packets: Packet[] = []
    const spawn = () => {
      const a = Math.floor(Math.random() * MODULES.length)
      // -1 means the centre record
      const toCentre = Math.random() < 0.6
      packets.push({
        from: toCentre ? a : -1,
        to: toCentre ? -1 : a,
        t: 0,
        speed: 0.006 + Math.random() * 0.008,
        hue: MODULES[a].hue,
      })
    }
    for (let i = 0; i < 10; i++) spawn()

    const onMove = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect()
      mx = (e.clientX - r.left) / r.width - 0.5
      my = (e.clientY - r.top) / r.height - 0.5
    }
    window.addEventListener('pointermove', onMove)

    const start = performance.now()
    const draw = (now: number) => {
      const time = reduce ? 0 : (now - start) / 1000
      pmx += (mx - pmx) * 0.05
      pmy += (my - pmy) * 0.05
      ctx.clearRect(0, 0, w, h)

      // star dust
      for (const d of dust) {
        const x = ((d.x + time * 0.004 * d.z) % 1) * w + pmx * 40 * d.z
        const y = d.y * h + pmy * 40 * d.z
        const a = 0.15 + 0.35 * Math.abs(Math.sin(time * 0.8 + d.tw))
        ctx.fillStyle = `rgba(242,235,221,${a * d.z})`
        ctx.fillRect(x, y, 1.2 * d.z + 0.3, 1.2 * d.z + 0.3)
      }

      // Desktop: sit to the right of the headline. Phone: sit above it.
      const narrow = w < 768
      const cx = (narrow ? w / 2 : w * 0.64) - pmx * 30
      const cy = (narrow ? h * 0.27 : h * 0.48) - pmy * 30
      const R = narrow ? w * 0.3 : Math.min(w * 0.22, h * 0.42)
      const tilt = 0.42 + pmy * 0.15

      const nodes = MODULES.map((m, i) => {
        const ang = (i / MODULES.length) * Math.PI * 2 + time * 0.08 + pmx * 0.6
        const depth = (Math.sin(ang) + 1) / 2 // 0 back, 1 front
        return {
          x: cx + Math.cos(ang) * R * 1.35,
          y: cy + Math.sin(ang) * R * tilt,
          depth,
          m,
        }
      })

      // orbit ring
      ctx.strokeStyle = 'rgba(242,235,221,0.08)'
      ctx.setLineDash([2, 6])
      ctx.beginPath()
      ctx.ellipse(cx, cy, R * 1.35, R * tilt, 0, 0, Math.PI * 2)
      ctx.stroke()
      ctx.setLineDash([])

      // threads (back nodes first so front overlaps)
      const order = [...nodes.keys()].sort((a, b) => nodes[a].depth - nodes[b].depth)
      for (const i of order) {
        const n = nodes[i]
        const g = ctx.createLinearGradient(cx, cy, n.x, n.y)
        g.addColorStop(0, 'rgba(255,176,32,0.55)')
        g.addColorStop(1, n.m.hue + '22')
        ctx.strokeStyle = g
        ctx.lineWidth = 0.6 + n.depth
        ctx.beginPath()
        const mxp = (cx + n.x) / 2
        const myp = (cy + n.y) / 2 - 30 * (1 - n.depth)
        ctx.moveTo(cx, cy)
        ctx.quadraticCurveTo(mxp, myp, n.x, n.y)
        ctx.stroke()
      }

      // packets
      for (let p = packets.length - 1; p >= 0; p--) {
        const pk = packets[p]
        pk.t += reduce ? 0 : pk.speed
        if (pk.t >= 1) {
          packets.splice(p, 1)
          spawn()
          continue
        }
        const a = pk.from === -1 ? { x: cx, y: cy, depth: 1 } : nodes[pk.from]
        const b = pk.to === -1 ? { x: cx, y: cy, depth: 1 } : nodes[pk.to]
        const outer = pk.from === -1 ? b : a
        const mxp = (cx + outer.x) / 2
        const myp = (cy + outer.y) / 2 - 30 * (1 - outer.depth)
        const t = pk.t
        const x = (1 - t) * (1 - t) * a.x + 2 * (1 - t) * t * mxp + t * t * b.x
        const y = (1 - t) * (1 - t) * a.y + 2 * (1 - t) * t * myp + t * t * b.y
        ctx.shadowBlur = 14
        ctx.shadowColor = pk.hue
        ctx.fillStyle = pk.hue
        ctx.beginPath()
        ctx.arc(x, y, 2.4, 0, Math.PI * 2)
        ctx.fill()
        ctx.shadowBlur = 0
      }

      // centre record
      const pulse = (time % 2.4) / 2.4
      ctx.strokeStyle = `rgba(255,176,32,${0.5 * (1 - pulse)})`
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.arc(cx, cy, 26 + pulse * 60, 0, Math.PI * 2)
      ctx.stroke()
      const cg = ctx.createRadialGradient(cx, cy, 0, cx, cy, 46)
      cg.addColorStop(0, 'rgba(255,176,32,0.95)')
      cg.addColorStop(0.45, 'rgba(255,176,32,0.35)')
      cg.addColorStop(1, 'rgba(255,176,32,0)')
      ctx.fillStyle = cg
      ctx.beginPath()
      ctx.arc(cx, cy, 46, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#0A0B10'
      ctx.beginPath()
      ctx.arc(cx, cy, 9, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#FFB020'
      ctx.beginPath()
      ctx.arc(cx, cy, 5, 0, Math.PI * 2)
      ctx.fill()
      ctx.font = '500 10px "JetBrains Mono Variable", monospace'
      ctx.textAlign = 'center'
      ctx.fillStyle = 'rgba(242,235,221,0.8)'
      ctx.fillText('STU-27-0034', cx, cy + 66)

      // module nodes
      for (const i of order) {
        const n = nodes[i]
        const s = 4 + n.depth * 6
        const near = Math.hypot((mx + 0.5) * w - n.x, (my + 0.5) * h - n.y) < 60
        ctx.globalAlpha = 0.35 + n.depth * 0.65
        ctx.fillStyle = n.m.hue
        ctx.shadowBlur = near ? 30 : 12
        ctx.shadowColor = n.m.hue
        ctx.beginPath()
        ctx.arc(n.x, n.y, near ? s * 1.6 : s, 0, Math.PI * 2)
        ctx.fill()
        ctx.shadowBlur = 0
        ctx.font = `${near ? 600 : 500} ${10 + n.depth * 3}px "Space Grotesk Variable", sans-serif`
        ctx.fillStyle = `rgba(242,235,221,${0.3 + n.depth * 0.7})`
        if (!narrow || n.depth > 0.75) ctx.fillText(n.m.name, n.x, n.y - s - 10)
        ctx.globalAlpha = 1
      }

      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      window.removeEventListener('pointermove', onMove)
    }
  }, [])

  return <canvas ref={ref} className={`h-full w-full ${className}`} aria-label="Animated map: one student record connected to eight offices" role="img" />
}
