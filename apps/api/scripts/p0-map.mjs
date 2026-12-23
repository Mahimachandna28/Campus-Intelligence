// The PRD's test table (§17): every P0 row must name a test here, by its ID in the test title.
import { readdirSync, readFileSync } from 'node:fs'

const P0 = {
  'T-01': 'Two offers for one seat', 'T-02': 'Fee plan', 'T-03': 'Offer with missing document', 'T-04': 'Seat hold ends',
  'T-05': 'Uncertain payment', 'T-06': 'Statement imported twice', 'T-07': 'Own refund approved', 'T-08': 'Room too small',
  'T-09': 'Repair', 'T-10': 'Consent withdrawn before sending', 'T-11': 'Impossible timetable', 'T-12': 'File of another applicant',
  'T-13': 'Accounts opens a mark sheet', 'T-16': 'Hidden text in a certificate', 'T-18': 'Load above the limit',
  'T-20': 'Statement total wrong', 'T-21': 'Split payment',
}
const P1 = { 'T-14': 'Staff policy in a student search', 'T-15': 'Forged payment event', 'T-17': 'Question without an answer', 'T-19': 'Equal skills, other gender', 'T-22': 'Last application day' }

const found = {}
for (const f of readdirSync('test').filter((f) => f.endsWith('.test.ts'))) {
  for (const m of readFileSync(`test/${f}`, 'utf8').matchAll(/\bit\(\s*'([^']*)'/g)) {
    for (const id of m[1].match(/\bT-\d\d\b/g) ?? []) (found[id] ??= []).push(`${f}: ${m[1]}`)
  }
}
let missing = 0
for (const [id, name] of Object.entries(P0)) {
  if (!found[id]) missing++
  console.log(`${found[id] ? '✓' : '✗'} ${id} ${name.padEnd(34)} ${found[id]?.[0] ?? 'NO TEST'}`)
}
for (const [id, name] of Object.entries(P1)) console.log(`${found[id] ? '✓' : '·'} ${id} ${name.padEnd(34)} ${found[id]?.[0] ?? 'P1, not required for the demo'}`)
if (missing) {
  console.error(`\n${missing} P0 test(s) missing.`)
  process.exit(1)
}
