import type { Db } from '../../db/pool.js'

export const FORMULA = 'skill-match-1: points = weight × level ÷ 4 × trust (verified 1.0, own statement 0.5); match = Σ points ÷ Σ weights'

export type Need = { skill: string; weight: number; must: boolean; min_level: number }
/**
 * What the matcher may know about a student: skills, levels and evidence. No
 * name, gender, religion, caste, photo, address, income or disability (§6.8 G):
 * the type has no room for them, and the query that fills it reads nothing else.
 */
export type Has = { skill: string; level: number; evidence: 'verified' | 'self' }

export type Line = { skill: string; weight: number; must: boolean; level: number; evidence: 'verified' | 'self' | null; points: number; ok: boolean }
export type Match = { score: number; must_ok: boolean; lines: Line[]; missing_must: string[]; to_improve: string[]; explanation: string; summary: string }

const TRUST = { verified: 1, self: 0.5 } as const

/** The match for one student and one opening (§6.8 G). Example D: (3.0 + 3.0 + 0.5 + 0) ÷ 10 = 65%. */
export function match(needs: Need[], has: Has[]): Match {
  const by = new Map(has.map((h) => [h.skill.toLowerCase(), h]))
  const lines: Line[] = needs.map((n) => {
    const h = by.get(n.skill.toLowerCase())
    const level = h ? Math.max(0, Math.min(4, h.level)) : 0
    const points = h ? (n.weight * level * TRUST[h.evidence]) / 4 : 0
    return { skill: n.skill, weight: n.weight, must: n.must, level, evidence: h?.evidence ?? null, points: Math.round(points * 100) / 100, ok: level >= n.min_level }
  })
  const total = needs.reduce((s, n) => s + n.weight, 0)
  const score = total ? Math.round((lines.reduce((s, l) => s + l.points, 0) / total) * 10000) / 100 : 0
  const missingMust = lines.filter((l) => l.must && !l.ok).map((l) => l.skill)
  const strong = lines.filter((l) => l.evidence === 'verified' && l.level >= 3).map((l) => l.skill)
  const stated = lines.filter((l) => l.evidence === 'self' && l.level > 0).map((l) => l.skill)
  const absent = lines.filter((l) => l.level === 0).map((l) => l.skill)
  const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)
  const parts = [
    strong.length ? `Strong in ${list(strong)}.` : '',
    stated.length ? `${list(stated)} ${stated.length > 1 ? 'are' : 'is'} stated but not verified.` : '',
    missingMust.length ? `Not yet ready: ${list(missingMust)} ${missingMust.length > 1 ? 'are' : 'is'} required.` : absent.length ? `No evidence yet for ${list(absent)}.` : '',
  ].filter(Boolean)
  // What would raise the match most: a missing required skill first, then the skill furthest below its weight.
  const toImprove = lines
    .filter((l) => l.points < l.weight)
    .sort((a, b) => Number(b.must && !b.ok) - Number(a.must && !a.ok) || b.weight - b.points - (a.weight - a.points))
    .slice(0, 1)
    .map((l) => l.skill)
  const musts = lines.filter((l) => l.must)
  return {
    score,
    must_ok: !missingMust.length,
    lines,
    missing_must: missingMust,
    to_improve: toImprove,
    explanation: parts.join(' ') || 'No skills recorded yet.',
    summary: `You have ${musts.filter((l) => l.ok).length} of ${musts.length} required skills.${toImprove.length ? ` To improve: ${toImprove.join(', ')}` : ''}`,
  }
}

/** Consent given, not withdrawn, and not past its date: checked each time (§6.8 E, AC2). */
export const CONSENTED = `EXISTS (SELECT 1 FROM placement_consent c WHERE c.student_id = st.id AND c.withdrawn_at IS NULL AND c.valid_until >= (now() AT TIME ZONE 'Asia/Kolkata')::date)`

/** The approved equal-terms list: "MS Excel" → "Spreadsheet" (§6.8 I). */
export async function canonical(db: Db, skill: string) {
  const t = skill.trim()
  const r = (await db.query(`SELECT skill FROM skill_term WHERE term = lower($1)`, [t])).rows[0]
  return (r?.skill as string | undefined) ?? t
}

/**
 * Recalculates an opening's matches (§6.8 F4, K): every active student of its
 * programmes with consent. Students without consent are dropped from the list.
 */
export async function computeMatches(db: Db, openingId: string) {
  const o = (await db.query(`SELECT id, programme_ids FROM job_opening WHERE id = $1`, [openingId])).rows[0]
  const needs = (await db.query(`SELECT skill, weight, must, min_level FROM job_skill WHERE opening_id = $1 ORDER BY weight DESC, skill`, [openingId])).rows as Need[]
  const students = (
    await db.query(`SELECT st.id FROM student st WHERE st.status = 'active' AND (cardinality($1::uuid[]) = 0 OR st.programme_id = ANY($1)) AND ${CONSENTED}`, [o.programme_ids])
  ).rows.map((r) => r.id as string)
  // Only skills are read for the matcher.
  const skills = (await db.query(`SELECT student_id, skill, level, evidence FROM student_skill WHERE student_id = ANY($1)`, [students])).rows
  const byStudent = new Map<string, Has[]>()
  for (const s of skills) byStudent.set(s.student_id, [...(byStudent.get(s.student_id) ?? []), { skill: s.skill, level: s.level, evidence: s.evidence }])
  await db.query(`UPDATE placement_match SET active = false, version = version + 1 WHERE opening_id = $1 AND active AND NOT (student_id = ANY($2))`, [openingId, students])
  for (const id of students) {
    const m = match(needs, byStudent.get(id) ?? [])
    await db.query(
      `INSERT INTO placement_match (opening_id, student_id, score, must_ok, details, explanation, formula, active) VALUES ($1, $2, $3, $4, $5, $6, $7, true)
       ON CONFLICT (opening_id, student_id) DO UPDATE SET score = EXCLUDED.score, must_ok = EXCLUDED.must_ok, details = EXCLUDED.details, explanation = EXCLUDED.explanation,
         formula = EXCLUDED.formula, active = true, version = placement_match.version + 1`,
      [openingId, id, m.score, m.must_ok, JSON.stringify({ lines: m.lines, missing_must: m.missing_must, to_improve: m.to_improve, summary: m.summary }), m.explanation, FORMULA],
    )
  }
  return students.length
}

/** Fields an employer may ask for are the form's fields. These are refused, with the reason (§6.8 I). */
export const FORBIDDEN_FIELDS: Record<string, string> = {
  photo: 'a photo',
  age: 'age',
  date_of_birth: 'age',
  gender: 'gender',
  religion: 'religion',
  caste: 'caste',
  marital_status: 'marital status',
  family_income: 'family income',
  disability: 'disability',
  address: 'home address',
}
