import type { Db } from '../../db/pool.js'
import { unprocessable } from '../../lib/errors.js'
import type { PolicyAnswer } from '../../ai/prompts.js'

export type Audience = 'student' | 'guardian' | 'staff'
/** The reader group of a role (§6.6 E): from the session, never from the question. */
export const audienceOf = (roles: string[]): Audience => (roles.includes('guardian') ? 'guardian' : roles.every((r) => r === 'student') ? 'student' : 'staff')

/**
 * Safety, harassment and medical emergencies get fixed contacts written by
 * the institution, never a generated text (§6.6 G).
 */
const SAFETY = /\b(harass\w*|ragg?ing|assault\w*|abus\w*|molest\w*|stalk\w*|suicid\w*|self[- ]harm|kill myself|unsafe|threat\w*|medical emergency|ambulance|injur\w*|bleeding|unconscious|faint\w*)\b/i
export const FIXED_CONTACTS = [
  { label: 'Campus security, 24 hours', phone: '0731-400-1100' },
  { label: 'Internal Complaints Committee (harassment)', phone: '0731-400-1144', email: 'icc@malwainstitute.example' },
  { label: 'Anti-ragging helpline (national, 24 hours)', phone: '1800-180-5522' },
  { label: 'Ambulance', phone: '108' },
]
export const isSafetyQuestion = (q: string) => SAFETY.test(q)

/** Words people use that the policies say differently. Each group still counts as one word of the question. */
const SYNONYMS: Record<string, string[]> = {
  tuition: ['fee'],
  fees: ['fee', 'tuition'],
  money: ['refund', 'amount'],
  back: ['refund', 'return'],
  return: ['refund'],
  leaving: ['withdraw', 'withdrawal'],
  leave: ['withdraw'],
  quit: ['withdraw', 'withdrawal'],
  drop: ['withdraw'],
  book: ['borrow'],
  books: ['borrow'],
  absent: ['attendance', 'absence'],
  late: ['late', 'delay'],
}

/** Question words that say nothing about the topic (stemmed). */
const WEAK = new Set(['get', 'got', 'mani', 'much', 'can', 'need', 'want', 'tell', 'know', 'pleas', 'also', 'way', 'make', 'give', 'still', 'ask'])

/**
 * One numbered section per passage (§6.6 F1): a heading line such as
 * "## 4.2 Refund after the course starts", then its text.
 */
export function splitPassages(text: string) {
  const out: { section: string; heading: string; body: string }[] = []
  let cur: { section: string; heading: string; body: string[] } | null = null
  for (const line of text.replace(/\r/g, '').split('\n')) {
    const h = line.match(/^#{1,4}\s*(\d+(?:\.\d+)*)\.?\s+(.{1,200})$/)
    if (h) {
      if (cur) out.push({ section: cur.section, heading: cur.heading, body: cur.body.join('\n').trim() })
      cur = { section: h[1], heading: h[2].trim(), body: [] }
    } else if (cur) cur.body.push(line)
  }
  if (cur) out.push({ section: cur.section, heading: cur.heading, body: cur.body.join('\n').trim() })
  const empty = out.filter((p) => !p.body)
  if (!out.length) throw unprocessable('NO_SECTIONS', 'No numbered sections were found. Start each section with a line such as "## 4.2 Refund after the course starts".', [{ name: 'text', problem: 'no sections' }])
  if (empty.length) throw unprocessable('EMPTY_SECTION', `Section ${empty[0].section} has no text.`, [{ name: 'text', problem: `section ${empty[0].section} empty` }])
  return out
}

export type Passage = {
  n: number
  passage_id: string
  code: string
  policy: string
  version: number
  version_id: string
  section: string
  heading: string
  body: string
  valid_from: string
  valid_to: string | null
  owner_office: string
  contact: string
  coverage: number
}

/**
 * Finds up to 5 passages (§6.6 F4–F5). Only approved versions valid today and
 * readable by this audience are searched at all: the role filter comes first
 * (T-14). A passage counts when it shares at least half of the question's
 * words (and at least two when the question has two or more), so a topic no
 * policy covers finds nothing rather than something (T-17).
 */
export async function search(db: Db, question: string, audience: Audience, today: string): Promise<Passage[]> {
  const words = (await db.query(`SELECT DISTINCT unnest(tsvector_to_array(to_tsvector('english', $1))) AS w`, [question])).rows.map((r) => r.w as string).filter((w) => !WEAK.has(w))
  const raw = question.toLowerCase().match(/[a-z]+/g) ?? []
  const groups: string[][] = []
  for (const w of words) {
    const alts = new Set([w])
    for (const r of raw) if ((SYNONYMS[r] ?? []).length && (await stem(db, r)) === w) for (const s of SYNONYMS[r]) alts.add(await stem(db, s))
    groups.push([...alts].filter(Boolean))
  }
  if (!groups.length) return []
  const params: unknown[] = [audience, today]
  const hits = groups.map((g) => {
    params.push(g.map((x) => `'${x.replace(/'/g, '')}'`).join(' | '))
    return `(p.words @@ to_tsquery('simple', $${params.length}))::int`
  })
  params.push(groups.flat().map((x) => `'${x.replace(/'/g, '')}'`).join(' | '))
  const any = `$${params.length}`
  const rows = (
    await db.query(
      `WITH allowed AS (
         SELECT p.* , v.number AS vnum, v.id AS vid, to_char(v.valid_from, 'YYYY-MM-DD') AS valid_from, to_char(v.valid_to, 'YYYY-MM-DD') AS valid_to,
                d.code, d.title, d.owner_office, d.contact
           FROM policy_passage p JOIN policy_version v ON v.id = p.version_id JOIN policy_document d ON d.id = v.document_id
          WHERE v.status = 'approved' AND v.valid_from <= $2::date AND (v.valid_to IS NULL OR v.valid_to >= $2::date) AND $1 = ANY(p.audience)
       )
       SELECT p.id, p.code, p.title, p.vnum, p.vid, p.section, p.heading, p.body, p.valid_from, p.valid_to, p.owner_office, p.contact,
              ${hits.join(' + ')} AS matched, ts_rank_cd(p.words, to_tsquery('simple', ${any})) AS rank
         FROM allowed p WHERE p.words @@ to_tsquery('simple', ${any})`,
      params,
    )
  ).rows
  const need = groups.length === 1 ? 1 : Math.max(2, Math.ceil(groups.length / 2))
  return rows
    .filter((r) => r.matched >= need)
    .sort((a, b) => b.matched - a.matched || b.rank - a.rank)
    .slice(0, 5)
    .map((r, i) => ({
      n: i + 1,
      passage_id: r.id,
      code: r.code,
      policy: r.title,
      version: r.vnum,
      version_id: r.vid,
      section: r.section,
      heading: r.heading,
      body: r.body,
      valid_from: r.valid_from,
      valid_to: r.valid_to,
      owner_office: r.owner_office,
      contact: r.contact,
      coverage: Math.round((r.matched / groups.length) * 100) / 100,
    }))
}
const stems = new Map<string, string>()
async function stem(db: Db, w: string) {
  if (!stems.has(w)) stems.set(w, (await db.query(`SELECT coalesce((SELECT unnest(tsvector_to_array(to_tsvector('english', $1))) LIMIT 1), '') AS s`, [w])).rows[0].s)
  return stems.get(w)!
}

/** The header the model and the person both see for a passage. */
export const cite = (p: Passage) => `${p.policy} version ${p.version}, valid from ${p.valid_from}, section ${p.section}: ${p.heading}`

/**
 * The server's checks on a written answer (§6.6 F8): each sentence names a
 * passage it was given, and every figure in it is written in a passage it cites.
 */
export function checkAnswer(a: PolicyAnswer, passages: Passage[]): string[] {
  const problems: string[] = []
  if (!a.found) return problems
  if (!a.sentences.length) problems.push('found, but no sentences')
  if (a.sentences.length > 4) problems.push('more than 4 sentences')
  const norm = (s: string) => s.replace(/(\d),(?=\d)/g, '$1')
  a.sentences.forEach((s, i) => {
    if (!s.sources.length) problems.push(`sentence ${i + 1} has no source`)
    const bad = s.sources.filter((n) => !passages.some((p) => p.n === n))
    if (bad.length) problems.push(`sentence ${i + 1} cites passage ${bad.join(', ')}, which was not given`)
    const text = s.sources.map((n) => passages.find((p) => p.n === n)).filter(Boolean).map((p) => norm(`${cite(p!)}\n${p!.body}`)).join('\n')
    for (const num of norm(s.text).match(/\d+(?:\.\d+)?/g) ?? []) if (!text.includes(num)) problems.push(`sentence ${i + 1} has ${num}, which its sources do not`)
  })
  return problems
}
