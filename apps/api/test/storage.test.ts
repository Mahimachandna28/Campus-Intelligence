import { describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { checkSignature, detectType, putFile, signedUrl } from '../src/lib/storage.js'
import { FAKE_PDF, JPG, PDF, PNG } from './fixtures.js'

describe('document storage (PRD §15.1)', () => {
  it('knows a file by its bytes, not its name', () => {
    expect(detectType(PDF)).toBe('application/pdf')
    expect(detectType(PNG)).toBe('image/png')
    expect(detectType(JPG)).toBe('image/jpeg')
    expect(() => detectType(FAKE_PDF)).toThrow('PDF, JPG or PNG')
    expect(() => detectType(Buffer.alloc(0))).toThrow('empty')
    expect(() => detectType(Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)]))).toThrow('10 MB')
  })

  it('stores under a random name with a fingerprint', async () => {
    const a = await putFile(PDF)
    const b = await putFile(PDF)
    expect(a.key).not.toBe(b.key)
    expect(a.sha256).toBe(b.sha256)
    expect(a.key).toMatch(/^[a-f0-9]{2}\/[a-f0-9]{40}$/)
  })

  it('T-12: serves a file only through a fresh signed link; a changed link is 404', async () => {
    const app = await buildApp({ logger: false })
    const f = await putFile(PNG)
    const url = signedUrl(f.key, f.mime)
    const ok = await app.inject({ method: 'GET', url })
    expect(ok.statusCode).toBe(200)
    expect(ok.headers['content-type']).toBe('image/png')
    expect(ok.headers['x-content-type-options']).toBe('nosniff')
    expect(ok.rawPayload.equals(PNG)).toBe(true)

    const tampered = url.replace('image%2Fpng', 'application%2Fpdf')
    expect((await app.inject({ method: 'GET', url: tampered })).statusCode).toBe(404)
    // T-12: the same link with another applicant's file in it looks like a missing file.
    const other = await putFile(PNG)
    const swapped = url.replace(f.key, other.key)
    const r = await app.inject({ method: 'GET', url: swapped })
    expect([r.statusCode, r.json().error.code]).toEqual([404, 'NOT_FOUND'])
    const old = signedUrl(f.key, f.mime, Date.now() - 10 * 60_000)
    expect((await app.inject({ method: 'GET', url: old })).json().error.code).toBe('LINK_EXPIRED')
    await app.close()
  })

  it('a signature for one file does not open another', () => {
    const exp = Math.floor(Date.now() / 1000) + 60
    const sig = new URL(`http://x${signedUrl('aa/' + 'b'.repeat(40), 'image/png')}`).searchParams.get('sig')!
    expect(checkSignature('aa/' + 'c'.repeat(40), 'image/png', exp, sig)).toBe(false)
  })
})

describe('rate limits (PRD §15.1)', () => {
  it('refuses the request after the limit with Retry-After', async () => {
    const { hit, resetRateLimits } = await import('../src/lib/rate-limit.js')
    resetRateLimits()
    for (let i = 0; i < 120; i++) hit('test:x', 120, 60_000, 1000)
    expect(() => hit('test:x', 120, 60_000, 1000)).toThrow('Too many requests')
    expect(() => hit('test:x', 120, 60_000, 62_000)).not.toThrow()
    resetRateLimits()
  })
})
