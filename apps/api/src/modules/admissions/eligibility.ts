/**
 * Eligibility rules (PRD §6.1 F6, G). Deterministic code over approved rules
 * with a source and dates. It returns each rule with its result; it never
 * rejects anyone. A failed rule is a result that a person must confirm.
 */
export type Rule = { id: string; kind: 'min_class_12_percent' | 'min_age' | 'max_age'; value: number; source: string }
export type Facts = { class_12_percent: number | null; date_of_birth: string; on: string }
export type RuleResult = {
  rule_id: string
  kind: Rule['kind']
  required: number
  actual: number | null
  passed: boolean | null
  source: string
  explanation: string
}

/** Whole years between a birth date and a day, both YYYY-MM-DD. */
export function ageOn(dateOfBirth: string, on: string) {
  const [by, bm, bd] = dateOfBirth.split('-').map(Number)
  const [y, m, d] = on.split('-').map(Number)
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0)
}

export function checkEligibility(rules: Rule[], f: Facts) {
  const age = ageOn(f.date_of_birth, f.on)
  const results: RuleResult[] = rules.map((r) => {
    switch (r.kind) {
      case 'min_class_12_percent': {
        const actual = f.class_12_percent
        if (actual === null) {
          return { rule_id: r.id, kind: r.kind, required: r.value, actual, passed: null, source: r.source, explanation: 'Needs the Class 12 result from a verified mark sheet.' }
        }
        const passed = actual >= r.value
        return { rule_id: r.id, kind: r.kind, required: r.value, actual, passed, source: r.source, explanation: `Class 12: ${actual}%, minimum ${r.value}%.` }
      }
      case 'min_age':
        return { rule_id: r.id, kind: r.kind, required: r.value, actual: age, passed: age >= r.value, source: r.source, explanation: `Age on ${f.on}: ${age}, minimum ${r.value}.` }
      case 'max_age':
        return { rule_id: r.id, kind: r.kind, required: r.value, actual: age, passed: age <= r.value, source: r.source, explanation: `Age on ${f.on}: ${age}, maximum ${r.value}.` }
    }
  })
  const outcome = results.some((r) => r.passed === null) ? 'incomplete' : results.every((r) => r.passed) ? 'eligible' : 'rule_failed'
  return { outcome, results } as const
}
