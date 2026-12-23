import { expect, test } from '@playwright/test'
import { signedIn, staff } from './helpers'

/**
 * PRD §17: follow Riya Verma from the document check to the timetable, each
 * step by the person whose job it is, through the screens.
 */
test('Riya: documents → eligible → offer → accepted → fee matched → enrolled → timetable without conflicts', async ({ browser }) => {
  // 1. Ritu verifies the last document and checks eligibility.
  const ritu = await signedIn(browser, staff('ritu'))
  await ritu.goto('/app/admissions/APP-2026-0187')
  await expect(ritu.getByRole('heading', { name: 'Riya Verma' })).toBeVisible()
  await ritu.getByRole('tab', { name: /Transfer certificate/ }).click()
  await ritu.getByRole('button', { name: /^Verify transfer certificate/i }).click()
  await expect(ritu.getByTestId('verified-stamp')).toBeVisible()
  await ritu.getByRole('button', { name: 'Check eligibility' }).click()
  await expect(ritu.getByText('Class 12: 71.4%, minimum 50%.')).toBeVisible()
  await ritu.getByRole('button', { name: 'Recommend an offer' }).click()
  await expect(ritu.getByText('Recommended to the registrar')).toBeVisible()

  // 2. The registrar offers a seat in DCA-B with the MERIT-10 scholarship.
  const alok = await signedIn(browser, staff('alok'))
  await alok.goto('/app/admissions/APP-2026-0187')
  await alok.getByLabel('Section').selectOption({ label: 'DCA-B' })
  await alok.getByLabel('Scholarship').selectOption('MERIT-10')
  await expect(alok.getByText('57,200').first()).toBeVisible()
  await alok.getByRole('button', { name: 'Make the offer and hold the seat' }).click()
  await expect(alok.getByText(/Offered/i).first()).toBeVisible()

  // 3. The applicant accepts (recorded by the admissions office).
  await ritu.reload()
  await ritu.getByRole('button', { name: 'Applicant accepts the offer' }).click()
  await expect(ritu.getByText('Offer accepted')).toBeVisible()

  // 4. Accounts matches the ₹28,600 UPI line from SANJAY K VERMA by hand (score 68, not automatic).
  const farida = await signedIn(browser, staff('farida'))
  await farida.goto('/app/finance')
  await farida.getByText('SANJAY K VERMA').first().click()
  await expect(farida.getByText('Riya Verma').first()).toBeVisible()
  await farida.getByPlaceholder(/Note/).fill('Called registered number, last 4 digits agree')
  await farida.getByRole('button', { name: /Match to Riya/ }).click()
  await expect(farida.getByText(/RCT-\d{4}-\d{4}/).first()).toBeVisible()

  // 5. The worker enrols her once the first instalment is paid.
  await expect
    .poll(async () => (await (await ritu.request.get('/api/v1/applications/APP-2026-0187')).json()).status, { timeout: 30_000 })
    .toBe('enrolled')

  // 6. The timetable coordinator repairs the draft and submits it; the registrar publishes it.
  const manoj = await signedIn(browser, staff('manoj'))
  await manoj.goto('/app/timetable')
  await manoj.getByRole('button', { name: /^Repair/ }).click()
  await manoj.getByRole('button', { name: 'Apply repair' }).click()
  await expect(manoj.getByRole('button', { name: /^Repair/ })).toBeDisabled()
  await manoj.getByRole('button', { name: 'Submit' }).click()
  await expect(manoj.getByText('submitted').first()).toBeVisible()
  await alok.goto('/app/timetable')
  await expect(alok.getByText(/0 hard conflicts · 2 of \d+ meetings changed/)).toBeVisible()
  await alok.getByRole('button', { name: 'Review changes' }).click()
  await alok.getByRole('button', { name: 'Approve and publish' }).click()
  await expect(alok.getByText(/Version \d+ published\. 2 meetings changed for DCA-B/)).toBeVisible()
})
