import { motion, useScroll, useTransform } from 'motion/react'
import { useCallback, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ArrowUpRight, ArrowDown } from 'lucide-react'
import { Constellation } from '../components/fx/Constellation'
import { KineticText } from '../components/fx/KineticText'
import { Magnetic } from '../components/fx/Magnetic'
import { Marquee } from '../components/fx/Marquee'
import { CountUp } from '../components/fx/CountUp'
import { TiltCard } from '../components/fx/TiltCard'
import { FadeUp, RevealWords } from '../components/fx/Reveal'
import { Preloader } from '../components/fx/Preloader'
import { useSmoothScroll } from '../components/fx/SmoothScroll'
import { Story } from '../landing/Story'
import { EVENT_STREAM, MODULES } from '../lib/mock'

let seenIntro = false

export default function Landing() {
  useSmoothScroll()
  const [loading, setLoading] = useState(!seenIntro)
  const done = useCallback(() => {
    seenIntro = true
    setLoading(false)
  }, [])
  const hero = useRef<HTMLElement>(null)
  const { scrollYProgress } = useScroll({ target: hero, offset: ['start start', 'end start'] })
  const heroScale = useTransform(scrollYProgress, [0, 1], [1, 0.86])
  const heroOpacity = useTransform(scrollYProgress, [0, 0.9], [1, 0])
  const heroBlur = useTransform(scrollYProgress, [0, 1], ['blur(0px)', 'blur(10px)'])
  const navigate = useNavigate()

  return (
    <div className="relative">
      {loading && <Preloader onDone={done} />}
      <Nav />

      {/* HERO */}
      <motion.section ref={hero} style={{ scale: heroScale, opacity: heroOpacity, filter: heroBlur }} className="relative flex min-h-[100dvh] flex-col justify-end overflow-hidden px-6 pb-10 pt-28 md:px-14">
        <div className="absolute inset-0 -z-10 opacity-90">
          <Constellation />
        </div>
        <div className="pointer-events-none absolute inset-0 -z-10 bg-gradient-to-t from-ink via-ink/30 to-transparent" />
        {!loading && (
          <>
            <motion.p initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 }} className="mb-6 flex items-center gap-3 font-mono text-xs uppercase tracking-[0.3em] text-mute">
              <span className="relative flex h-2 w-2">
                <span className="absolute inset-0 rounded-full bg-marigold animate-pulse-ring" />
                <span className="relative h-2 w-2 rounded-full bg-marigold" />
              </span>
              Institutional Intelligence · v1.0
            </motion.p>
            <KineticText as="h1" lines={['One student.', 'One record.', 'Every office.']} accent={[1]} className="text-[15vw] leading-[0.9] tracking-tight md:text-[9.5vw]" delay={0.15} />
            <div className="mt-10 flex flex-col gap-8 md:flex-row md:items-end md:justify-between">
              <motion.p initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.8, duration: 0.8 }} className="max-w-md text-lg text-paper/70">
                Admissions, fees, timetable, faculty, guardians and placement — working on the same record, so nobody types Riya&rsquo;s name twice.
              </motion.p>
              <motion.div initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} transition={{ delay: 1, type: 'spring' }} className="flex items-center gap-4">
                <Magnetic>
                  <button data-cursor="Enter" onClick={() => navigate('/login')} className="group relative flex h-36 w-36 items-center justify-center overflow-hidden rounded-full bg-marigold text-ink md:h-44 md:w-44">
                    <span className="absolute inset-0 translate-y-full rounded-full bg-paper transition-transform duration-500 ease-[cubic-bezier(.16,1,.3,1)] group-hover:translate-y-0" />
                    <span className="relative flex flex-col items-center font-medium">
                      Enter the campus
                      <ArrowUpRight className="mt-1 transition-transform duration-500 group-hover:rotate-45" />
                    </span>
                  </button>
                </Magnetic>
                <a href="#story" className="hidden items-center gap-2 font-mono text-xs uppercase tracking-widest text-mute md:flex">
                  <ArrowDown size={14} className="animate-bounce" /> Scroll the story
                </a>
              </motion.div>
            </div>
          </>
        )}
      </motion.section>

      {/* LIVE EVENTS */}
      <div className="border-y hairline bg-ink-2/60 py-4 font-mono text-xs uppercase tracking-widest text-paper/60">
        <Marquee items={EVENT_STREAM} />
      </div>

      {/* MANIFESTO */}
      <section className="mx-auto max-w-6xl px-6 py-32 md:px-14 md:py-44">
        <p className="mb-8 font-mono text-xs uppercase tracking-[0.3em] text-mute">The problem</p>
        <RevealWords
          className="font-display text-3xl leading-[1.15] md:text-6xl"
          text="Admissions has a spreadsheet. Accounts has another. The timetable has a third. The same student appears three times, spelled three ways — and when one list changes, the others never hear about it."
        />
      </section>

      <div id="story">
        <Story />
      </div>

      {/* NUMBERS */}
      <section className="grid gap-px border-y hairline bg-line md:grid-cols-4">
        {[
          { v: 2, suf: ' h', l: 'to match the unnamed payment', was: 'was 9 days' },
          { v: 24, suf: ' days', l: 'before term the clash was found', was: 'was day one' },
          { v: 57200, pre: '₹', l: 'Riya’s fee plan, to the rupee', was: '28,600 · 14,300 · 14,300' },
          { v: 0, suf: '', l: 'hard conflicts after repair', was: '2 of 64 meetings moved' },
        ].map((n, i) => (
          <FadeUp key={i} delay={i * 0.08} className="bg-ink p-8 md:p-12">
            <div className="font-display text-6xl text-paper md:text-7xl">
              {n.pre}
              <CountUp to={n.v} />
              <span className="text-marigold">{n.suf}</span>
            </div>
            <p className="mt-4 text-paper/70">{n.l}</p>
            <p className="mt-1 font-mono text-[11px] uppercase tracking-widest text-mute">{n.was}</p>
          </FadeUp>
        ))}
      </section>

      {/* MODULES */}
      <section className="px-6 py-32 md:px-14">
        <div className="mb-16 flex flex-col justify-between gap-6 md:flex-row md:items-end">
          <h2 className="font-display text-5xl leading-none md:text-8xl">
            Eight offices,
            <br />
            <span className="italic text-teal">one thread.</span>
          </h2>
          <p className="max-w-sm text-paper/60">Each office keeps its own screen and its own rules. A shared event log carries every change to whoever needs to know.</p>
        </div>
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {MODULES.map((m, i) => (
            <FadeUp key={m.id} delay={(i % 4) * 0.08}>
              <TiltCard hue={m.hue} cursor="Explore" className="h-full rounded-[26px]">
                <div className="relative flex h-72 flex-col justify-between overflow-hidden rounded-[26px] border hairline bg-ink-2 p-6">
                  <ModuleGlyph i={i} hue={m.hue} />
                  <div className="flex items-center justify-between font-mono text-[11px] uppercase tracking-widest text-mute">
                    <span>CI-{m.id}</span>
                    <span style={{ color: m.hue }}>●</span>
                  </div>
                  <div className="[transform:translateZ(40px)]">
                    <h3 className="font-display text-2xl">{m.name}</h3>
                    <p className="mt-2 text-sm text-paper/60">{m.blurb}</p>
                  </div>
                </div>
              </TiltCard>
            </FadeUp>
          ))}
        </div>
      </section>

      {/* PRINCIPLE */}
      <section className="relative overflow-hidden border-y hairline py-28">
        <div className="font-display flex flex-col gap-2 text-[11vw] leading-[0.95] md:text-[7vw]">
          <Marquee items={['AI reads and explains', 'People decide']} render={(s) => <span className={s === 'People decide' ? 'italic text-marigold' : 'text-outline'}>{s}</span>} />
        </div>
        <div className="mx-auto mt-16 grid max-w-6xl gap-6 px-6 md:grid-cols-3 md:px-14">
          {[
            ['Code decides', 'Seats, fee plans, match scores, clash rules and load limits are checked by rules you can test.'],
            ['AI suggests', 'Reading a mark sheet, drafting a notice, answering from a policy — always as a suggestion with its source.'],
            ['A named person approves', 'Offers, refunds, publishing a timetable, messages to more than 100 people.'],
          ].map(([t, c], i) => (
            <FadeUp key={t} delay={i * 0.1} className="rounded-3xl border hairline p-7">
              <span className="font-mono text-xs text-marigold">0{i + 1}</span>
              <h4 className="font-display mt-3 text-2xl">{t}</h4>
              <p className="mt-3 text-paper/60">{c}</p>
            </FadeUp>
          ))}
        </div>
      </section>

      {/* CTA */}
      <section className="relative flex min-h-[80vh] flex-col items-center justify-center overflow-hidden px-6 text-center">
        <div className="absolute inset-0 -z-10 grid-bg [mask-image:radial-gradient(circle_at_center,#000,transparent_70%)]" />
        <p className="font-mono text-xs uppercase tracking-[0.3em] text-mute">Demo roles · seed data only</p>
        <h2 className="font-display mt-6 text-6xl leading-none md:text-9xl">
          Pick a desk<span className="text-marigold">.</span>
        </h2>
        <Magnetic strength={0.5} className="mt-12">
          <Link to="/login" data-cursor="Go" className="group inline-flex items-center gap-4 rounded-full border border-paper/30 py-3 pl-8 pr-3 text-lg transition-colors hover:bg-paper hover:text-ink">
            Sign in as anyone
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-marigold text-ink transition-transform duration-500 group-hover:rotate-45">
              <ArrowUpRight />
            </span>
          </Link>
        </Magnetic>
      </section>

      <footer className="flex flex-col justify-between gap-4 border-t hairline px-6 py-8 font-mono text-[11px] uppercase tracking-widest text-mute md:flex-row md:px-14">
        <span>Campus Intelligence · AI Mill PRD v1.0</span>
        <span>All names, fees and results are illustrative</span>
      </footer>
    </div>
  )
}

function Nav() {
  const { scrollY } = useScroll()
  const bg = useTransform(scrollY, [0, 120], ['rgba(10,11,16,0)', 'rgba(10,11,16,0.7)'])
  const border = useTransform(scrollY, [0, 120], ['rgba(242,235,221,0)', 'rgba(242,235,221,0.08)'])
  return (
    <motion.header style={{ backgroundColor: bg, borderColor: border }} className="fixed inset-x-0 top-0 z-50 flex items-center justify-between border-b px-6 py-4 backdrop-blur-md md:px-14">
      <Link to="/" className="flex items-center gap-3" data-cursor="Home">
        <span className="relative flex h-8 w-8 items-center justify-center">
          <span className="absolute inset-0 rounded-full border border-dashed border-teal animate-spin-slow" />
          <span className="h-3 w-3 rounded-full bg-marigold" />
        </span>
        <span className="font-display text-lg">Campus Intelligence</span>
      </Link>
      <nav className="hidden gap-8 text-sm text-paper/70 md:flex">
        {['Story', 'Offices', 'Principles'].map((l) => (
          <a key={l} href={l === 'Story' ? '#story' : '#'} className="group relative overflow-hidden">
            <span className="block transition-transform duration-500 group-hover:-translate-y-full">{l}</span>
            <span className="absolute inset-0 translate-y-full text-marigold transition-transform duration-500 group-hover:translate-y-0">{l}</span>
          </a>
        ))}
      </nav>
      <Link to="/login" className="rounded-full bg-paper px-5 py-2 text-sm font-medium text-ink transition-transform hover:scale-105">
        Sign in
      </Link>
    </motion.header>
  )
}

/** A small looping animation that hints at what each module does. */
function ModuleGlyph({ i, hue }: { i: number; hue: string }) {
  const common = 'pointer-events-none absolute right-5 top-12 h-24 w-24 opacity-70 transition-opacity duration-500 group-hover:opacity-100'
  const loops = [
    // admissions: stacking checklist
    <svg key="a" viewBox="0 0 100 100" className={common}>
      {[20, 42, 64].map((y, k) => (
        <motion.rect key={y} x="10" y={y} rx="5" height="14" fill="none" stroke={hue} strokeWidth="2" initial={{ width: 0 }} animate={{ width: [0, 80, 80, 0] }} transition={{ duration: 3, delay: k * 0.3, repeat: Infinity }} />
      ))}
    </svg>,
    // timetable: grid cells blinking
    <svg key="t" viewBox="0 0 100 100" className={common}>
      {Array.from({ length: 16 }).map((_, k) => (
        <motion.rect key={k} x={10 + (k % 4) * 21} y={10 + Math.floor(k / 4) * 21} width="17" height="17" rx="3" fill={hue} animate={{ opacity: [0.1, 0.9, 0.1] }} transition={{ duration: 2.4, delay: (k * 0.37) % 2.4, repeat: Infinity }} />
      ))}
    </svg>,
    // parents: concentric signal
    <svg key="p" viewBox="0 0 100 100" className={common}>
      {[0, 1, 2].map((k) => (
        <motion.circle key={k} cx="50" cy="50" fill="none" stroke={hue} strokeWidth="2" animate={{ r: [5, 45], opacity: [1, 0] }} transition={{ duration: 2.4, delay: k * 0.8, repeat: Infinity }} />
      ))}
      <circle cx="50" cy="50" r="6" fill={hue} />
    </svg>,
    // finance: bars matching
    <svg key="f" viewBox="0 0 100 100" className={common}>
      {[0, 1, 2, 3].map((k) => (
        <motion.rect key={k} x={12 + k * 21} width="14" rx="3" fill={hue} animate={{ height: [10, 30 + k * 15, 10], y: [80, 70 - k * 15, 80] }} transition={{ duration: 2, delay: k * 0.15, repeat: Infinity }} />
      ))}
    </svg>,
    // campus: room door rotating key
    <svg key="c" viewBox="0 0 100 100" className={common}>
      <motion.rect x="25" y="25" width="50" height="50" rx="8" fill="none" stroke={hue} strokeWidth="2" animate={{ rotate: [0, 90, 180] }} transition={{ duration: 4, repeat: Infinity, ease: 'easeInOut' }} style={{ originX: '50px', originY: '50px' }} />
      <motion.circle cx="50" cy="50" r="6" fill={hue} animate={{ scale: [1, 1.6, 1] }} transition={{ duration: 2, repeat: Infinity }} />
    </svg>,
    // knowledge: text lines with a highlighted source
    <svg key="k" viewBox="0 0 100 100" className={common}>
      {[18, 34, 50, 66, 82].map((y, k) => (
        <motion.rect key={y} x="10" y={y} height="6" rx="3" fill={k === 2 ? hue : '#F2EBDD33'} animate={{ width: k === 2 ? [20, 80, 20] : 70 - k * 6 }} transition={{ duration: 2.4, repeat: Infinity }} />
      ))}
    </svg>,
    // faculty: load bars with a limit line
    <svg key="w" viewBox="0 0 100 100" className={common}>
      {[0, 1, 2].map((k) => (
        <motion.rect key={k} x="10" y={22 + k * 22} height="12" rx="6" fill={hue} animate={{ width: [20, 50 + k * 8, 20] }} transition={{ duration: 3, delay: k * 0.3, repeat: Infinity }} />
      ))}
      <line x1="78" x2="78" y1="12" y2="90" stroke="#FF5D5D" strokeDasharray="3 3" strokeWidth="2" />
    </svg>,
    // placement: orbiting skills
    <svg key="pl" viewBox="0 0 100 100" className={common}>
      <circle cx="50" cy="50" r="7" fill={hue} />
      <motion.g animate={{ rotate: 360 }} transition={{ duration: 6, repeat: Infinity, ease: 'linear' }} style={{ originX: '50px', originY: '50px' }}>
        {[0, 1, 2].map((k) => (
          <circle key={k} cx={50 + Math.cos((k * 2 * Math.PI) / 3) * 34} cy={50 + Math.sin((k * 2 * Math.PI) / 3) * 34} r="5" fill="none" stroke={hue} strokeWidth="2" />
        ))}
      </motion.g>
    </svg>,
  ]
  return loops[i]
}
