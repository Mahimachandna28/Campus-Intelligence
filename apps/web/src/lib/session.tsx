import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { api } from './api'
import { ROLES, type RoleKey } from './mock'

// The session lives in an HttpOnly cookie set by POST /api/v1/auth/login.
// Page scripts cannot read it; they learn who is signed in from GET /api/v1/me.

export type Me = {
  user: { id: string; name: string; roles: string[] }
  organization: { id: string; name: string; timezone: string }
  permissions: string[]
  expires_at: string
}

/** How the signed-in person is shown: their main role's colour and title. */
export type RoleView = { key: string; person: string; title: string; hue: string }

const TITLES: Record<string, [string, string]> = {
  finance_head: ['Finance head', '#7EE081'],
  teacher: ['Teacher', '#8EC5FF'],
  campus_administrator: ['Campus admin', '#FF8A5B'],
  placement_officer: ['Placement', '#F78FB3'],
  student: ['Student', '#3DDBD9'],
}

function viewOf(me: Me): RoleView {
  const key = me.user.roles[0]
  const card = ROLES.find((r) => r.key === (key as RoleKey))
  const [title, hue] = card ? [card.title, card.hue] : (TITLES[key] ?? [key.replace(/_/g, ' '), '#F2EBDD'])
  return { key, person: me.user.name, title, hue }
}

type State = { status: 'loading' } | { status: 'signed_out' } | { status: 'signed_in'; me: Me }

type Value = {
  state: State
  /** Convenience for screens: null unless signed in. */
  session: { me: Me; role: RoleView } | null
  can: (permission: string) => boolean
  signIn: (email: string, password: string) => Promise<Me>
  signOut: () => Promise<void>
}

const Ctx = createContext<Value>(null!)

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ status: 'loading' })

  useEffect(() => {
    api<Me>('/me')
      .then((me) => setState({ status: 'signed_in', me }))
      .catch(() => setState({ status: 'signed_out' }))
  }, [])

  const signIn = useCallback(async (email: string, password: string) => {
    await api('/auth/login', { method: 'POST', body: { email, password } })
    const me = await api<Me>('/me')
    setState({ status: 'signed_in', me })
    return me
  }, [])

  const signOut = useCallback(async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => {})
    setState({ status: 'signed_out' })
  }, [])

  const value = useMemo<Value>(() => {
    const session = state.status === 'signed_in' ? { me: state.me, role: viewOf(state.me) } : null
    return {
      state,
      session,
      can: (p) => !!session?.me.permissions.includes(p),
      signIn,
      signOut,
    }
  }, [state, signIn, signOut])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export const useSession = () => useContext(Ctx)
