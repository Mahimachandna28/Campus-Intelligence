import { expect, test } from '@playwright/test'
import { signedIn, staff } from './helpers'

/**
 * PRD §18.1: loading, empty and error states on every screen. Here the API
 * fails on purpose: each screen must say so and offer a way on, never go
 * blank or crash.
 */
const SCREENS: [string, string][] = [
  ['/app', staff('alok')],
  ['/app/admissions', staff('ritu')],
  ['/app/admissions/APP-2026-0187', staff('ritu')],
  ['/app/finance', staff('farida')],
  ['/app/faculty', staff('neha')],
  ['/app/timetable', staff('manoj')],
  ['/app/timetable', staff('alok')],
  ['/app/parents', staff('alok')],
  ['/app/parents', 'sanjay@guardian.example'],
  ['/app/setup', staff('alok')],
  ['/app/admin', staff('admin')],
  ['/app/campus', staff('neha')],
  ['/app/campus', staff('sunita')],
  ['/app/placement', staff('vikram')],
  ['/app/placement', 'aarav@student.example'],
  ['/app/placement', staff('alok')],
]

for (const [path, who] of SCREENS) {
  test(`${path} as ${who.split('@')[0]} shows an error when the server fails`, async ({ browser }) => {
    const page = await signedIn(browser, who)
    const crashes: string[] = []
    page.on('pageerror', (e) => crashes.push(e.message))
    // Sign-in and the live event stream stay up; every other call fails.
    await page.route('**/api/v1/**', (r) =>
      /\/api\/v1\/(me|auth|events)\b/.test(r.request().url())
        ? r.continue()
        : r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.', fields: [], request_id: 'req_e2e' } }) }),
    )
    await page.goto(path)
    await expect(page.getByText(/went wrong|try again|could not|cannot reach/i).first()).toBeVisible()
    expect(crashes).toEqual([])
  })
}
