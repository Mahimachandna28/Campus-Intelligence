import type { ReactNode } from 'react'

export function Marquee({ items, className = '', render }: { items: string[]; className?: string; render?: (s: string, i: number) => ReactNode }) {
  const row = [...items, ...items]
  return (
    <div className={`relative overflow-hidden [mask-image:linear-gradient(90deg,transparent,#000_8%,#000_92%,transparent)] ${className}`}>
      <div className="flex w-max animate-marquee gap-10 hover:[animation-play-state:paused]">
        {row.map((s, i) => (
          <span key={i} className="flex items-center gap-10 whitespace-nowrap">
            {render ? render(s, i) : s}
            <span className="text-marigold">✦</span>
          </span>
        ))}
      </div>
    </div>
  )
}
