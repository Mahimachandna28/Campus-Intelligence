import { expect, test, type Page } from '@playwright/test'
import { signedIn, staff } from './helpers'

/**
 * PRD §18.1: every screen works at 390, 768 and 1440 pixels. Each screen
 * must load without a script error, show its heading, and never scroll
 * sideways.
 */
const WIDTHS = [
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1440, height: 900 },
]
const SCREENS: { path: string; who: string | null }[] = [
  { path: '/', who: null },
  { path: '/login', who: null },
  { path: '/apply/malwa', who: null },
  { path: '/app', who: staff('alok') },
  { path: '/app/admissions', who: staff('ritu') },
  { path: '/app/admissions/APP-2026-0187', who: staff('ritu') },
  { path: '/app/finance', who: staff('farida') },
  { path: '/app/faculty', who: staff('neha') },
  { path: '/app/timetable', who: staff('manoj') },
  { path: '/app/parents', who: staff('alok') },
  { path: '/app/setup', who: staff('alok') },
  { path: '/app/admin', who: staff('admin') },
  { path: '/app/parents', who: 'sanjay@guardian.example' },
  { path: '/app/campus', who: staff('neha') },
  { path: '/app/campus', who: staff('sunita') },
  { path: '/app/policies', who: 'riya@student.example' },
  { path: '/app/policies', who: staff('alok') },
  { path: '/app/placement', who: staff('vikram') },
  { path: '/app/placement', who: 'aarav@student.example' },
]

async function check(page: Page, path: string) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(path)
  await page.waitForLoadState('networkidle')
  await expect(page.locator('h1').first()).toBeVisible()
  // Let entrance animations settle before measuring.
  await page.waitForTimeout(600)
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow, `${path} scrolls sideways by ${overflow}px`).toBeLessThanOrEqual(1)
  expect(errors, `${path} script errors`).toEqual([])
}

for (const size of WIDTHS) {
  for (const s of SCREENS) {
    test(`${s.path} as ${s.who?.split('@')[0] ?? 'visitor'} at ${size.width}px`, async ({ browser }) => {
      const page = s.who ? await signedIn(browser, s.who, size) : await (await browser.newContext({ viewport: size })).newPage()
      await check(page, s.path)
    })
  }
}
