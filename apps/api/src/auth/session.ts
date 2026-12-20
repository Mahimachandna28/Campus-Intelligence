import { createHash, randomBytes } from 'node:crypto'

export const SESSION_COOKIE = 'ci_session'

/** 32 random bytes for the cookie; the database only ever sees the hash. */
export function newToken() {
  const token = randomBytes(32).toString('base64url')
  return { token, hash: hashToken(token) }
}

export const hashToken = (token: string) => createHash('sha256').update(token).digest()
