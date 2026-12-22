/**
 * Mock bank statement generator (PRD §16.1). Writes a CSV for the import
 * screen and a truth file saying which student each line really belongs to,
 * so the match rate can be measured.
 *
 *   npm run mock:statement -w @ci/api -- --lines 40 --with-reference 50 \
 *     --name-variation 30 --repeat-lines 3 --wrong-total 0 --out ./statement
 *
 * Reads students with open instalments from the database (DATABASE_URL).
 */
import { writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { ownerPool } from './pool.js'

const { values: o } = parseArgs({
  options: {
    org: { type: 'string', default: 'malwa' },
    lines: { type: 'string', default: '40' },
    'with-reference': { type: 'string', default: '50' },
    'name-variation': { type: 'string', default: '30' },
    'repeat-lines': { type: 'string', default: '0' },
    'wrong-total': { type: 'string', default: '0' },
    seed: { type: 'string', default: '2027' },
    out: { type: 'string', default: './mock-statement' },
  },
})

// A small fixed-seed generator, so the same options give the same file.
let state = Number(o.seed) >>> 0 || 1
const rnd = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32)
const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)]
const chance = (percent: string) => rnd() * 100 < Number(percent)

/** How a bank shortens a payer's name: "SANJAY K VERMA", "S VERMA", "SANJAYKUMAR". */
function vary(name: string) {
  const w = name.toUpperCase().split(/\s+/)
  return pick([
    () => [w[0], ...w.slice(1, -1).map((x) => x[0]), w.at(-1)].join(' '),
    () => [w[0][0], w.at(-1)].join(' '),
    () => w.slice(0, 2).join(''),
    () => w.join(' ').slice(0, 18),
  ])()
}

const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
const day = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10)
const rupees = (p: number) => (p / 100).toFixed(2)

const students = (
  await ownerPool.query(
    `SELECT a.application_no, a.full_name, a.guardian->>'full_name' AS guardian, i.seq, i.amount_paise - i.paid_paise AS due
       FROM organization o JOIN application a ON a.organization_id = o.id
       JOIN fee_plan f ON f.application_id = a.id AND f.status = 'active'
       JOIN fee_plan_instalment i ON i.fee_plan_id = f.id AND i.paid_paise < i.amount_paise
      WHERE o.slug = $1 AND a.status IN ('offered', 'accepted', 'enrolled')
      ORDER BY a.application_no, i.seq`,
    [o.org],
  )
).rows
await ownerPool.end()
if (!students.length) throw new Error(`No open instalments for "${o.org}".`)

type Line = { date: string; narration: string; reference: string; debit: string; credit: string; truth: string }
const lines: Line[] = []
for (let k = 0; k < Number(o.lines); k++) {
  if (rnd() < 0.12) {
    // Not every line is a fee: charges, vendors, a deposit refund.
    const debit = rnd() < 0.5
    lines.push({
      date: day(Math.floor(rnd() * 6)),
      narration: debit ? pick(['BANK CHARGES GST', 'TO VENDOR-STATIONERY', 'NEFT-ELECTRICITY BILL']) : pick(['CASH DEP MAIN BR', 'NEFT-CATERERS-DEPOSIT REFUND', 'INT CREDIT']),
      reference: `X${100000 + k}`,
      debit: debit ? rupees(Math.round(500 + rnd() * 20000) * 100) : '',
      credit: debit ? '' : rupees(Math.round(500 + rnd() * 9000) * 100),
      truth: 'not_fee',
    })
    continue
  }
  const s = pick(students)
  const payer = s.guardian && rnd() < 0.7 ? s.guardian : s.full_name
  const shown = chance(o['name-variation']) ? vary(payer) : payer.toUpperCase()
  const ref = chance(o['with-reference']) ? `-${s.application_no}` : ''
  lines.push({
    date: day(Math.floor(rnd() * 6)),
    narration: `${pick(['UPI', 'NEFT', 'IMPS'])}-${shown}${ref}-FEE`,
    reference: `${pick(['U', 'N', 'I'])}${String(Math.floor(rnd() * 1e11)).padStart(11, '0')}`,
    debit: '',
    credit: rupees(s.due),
    truth: s.application_no,
  })
}
// A statement downloaded twice overlaps the last one: repeat lines must not be paid twice (T-06).
const repeats = lines.filter((l) => l.truth !== 'not_fee').slice(0, Number(o['repeat-lines']))

const paise = (v: string) => (v ? Math.round(Number(v) * 100) : 0)
const opening = 150_000_000
const closing = opening + lines.reduce((s, l) => s + paise(l.credit) - paise(l.debit), 0) + Number(o['wrong-total']) * 100
const cell = (v: string) => (/[,"]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
writeFileSync(`${o.out}.csv`, ['date,narration,reference,debit,credit', ...lines.map((l) => [l.date, l.narration, l.reference, l.debit, l.credit].map(cell).join(','))].join('\n') + '\n')
if (repeats.length) {
  writeFileSync(`${o.out}-repeat.csv`, ['date,narration,reference,debit,credit', ...repeats.map((l) => [l.date, l.narration, l.reference, l.debit, l.credit].map(cell).join(','))].join('\n') + '\n')
}
writeFileSync(`${o.out}.truth.json`, JSON.stringify({ opening_balance: rupees(opening), closing_balance: rupees(closing), lines: lines.map((l, i) => ({ line: i + 2, reference: l.reference, truth: l.truth })), repeats: repeats.map((l) => l.reference), repeat_file: { opening_balance: rupees(opening), closing_balance: rupees(opening + repeats.reduce((t, l) => t + paise(l.credit), 0)) } }, null, 2))
console.log(`wrote ${o.out}.csv: ${lines.length} lines, opening ${rupees(opening)}, closing ${rupees(closing)}${Number(o['wrong-total']) ? ' (wrong on purpose)' : ''}`)
if (repeats.length) console.log(`wrote ${o.out}-repeat.csv with ${repeats.length} lines already in the first file`)
