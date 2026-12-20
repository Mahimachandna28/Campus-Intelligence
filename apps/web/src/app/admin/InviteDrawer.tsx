import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { Loader2, X } from 'lucide-react'
import { api, ApiError, newIdempotencyKey } from '../../lib/api'
import { ROLE_OPTIONS, roleLabel, type User } from './types'

/** Invite with role and end date (PRD §12.6). One idempotency key per opened form. */
export function InviteDrawer({ open, onClose, onInvited }: { open: boolean; onClose: () => void; onInvited: (u: User) => void }) {
  const [form, setForm] = useState({ full_name: '', email: '', role: 'teacher', department: '', valid_until: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const key = useRef(newIdempotencyKey())

  useEffect(() => {
    if (open) {
      key.current = newIdempotencyKey()
      setForm({ full_name: '', email: '', role: 'teacher', department: '', valid_until: '' })
      setError(null)
    }
  }, [open])

  const fieldError = (name: string) => error?.fields.find((f) => f.name === name)?.problem

  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      const u = await api<User>('/admin/users', {
        method: 'POST',
        idempotencyKey: key.current,
        body: {
          full_name: form.full_name,
          email: form.email,
          roles: [form.role],
          ...(form.department ? { department: form.department } : {}),
          ...(form.valid_until ? { valid_until: new Date(`${form.valid_until}T23:59:59+05:30`).toISOString() } : {}),
        },
      })
      onInvited(u)
      onClose()
    } catch (e) {
      setError(e as ApiError)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-[60] flex justify-end" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <motion.div className="absolute inset-0 bg-ink/60 backdrop-blur-sm" onClick={onClose} />
          <motion.form
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'spring', stiffness: 260, damping: 30 }}
            onSubmit={(e) => {
              e.preventDefault()
              submit()
            }}
            className="relative flex h-full w-full max-w-md flex-col gap-5 overflow-y-auto border-l hairline bg-ink-2 p-7"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-display text-3xl">Invite someone</h2>
              <button type="button" onClick={onClose} className="rounded-full p-2 text-mute hover:bg-paper/10 hover:text-paper" aria-label="Close">
                <X size={18} />
              </button>
            </div>
            {[
              ['full_name', 'Full name', 'text', 'Leena D’Souza'],
              ['email', 'Email', 'email', 'leena@malwainstitute.example'],
              ['department', 'Department (optional)', 'text', 'Computer Applications'],
            ].map(([name, label, type, ph], i) => (
              <motion.label key={name} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 + i * 0.05 }} className="block">
                <span className="font-mono text-[10px] uppercase tracking-widest text-mute">{label}</span>
                <input
                  type={type}
                  required={name !== 'department'}
                  placeholder={ph}
                  value={form[name as keyof typeof form]}
                  onChange={(e) => setForm({ ...form, [name]: e.target.value })}
                  className="mt-1.5 h-11 w-full rounded-xl border hairline bg-ink px-3 outline-none focus:border-marigold/60"
                />
                {fieldError(name) && <span className="mt-1 block text-xs text-coral">{fieldError(name)}</span>}
              </motion.label>
            ))}
            <motion.label initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.25 }} className="block">
              <span className="font-mono text-[10px] uppercase tracking-widest text-mute">Role</span>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {ROLE_OPTIONS.map((r) => (
                  <button
                    type="button"
                    key={r}
                    onClick={() => setForm({ ...form, role: r })}
                    className={`rounded-full border px-3 py-1.5 text-xs capitalize transition-colors ${form.role === r ? 'border-marigold bg-marigold text-ink' : 'hairline text-paper/70 hover:border-paper/40'}`}
                  >
                    {roleLabel(r)}
                  </button>
                ))}
              </div>
            </motion.label>
            <motion.label initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.3 }} className="block">
              <span className="font-mono text-[10px] uppercase tracking-widest text-mute">Access ends (optional)</span>
              <input type="date" value={form.valid_until} onChange={(e) => setForm({ ...form, valid_until: e.target.value })} className="mt-1.5 h-11 w-full rounded-xl border hairline bg-ink px-3 outline-none [color-scheme:dark] focus:border-marigold/60" />
            </motion.label>
            <AnimatePresence>
              {error && !error.fields.length && (
                <motion.p initial={{ opacity: 0, x: 0 }} animate={{ opacity: 1, x: [0, -8, 8, -4, 4, 0] }} exit={{ opacity: 0 }} className="rounded-xl bg-coral/15 px-4 py-3 text-sm text-coral" role="alert">
                  {error.message}
                </motion.p>
              )}
            </AnimatePresence>
            <motion.button whileTap={{ scale: 0.97 }} disabled={busy} className="mt-auto flex h-12 items-center justify-center gap-2 rounded-2xl bg-marigold font-medium text-ink disabled:opacity-60">
              {busy && <Loader2 size={16} className="animate-spin" />} Send invitation
            </motion.button>
          </motion.form>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
