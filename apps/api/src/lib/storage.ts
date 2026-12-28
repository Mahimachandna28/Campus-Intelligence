import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { config } from '../config.js'
import { ownerPool } from '../db/pool.js'
import { unprocessable } from './errors.js'

/**
 * Document storage (PRD §15.1): the file type comes from the bytes, never
 * from the name or the browser; the stored name is random; files are read
 * only through links that expire in minutes.
 */
export const MAX_FILE_BYTES = 10 * 1024 * 1024
const LINK_SECONDS = 300

const SIGNATURES: { mime: 'application/pdf' | 'image/jpeg' | 'image/png'; bytes: number[] }[] = [
  { mime: 'application/pdf', bytes: [0x25, 0x50, 0x44, 0x46, 0x2d] }, // %PDF-
  { mime: 'image/jpeg', bytes: [0xff, 0xd8, 0xff] },
  { mime: 'image/png', bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
]

/** PDF, JPG or PNG by content, up to 10 MB; anything else is refused. */
export function detectType(buf: Buffer) {
  if (buf.length === 0) throw unprocessable('FILE_EMPTY', 'The file is empty.')
  if (buf.length > MAX_FILE_BYTES) throw unprocessable('FILE_TOO_LARGE', 'Files can be at most 10 MB.')
  const hit = SIGNATURES.find((s) => s.bytes.every((b, i) => buf[i] === b))
  if (!hit) throw unprocessable('FILE_TYPE', 'Upload a PDF, JPG or PNG file.')
  return hit.mime
}

const root = () => resolve(config.STORAGE_DIR)
// Keys are generated here, so they never contain path separators from a request.
const pathFor = (key: string) => {
  if (!/^[a-f0-9]{2}\/[a-f0-9]{40}$/.test(key)) throw new Error('bad storage key')
  return join(root(), key)
}

export async function putFile(buf: Buffer) {
  const mime = detectType(buf)
  const id = randomBytes(21).toString('hex').slice(0, 42)
  const key = `${id.slice(0, 2)}/${id.slice(2)}`
  pathFor(key)
  if (config.STORAGE_BACKEND === 'db') {
    // Owner connection: the table is not granted to the application role, as files on disk are not.
    await ownerPool.query(`INSERT INTO stored_file (key, mime, bytes) VALUES ($1, $2, $3)`, [key, mime, buf])
  } else {
    await mkdir(join(root(), id.slice(0, 2)), { recursive: true })
    await writeFile(pathFor(key), buf, { flag: 'wx' })
  }
  return { key, mime, size: buf.length, sha256: createHash('sha256').update(buf).digest('hex') }
}

export async function getFile(key: string): Promise<Buffer> {
  if (config.STORAGE_BACKEND !== 'db') return readFile(pathFor(key))
  pathFor(key)
  const row = (await ownerPool.query(`SELECT bytes FROM stored_file WHERE key = $1`, [key])).rows[0]
  if (!row) throw Object.assign(new Error('file not found'), { code: 'ENOENT' })
  return row.bytes
}

const sign = (key: string, mime: string, exp: number) => createHmac('sha256', config.FILE_SIGNING_SECRET).update(`${key}|${mime}|${exp}`).digest('base64url')

/** A link that works for five minutes, for one file. */
export function signedUrl(key: string, mime: string, now = Date.now()) {
  const exp = Math.floor(now / 1000) + LINK_SECONDS
  return `/api/v1/files/${key}?m=${encodeURIComponent(mime)}&exp=${exp}&sig=${sign(key, mime, exp)}`
}

/** 'bad' for a link someone changed (it may name another person's file), 'expired' for a genuine old link. */
export function linkState(key: string, mime: string, exp: number, sig: string, now = Date.now()): 'ok' | 'expired' | 'bad' {
  if (!Number.isInteger(exp)) return 'bad'
  const want = Buffer.from(sign(key, mime, exp))
  const got = Buffer.from(sig)
  if (want.length !== got.length || !timingSafeEqual(want, got)) return 'bad'
  return exp < now / 1000 ? 'expired' : 'ok'
}

export const checkSignature = (key: string, mime: string, exp: number, sig: string, now = Date.now()) => linkState(key, mime, exp, sig, now) === 'ok'
