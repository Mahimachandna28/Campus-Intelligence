import { describe, expect, it } from 'vitest'
import { blocker, propose, remaining, total, type LoadTeacher, type OpenGroup } from '../src/modules/workload/load.js'

// PRD §6.7 D: Section B needs two laboratory groups of 2 hours each.
const B = 'sec-b'
const DBL = 'dbl'
const teacher = (id: string, full_name: string, hours: number, other: number, courses: string[]): LoadTeacher => ({
  id,
  full_name,
  status: 'active',
  weekly_limit_h: 18,
  other_duties_h: other,
  exception_h: 0,
  assignments: hours ? [{ group_id: `${id}-g`, section_id: B, course_id: 'other', hours }] : [],
  qualified_course_ids: courses,
})
const neha = teacher('neha', 'Dr. Neha Kulkarni', 14, 2, [DBL, 'dbs'])
const arjun = teacher('arjun', 'Arjun Rao', 14, 0, [DBL, 'oal'])
const leena = teacher('leena', 'Leena D’Souza', 10, 0, ['foc', 'com'])
const group = (code: string): OpenGroup => ({ id: code, code, section_id: B, section: 'DCA-B', course_id: DBL, course_code: 'DCA-DBL', course_name: 'Database laboratory', hours: 2 })

describe('load (PRD §6.7 G)', () => {
  it('total = teaching + other duties; remaining = limit − total', () => {
    expect([total(neha), remaining(neha)]).toEqual([16, 2])
    expect([total(arjun), remaining(arjun)]).toEqual([14, 4])
    expect(total(leena)).toBe(10)
  })

  it('4 more hours for Dr. Kulkarni is LOAD_LIMIT with 20 and 18 (AC1); Leena is NOT_QUALIFIED (AC2)', () => {
    expect(blocker(neha, { course_id: DBL, hours: 4, course_name: 'Database laboratory' })).toMatchObject({ code: 'LOAD_LIMIT', total_after: 20, limit: 18, message: 'Dr. Neha Kulkarni would have 20 hours. The limit is 18.' })
    expect(blocker(neha, { course_id: DBL, hours: 2, course_name: 'Database laboratory' })).toBeNull()
    expect(blocker(leena, { course_id: DBL, hours: 2, course_name: 'Database laboratory' })?.code).toBe('NOT_QUALIFIED')
  })

  it('an approved exception raises the limit', () => {
    expect(blocker({ ...neha, exception_h: 2 }, { course_id: DBL, hours: 4, course_name: 'x' })).toBeNull()
  })
})

describe('proposals', () => {
  it('by the rule both groups go to Arjun: 14 → 16 → 18', () => {
    const p = propose([group('B1'), group('B2')], [neha, arjun, leena], 'rule')
    expect(p.assignments.map((a) => [a.group_id, a.teacher_name, a.load_after])).toEqual([
      ['B1', 'Arjun Rao', 16],
      ['B2', 'Arjun Rao', 18],
    ])
    expect([p.highest, p.lowest]).toEqual([18, 10])
  })

  it('shared: B1 to Dr. Kulkarni and B2 to Arjun Rao; highest 18, lowest 10 (the case study)', () => {
    const p = propose([group('B1'), group('B2')], [neha, arjun, leena], 'share')
    expect(p.assignments.map((a) => [a.group_id, a.teacher_name, a.load_after])).toEqual([
      ['B1', 'Dr. Neha Kulkarni', 18],
      ['B2', 'Arjun Rao', 16],
    ])
    expect([p.highest, p.lowest]).toEqual([18, 10])
  })

  it('names the gap when nobody is qualified, or nobody has hours left', () => {
    const cloud: OpenGroup = { ...group('B'), id: 'cld', course_id: 'cld', course_code: 'DCA-CLD', course_name: 'Cloud Basics' }
    expect(propose([cloud], [neha, arjun], 'rule').unassigned).toEqual([{ group_id: 'cld', code: 'NOBODY_QUALIFIED', message: 'Nobody is qualified for Cloud Basics' }])
    const big = { ...group('B1'), hours: 6 }
    expect(propose([big], [neha, arjun], 'rule').unassigned[0].code).toBe('NO_HOURS_LEFT')
  })

  it('does not change the teachers it was given', () => {
    propose([group('B1')], [neha, arjun], 'rule')
    expect(total(arjun)).toBe(14)
  })
})
