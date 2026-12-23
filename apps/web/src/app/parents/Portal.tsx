import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useState } from 'react'
import { LoadError } from '../../components/LoadError'
import { Bell, CalendarDays, ChevronDown, IndianRupee, MessageSquare, Settings2, X } from 'lucide-react'
import { api, newIdempotencyKey } from '../../lib/api'

type Child = { no: string; name: string; section: string | null; programme: string }
type Detail = {
  child: Child
  language: 'en' | 'hi'
  topics: Record<string, boolean>
  cards: {
    fees?: { payable_paise: number; instalments: { seq: number; due_on: string; amount_paise: number; paid_paise: number }[]; receipts: { receipt_no: string; amount_paise: number; issued_at: string }[] } | null
    timetable?: { day: number; starts: string; course: string; grp: string; whole_section: boolean; room: string | null; version: number }[]
  }
  notices: { id: string; title: string; subject: string; body: string; status: string; created_at: string; notice_id: string }[]
}

// The portal speaks the guardian's language (§6.3 G); the office screens stay in English.
const L = {
  en: { hello: 'Namaste', fees: 'Fees', paid: 'paid', due: 'due', next: 'Next instalment', week: 'This week', messages: 'Messages', none: 'No new messages', change: 'Change what I receive', reply: 'Reply', send: 'Send', receipts: 'Receipts', save: 'Save', days: ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], topics: { timetable: 'Timetable changes', fees: 'Fees', attendance: 'Attendance', general: 'General notices' }, lang: 'Language', delayed: 'Email delayed: shown here', payOnline: 'Pay online', instalment: 'Instalment', sandbox: 'Practice checkout: no real money moves. The office sees the payment like a real one.', paySuccess: 'Pay', payFail: 'Try a failed payment', paying: 'Paying…', paidMsg: (r: string) => `Paid. Receipt ${r} is in the fees card.`, failedMsg: 'The payment did not go through. Nothing was charged.' },
  hi: { hello: 'नमस्ते', fees: 'शुल्क', paid: 'जमा', due: 'बाकी', next: 'अगली किस्त', week: 'इस सप्ताह', messages: 'संदेश', none: 'कोई नया संदेश नहीं', change: 'मुझे क्या मिले, बदलें', reply: 'जवाब दें', send: 'भेजें', receipts: 'रसीदें', save: 'सहेजें', days: ['', 'सोम', 'मंगल', 'बुध', 'गुरु', 'शुक्र', 'शनि'], topics: { timetable: 'समय-सारणी में बदलाव', fees: 'शुल्क', attendance: 'उपस्थिति', general: 'सामान्य सूचनाएँ' }, lang: 'भाषा', delayed: 'ईमेल में देरी: यहाँ दिखाया गया', payOnline: 'ऑनलाइन भुगतान', instalment: 'किस्त', sandbox: 'अभ्यास भुगतान: कोई असली पैसा नहीं जाता। कार्यालय इसे असली भुगतान की तरह देखता है।', paySuccess: 'भुगतान करें', payFail: 'असफल भुगतान आज़माएँ', paying: 'भुगतान हो रहा है…', paidMsg: (r: string) => `भुगतान हो गया। रसीद ${r} शुल्क कार्ड में है।`, failedMsg: 'भुगतान नहीं हुआ। कोई पैसा नहीं कटा।' },
}
const rupees = (p: number) => `₹${(p / 100).toLocaleString('en-IN')}`

/** CI-S6: phone-first cards in order of importance. */
export function Portal() {
  const [me, setMe] = useState<{ full_name: string; language: 'en' | 'hi'; children: Child[] } | null>(null)
  const [no, setNo] = useState<string | null>(null)
  const [d, setD] = useState<Detail | null>(null)
  const [prefs, setPrefs] = useState(false)
  const [reply, setReply] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [pay, setPay] = useState<{ seq: number; order_id: string; amount_paise: number } | null>(null)
  const start = useCallback(() => {
    setFailed(null)
    api<typeof me>('/portal/me')
      .then((m) => {
        setMe(m)
        setNo(m!.children[0]?.no ?? null)
      })
      .catch((e) => setFailed((e as Error).message))
  }, [])
  useEffect(start, [start])
  const load = useCallback(() => (no ? api<Detail>(`/portal/children/${no}`).then(setD).catch((e) => setFailed((e as Error).message)) : undefined), [no])
  useEffect(() => {
    load()
  }, [load])
  const say = (m: string) => {
    setToast(m)
    setTimeout(() => setToast(null), 3500)
  }
  if (failed && (!me || !d))
    return (
      <div className="mx-auto max-w-md">
        <LoadError message={failed} onRetry={() => (me ? load() : start())} />
      </div>
    )
  if (!me) return <div className="mx-auto h-64 max-w-md animate-pulse rounded-3xl bg-ink-2" />
  const t = L[d?.language ?? me.language]
  if (!me.children.length) return <p className="mx-auto max-w-md rounded-3xl border hairline p-6 text-center text-mute">The office has not linked a student to your account yet.</p>
  const fees = d?.cards.fees
  const paid = fees ? fees.instalments.reduce((a, i) => a + i.paid_paise, 0) : 0
  const next = fees?.instalments.find((i) => i.paid_paise < i.amount_paise)
  const byDay = new Map<number, NonNullable<Detail['cards']['timetable']>>()
  for (const m of d?.cards.timetable ?? []) byDay.set(m.day, [...(byDay.get(m.day) ?? []), m])

  return (
    <div className="mx-auto max-w-md space-y-4 pb-10">
      <header>
        <p className="text-sm text-coral">{t.hello}</p>
        <h1 className="font-display text-3xl">{me.full_name}</h1>
      </header>
      {me.children.length > 1 && (
        <div className="flex gap-2 overflow-x-auto">
          {me.children.map((c) => (
            <button key={c.no} onClick={() => setNo(c.no)} className={`shrink-0 rounded-full px-4 py-2 text-sm ${c.no === no ? 'bg-coral text-ink' : 'border hairline'}`}>
              {c.name}
            </button>
          ))}
        </div>
      )}
      {d && (
        <motion.div key={d.child.no} initial="hidden" animate="show" variants={{ show: { transition: { staggerChildren: 0.08 } } }} className="space-y-4">
          <Card>
            <p className="text-sm text-mute">
              {d.child.programme} {d.child.section && `· ${d.child.section}`}
            </p>
            <p className="font-display text-2xl">{d.child.name}</p>
          </Card>

          <Card icon={<Bell size={16} />} title={t.messages}>
            {d.notices.length === 0 ? (
              <p className="text-sm text-mute">{t.none}</p>
            ) : (
              <ul className="space-y-2">
                {d.notices.slice(0, 5).map((n) => (
                  <li key={n.id} className="rounded-2xl bg-ink p-3">
                    <p className="font-medium">{n.subject}</p>
                    <p className="mt-1 text-sm text-paper/80">{n.body}</p>
                    <div className="mt-2 flex items-center justify-between text-xs text-mute">
                      <span>{new Date(n.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}{n.status === 'delayed' && ` · ${t.delayed}`}</span>
                      <button onClick={() => setReply(n.notice_id)} className="flex items-center gap-1 text-teal">
                        <MessageSquare size={12} /> {t.reply}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {fees && (
            <Card icon={<IndianRupee size={16} />} title={t.fees}>
              <div className="flex items-end justify-between">
                <p className="font-display text-3xl">{rupees(paid)}</p>
                <p className="text-sm text-mute">
                  {t.paid} · {rupees(fees.payable_paise - paid)} {t.due}
                </p>
              </div>
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-paper/10">
                <motion.div className="h-full bg-leaf" initial={{ width: 0 }} animate={{ width: `${(paid / fees.payable_paise) * 100}%` }} transition={{ duration: 1, ease: 'easeOut' }} />
              </div>
              {next && (
                <p className="mt-3 text-sm">
                  {t.next}: <span className="font-medium">{rupees(next.amount_paise - next.paid_paise)}</span> · {new Date(next.due_on).toLocaleDateString('en-IN', { day: 'numeric', month: 'long' })}
                </p>
              )}
              {next && (
                <button
                  onClick={async () => {
                    try {
                      const o = await api<{ order_id: string; amount_paise: number }>(`/portal/children/${d.child.no}/pay`, { method: 'POST', body: { seq: next.seq } })
                      setPay({ seq: next.seq, ...o })
                    } catch (e) {
                      say((e as Error).message)
                    }
                  }}
                  className="mt-3 w-full rounded-full bg-leaf py-2.5 text-sm font-medium text-ink"
                >
                  {t.payOnline}
                </button>
              )}
              {fees.receipts.length > 0 && (
                <p className="mt-2 font-mono text-xs text-mute">
                  {t.receipts}: {fees.receipts.map((r) => r.receipt_no).join(', ')}
                </p>
              )}
            </Card>
          )}

          {d.cards.timetable && d.cards.timetable.length > 0 && (
            <Card icon={<CalendarDays size={16} />} title={`${t.week} · v${d.cards.timetable[0].version}`}>
              <div className="space-y-2">
                {[...byDay.entries()].map(([day, ms]) => (
                  <div key={day} className="flex gap-3">
                    <span className="w-10 shrink-0 pt-1 font-mono text-xs text-mute">{t.days[day]}</span>
                    <div className="flex flex-1 flex-wrap gap-1.5">
                      {ms.map((m, i) => (
                        <span key={i} className={`rounded-xl px-2.5 py-1 text-xs ${m.whole_section ? 'bg-teal/15' : 'bg-lilac/15'}`}>
                          <span className="font-mono">{m.starts}</span> {m.course} {!m.whole_section && <span className="text-mute">({m.grp})</span>}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          )}

          <button onClick={() => setPrefs(true)} className="flex w-full items-center justify-center gap-2 rounded-full border hairline py-3 text-sm">
            <Settings2 size={14} /> {t.change}
          </button>
        </motion.div>
      )}
      <AnimatePresence>
        {prefs && d && <Prefs d={d} t={t} onClose={() => setPrefs(false)} onSaved={(m) => (say(m), setPrefs(false), load())} />}
        {pay && d && <Checkout order={pay} who={d.child.name} t={t} onClose={() => setPay(null)} onDone={(m) => (say(m), setPay(null), load())} />}
        {reply && d && <Reply no={d.child.no} noticeId={reply} t={t} onClose={() => setReply(null)} onSent={(m) => (say(m), setReply(null))} />}
        {toast && (
          <motion.p initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 40, opacity: 0 }} className="fixed inset-x-4 bottom-6 z-50 mx-auto max-w-md rounded-2xl bg-paper px-4 py-3 text-center text-sm text-ink">
            {toast}
          </motion.p>
        )}
      </AnimatePresence>
    </div>
  )
}

function Card({ icon, title, children }: { icon?: React.ReactNode; title?: string; children: React.ReactNode }) {
  return (
    <motion.section variants={{ hidden: { opacity: 0, y: 20 }, show: { opacity: 1, y: 0 } }} className="rounded-3xl border hairline bg-ink-2 p-5">
      {title && (
        <h3 className="mb-3 flex items-center gap-2 text-sm text-mute">
          {icon} {title}
        </h3>
      )}
      {children}
    </motion.section>
  )
}

function Sheet({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  return (
    <motion.div className="fixed inset-0 z-[60] flex items-end justify-center bg-ink/70 backdrop-blur-sm sm:items-center" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
      <motion.div onClick={(e) => e.stopPropagation()} initial={{ y: 300 }} animate={{ y: 0 }} exit={{ y: 300 }} transition={{ type: 'spring', stiffness: 260, damping: 28 }} className="relative w-full max-w-md rounded-t-3xl border hairline bg-ink-2 p-6 sm:rounded-3xl">
        <button onClick={onClose} className="absolute right-4 top-4 text-mute" aria-label="Close">
          <X size={18} />
        </button>
        {children}
      </motion.div>
    </motion.div>
  )
}

function Prefs({ d, t, onClose, onSaved }: { d: Detail; t: (typeof L)['en'] | (typeof L)['hi']; onClose: () => void; onSaved: (m: string) => void }) {
  const [topics, setTopics] = useState<Record<string, boolean>>({ timetable: false, fees: false, general: false, ...d.topics })
  const [lang, setLang] = useState(d.language)
  const save = async () => {
    try {
      onSaved((await api<{ message: string }>(`/portal/children/${d.child.no}/consents`, { method: 'PUT', body: { topics, language: lang } })).message)
    } catch (e) {
      onSaved((e as Error).message)
    }
  }
  return (
    <Sheet onClose={onClose}>
      <h3 className="mb-4 font-display text-2xl">{t.change}</h3>
      <ul className="space-y-2">
        {(['timetable', 'fees', 'general'] as const).map((k) => (
          <li key={k}>
            <button role="switch" aria-checked={topics[k]} onClick={() => setTopics({ ...topics, [k]: !topics[k] })} className="flex w-full items-center justify-between rounded-2xl bg-ink px-4 py-3">
              <span>{t.topics[k]}</span>
              <span className={`flex h-6 w-11 items-center rounded-full p-0.5 transition-colors ${topics[k] ? 'bg-leaf' : 'bg-paper/15'}`}>
                <motion.span layout transition={{ type: 'spring', stiffness: 500, damping: 30 }} className={`h-5 w-5 rounded-full bg-paper ${topics[k] ? 'ml-auto' : ''}`} />
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className="mt-4 flex items-center justify-between rounded-2xl bg-ink px-4 py-3">
        <span>{t.lang}</span>
        <div className="flex rounded-full bg-paper/10 p-0.5 text-sm">
          {(['hi', 'en'] as const).map((l) => (
            <button key={l} onClick={() => setLang(l)} className={`rounded-full px-3 py-1 ${lang === l ? 'bg-paper text-ink' : ''}`}>
              {l === 'hi' ? 'हिंदी' : 'English'}
            </button>
          ))}
        </div>
      </div>
      <button onClick={save} className="mt-5 w-full rounded-full bg-coral py-3 font-medium text-ink">
        {t.save}
      </button>
    </Sheet>
  )
}

function Reply({ no, noticeId, t, onClose, onSent }: { no: string; noticeId: string; t: (typeof L)['en'] | (typeof L)['hi']; onClose: () => void; onSent: (m: string) => void }) {
  const [text, setText] = useState('')
  const send = async () => {
    try {
      onSent((await api<{ message: string }>(`/portal/children/${no}/replies`, { method: 'POST', body: { message: text, notice_id: noticeId }, idempotencyKey: newIdempotencyKey() })).message)
    } catch (e) {
      onSent((e as Error).message)
    }
  }
  return (
    <Sheet onClose={onClose}>
      <h3 className="mb-3 font-display text-2xl">{t.reply}</h3>
      <textarea value={text} onChange={(e) => setText(e.target.value.slice(0, 1000))} rows={5} className="w-full rounded-2xl border hairline bg-ink p-3 text-sm" />
      <div className="mt-1 flex justify-between text-xs text-mute">
        <ChevronDown size={12} className="opacity-0" />
        <span>{text.length} / 1000</span>
      </div>
      <button disabled={!text.trim()} onClick={send} className="mt-3 w-full rounded-full bg-coral py-3 font-medium text-ink disabled:opacity-40">
        {t.send}
      </button>
    </Sheet>
  )
}

/** The sandbox checkout: stands in for the payment provider's page (P1). */
function Checkout({ order, who, t, onClose, onDone }: { order: { seq: number; order_id: string; amount_paise: number }; who: string; t: (typeof L)['en'] | (typeof L)['hi']; onClose: () => void; onDone: (m: string) => void }) {
  const [busy, setBusy] = useState<'success' | 'failure' | null>(null)
  const [done, setDone] = useState<{ outcome: string; message: string } | null>(null)
  const complete = async (outcome: 'success' | 'failure') => {
    setBusy(outcome)
    try {
      const r = await api<{ outcome: string; message: string; receipt: string | null }>(`/gateway-sandbox/orders/${order.order_id}/complete`, { method: 'POST', body: { outcome } })
      // Shown in the guardian's language; other outcomes keep the office's wording.
      setDone({ outcome: r.outcome, message: r.outcome === 'receipted' && r.receipt ? t.paidMsg(r.receipt) : r.outcome === 'failed' ? t.failedMsg : r.message })
    } catch (e) {
      setDone({ outcome: 'error', message: (e as Error).message })
    } finally {
      setBusy(null)
    }
  }
  return (
    <Sheet onClose={done ? () => onDone(done.message) : onClose}>
      {!done ? (
        <div className="space-y-4 text-center">
          <p className="font-mono text-[11px] uppercase tracking-widest text-mute">
            {t.instalment} {order.seq} · {who}
          </p>
          <motion.p initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="font-display text-5xl">
            {rupees(order.amount_paise)}
          </motion.p>
          <p className="rounded-2xl bg-marigold/10 p-3 text-xs text-marigold">{t.sandbox}</p>
          <button disabled={!!busy} onClick={() => complete('success')} className="relative w-full overflow-hidden rounded-full bg-leaf py-3 font-medium text-ink disabled:opacity-70">
            {busy === 'success' && <motion.span className="absolute inset-y-0 left-0 bg-ink/15" initial={{ width: 0 }} animate={{ width: '100%' }} transition={{ duration: 1.2 }} />}
            <span className="relative">{busy === 'success' ? t.paying : `${t.paySuccess} ${rupees(order.amount_paise)}`}</span>
          </button>
          <button disabled={!!busy} onClick={() => complete('failure')} className="text-xs text-mute underline">
            {t.payFail}
          </button>
        </div>
      ) : (
        <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="space-y-4 text-center">
          <motion.div initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: 'spring', stiffness: 260, damping: 16 }} className={`mx-auto flex h-16 w-16 items-center justify-center rounded-full ${done.outcome === 'receipted' ? 'bg-leaf' : 'bg-coral'} text-ink`}>
            {done.outcome === 'receipted' ? '✓' : <X size={24} />}
          </motion.div>
          <p className="text-sm">{done.message}</p>
          <button onClick={() => onDone(done.message)} className="w-full rounded-full border hairline py-2.5 text-sm">
            OK
          </button>
        </motion.div>
      )}
    </Sheet>
  )
}
