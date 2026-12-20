import { hash, verify, Algorithm } from '@node-rs/argon2'

// Argon2id with OWASP's recommended minimums (PRD §15.1).
const OPTS = { algorithm: Algorithm.Argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 }

export const hashPassword = (plain: string) => hash(plain, OPTS)

// A fixed hash to compare against when the email is unknown, so the response
// takes the same time and does not reveal whether the account exists.
let dummy: string | null = null

export async function verifyPassword(stored: string | null | undefined, plain: string): Promise<boolean> {
  if (!stored) {
    dummy ??= await hashPassword('not-a-real-password')
    await verify(dummy, plain).catch(() => false)
    return false
  }
  return verify(stored, plain).catch(() => false)
}
