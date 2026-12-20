import { createContext, useContext, useState, type ReactNode } from 'react'
import { ROLES, type RoleKey } from './mock'

// Demo-only session. Phase 1 replaces this with the cookie session from
// POST /api/v1/auth/login and GET /api/v1/me.
type Session = { role: (typeof ROLES)[number] } | null
const Ctx = createContext<{ session: Session; signIn: (k: RoleKey) => void; signOut: () => void }>(null!)

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>(() => {
    const k = sessionStorage.getItem('ci.role') as RoleKey | null
    const role = ROLES.find((r) => r.key === k)
    return role ? { role } : null
  })
  const signIn = (k: RoleKey) => {
    sessionStorage.setItem('ci.role', k)
    setSession({ role: ROLES.find((r) => r.key === k)! })
  }
  const signOut = () => {
    sessionStorage.removeItem('ci.role')
    setSession(null)
  }
  return <Ctx.Provider value={{ session, signIn, signOut }}>{children}</Ctx.Provider>
}

export const useSession = () => useContext(Ctx)
