import { useCallback, useEffect, useState } from 'react'
import { api } from '../../lib/api'
import { KINDS, type Page, type Row } from './kinds'

// Linked records (the programme of an intake, the teacher of a qualification)
// are shown by name. Each kind is fetched once and shared by every table and
// form on the screen until something in it changes.
const cache = new Map<string, Promise<Row[]>>()
const listeners = new Set<() => void>()

export function invalidate(path: string) {
  cache.delete(path)
  listeners.forEach((l) => l())
}

function all(path: string) {
  let p = cache.get(path)
  if (!p) {
    p = api<Page<Row>>(`/masters/${path}?page_size=100`).then((r) => r.items)
    p.catch(() => cache.delete(path))
    cache.set(path, p)
  }
  return p
}

/** id → readable title for each linked kind. */
export function useLabels(paths: string[]) {
  const key = paths.join(',')
  const [labels, setLabels] = useState<Record<string, Record<string, string>>>({})
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const l = () => setTick((t) => t + 1)
    listeners.add(l)
    return () => void listeners.delete(l)
  }, [])
  useEffect(() => {
    let live = true
    Promise.all(paths.map(async (p) => [p, Object.fromEntries((await all(p)).map((r) => [r.id, KINDS[p].title(r)]))] as const))
      .then((pairs) => live && setLabels(Object.fromEntries(pairs)))
      .catch(() => {})
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick])
  return labels
}

/** The records of one kind (up to 100: master lists are short). Search is on the screen. */
export function useRecords(path: string) {
  const [state, setState] = useState<{ status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; rows: Row[] }>({ status: 'loading' })
  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const page = await api<Page<Row>>(`/masters/${path}?page_size=100`, { signal })
        setState({ status: 'ready', rows: page.items })
      } catch (e) {
        if ((e as Error).name !== 'AbortError') setState({ status: 'error', message: (e as Error).message })
      }
    },
    [path],
  )
  useEffect(() => {
    setState({ status: 'loading' })
    const c = new AbortController()
    load(c.signal)
    return () => c.abort()
  }, [load])
  return { state, reload: load, setState }
}
