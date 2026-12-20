/** Film grain + slow aurora blobs that sit behind every page. */
export function Grain() {
  return (
    <>
      <div aria-hidden className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
        <div className="absolute -left-40 -top-40 h-[42rem] w-[42rem] rounded-full bg-marigold/10 blur-[140px] animate-[drift_26s_ease-in-out_infinite]" />
        <div className="absolute -right-40 top-1/3 h-[38rem] w-[38rem] rounded-full bg-teal/10 blur-[140px] animate-[drift_32s_ease-in-out_infinite_reverse]" />
        <div className="absolute bottom-[-20rem] left-1/3 h-[36rem] w-[36rem] rounded-full bg-lilac/10 blur-[150px] animate-[drift_40s_ease-in-out_infinite]" />
      </div>
      <svg aria-hidden className="pointer-events-none fixed inset-0 z-[60] h-full w-full opacity-[0.07] mix-blend-overlay">
        <filter id="grain">
          <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="3" stitchTiles="stitch" />
        </filter>
        <rect width="100%" height="100%" filter="url(#grain)" />
      </svg>
      <style>{`@keyframes drift{0%,100%{transform:translate(0,0) scale(1)}33%{transform:translate(8vw,6vh) scale(1.15)}66%{transform:translate(-6vw,10vh) scale(.9)}}`}</style>
    </>
  )
}
