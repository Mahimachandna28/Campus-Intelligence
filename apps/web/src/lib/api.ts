// One client for every endpoint. Every error has the same shape (PRD §12.1),
// so screens need only one way of showing it.

export type FieldProblem = { name: string; problem: string }

export class ApiError extends Error {
  status: number
  code: string
  fields: FieldProblem[]
  requestId?: string
  extra: Record<string, unknown>
  constructor(status: number, body: { error?: { code?: string; message?: string; fields?: FieldProblem[]; request_id?: string } & Record<string, unknown> } | null) {
    const e = body?.error ?? {}
    super(e.message ?? (status >= 500 ? 'Something went wrong. Please try again.' : 'The request failed.'))
    this.status = status
    this.code = e.code ?? 'NETWORK'
    this.fields = e.fields ?? []
    this.requestId = e.request_id
    const { code: _c, message: _m, fields: _f, request_id: _r, ...extra } = e
    this.extra = extra
  }
}

type Options = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
  /** Sent as If-Match for edits of versioned records. */
  version?: number
  /** Sent as Idempotency-Key, so a retried click does not create twice. */
  idempotencyKey?: string
  signal?: AbortSignal
  /** Extra headers, e.g. the applicant's own token on the public form. */
  headers?: Record<string, string>
}

export async function api<T>(path: string, opts: Options = {}): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json', ...opts.headers }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  if (opts.version !== undefined) headers['if-match'] = String(opts.version)
  if (opts.idempotencyKey) headers['idempotency-key'] = opts.idempotencyKey
  let res: Response
  try {
    res = await fetch(`/api/v1${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      credentials: 'same-origin',
      signal: opts.signal,
    })
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    throw new ApiError(0, { error: { code: 'NETWORK', message: 'Cannot reach the server. Check the connection and try again.' } })
  }
  if (res.status === 204) return undefined as T
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new ApiError(res.status, data)
  return data as T
}

/** A fresh key per user action; reuse it when retrying that same action. */
export const newIdempotencyKey = () => crypto.randomUUID()

/** Sends one file as multipart/form-data. The kind goes first: the server reads it before the file. */
export async function upload<T>(path: string, kind: string, file: File, headers: Record<string, string> = {}): Promise<T> {
  const form = new FormData()
  form.append('kind', kind)
  form.append('file', file)
  let res: Response
  try {
    res = await fetch(`/api/v1${path}`, { method: 'POST', body: form, credentials: 'same-origin', headers: { accept: 'application/json', ...headers } })
  } catch {
    throw new ApiError(0, { error: { code: 'NETWORK', message: 'Cannot reach the server. Check the connection and try again.' } })
  }
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new ApiError(res.status, data)
  return data as T
}

/** Sends text fields, then one file, as multipart/form-data (the server reads the fields before the file). */
export async function uploadForm<T>(path: string, fields: Record<string, string>, file: File): Promise<T> {
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.append(k, v)
  form.append('file', file)
  let res: Response
  try {
    res = await fetch(`/api/v1${path}`, { method: 'POST', body: form, credentials: 'same-origin', headers: { accept: 'application/json' } })
  } catch {
    throw new ApiError(0, { error: { code: 'NETWORK', message: 'Cannot reach the server. Check the connection and try again.' } })
  }
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new ApiError(res.status, data)
  return data as T
}
