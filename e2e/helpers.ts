import type { Browser, Page } from '@playwright/test'

export const PASSWORD = 'campus-demo-2026'
export const staff = (name: string) => `${name}@malwainstitute.example`

/** A signed-in page in its own browser context (one person per context). */
export async function signedIn(browser: Browser, email: string, viewport = { width: 1440, height: 900 }): Promise<Page> {
  const ctx = await browser.newContext({ viewport, baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:5173' })
  const page = await ctx.newPage()
  const origin = process.env.E2E_BASE_URL ?? 'http://localhost:5173'
  const r = await page.request.post('/api/v1/auth/login', { data: { email, password: PASSWORD }, headers: { origin } })
  if (!r.ok()) throw new Error(`Could not sign in as ${email}: ${r.status()}`)
  return page
}
