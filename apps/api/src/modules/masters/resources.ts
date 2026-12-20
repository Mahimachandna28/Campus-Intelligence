import { z } from 'zod'
import type { FieldProblem } from '../../lib/errors.js'
import type { MasterSpec } from './spec.js'

// Master data for the case study (PRD §5.1): DCA January 2027, sections A and
// B, Lab 1 and Lab 2, a seminar hall, an auditorium, teachers, courses, slots.

const AUDIT = ['version', 'created_at', 'updated_at'] as const
const id = z.string().uuid()
const code = z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,20}$/, 'use 2 to 20 letters, digits or hyphens')
const day = z.coerce.number().int().min(1).max(7)
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:00)?$/, 'use HH:MM, e.g. 09:00')
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD')
const equipment = z.array(z.string().trim().min(1).max(40)).max(20)

const ROOM_TYPES = ['classroom', 'laboratory', 'hall', 'auditorium', 'office'] as const

const toMinutes = (t: unknown) => {
  const [h, m] = String(t).split(':').map(Number)
  return h * 60 + m
}
const beforeEnd = (from: string, to: string) => (b: Record<string, unknown>): FieldProblem[] =>
  b[from] !== undefined && b[to] !== undefined && toMinutes(b[from]) >= toMinutes(b[to]) ? [{ name: to, problem: `must be after ${from}` }] : []

const programmeLookup = { from: ['programme_code'], sql: 'SELECT id FROM programme WHERE code = $1', label: 'programme' } as const

export const programmes: MasterSpec = {
  path: 'programmes',
  table: 'programme',
  object: 'programme',
  label: 'Programmes',
  columns: ['id', 'code', 'name', 'department', 'duration_months', 'min_age', 'max_age', 'status', ...AUDIT],
  create: z.object({
    code,
    name: z.string().trim().min(3).max(160),
    department: z.string().trim().min(2).max(80),
    duration_months: z.number().int().min(1).max(72),
    min_age: z.number().int().min(10).max(60).nullable().optional(),
    max_age: z.number().int().min(10).max(80).nullable().optional(),
    status: z.enum(['active', 'retired']).optional(),
  }),
  fixed: ['code'],
  check: (b) => (b.min_age != null && b.max_age != null && Number(b.min_age) > Number(b.max_age) ? [{ name: 'max_age', problem: 'must not be below the minimum age' }] : []),
  filters: { status: z.enum(['active', 'retired']).optional(), department: z.string().max(80).optional() },
  search: ['code', 'name'],
  sort: 'code',
  read: 'masters.read',
  manage: 'masters.manage',
  csv: {
    columns: ['code', 'name', 'department', 'duration_months', 'min_age', 'max_age'],
    types: { duration_months: 'int', min_age: 'int', max_age: 'int' },
    example: { code: 'DCA', name: 'Diploma in Computer Applications', department: 'Computer Applications', duration_months: '12', min_age: '17', max_age: '' },
  },
}

export const intakes: MasterSpec = {
  path: 'intakes',
  table: 'intake',
  object: 'intake',
  label: 'Intakes',
  columns: ['id', 'programme_id', 'code', 'starts_on', 'applications_open_on', 'applications_close_on', 'status', ...AUDIT],
  create: z.object({
    programme_id: id,
    code: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'use YYYY-MM, e.g. 2027-01'),
    starts_on: date,
    applications_open_on: date,
    applications_close_on: date,
    status: z.enum(['planned', 'open', 'closed']).optional(),
  }),
  fixed: ['programme_id', 'code'],
  check: (b) => [
    ...(b.applications_open_on && b.applications_close_on && String(b.applications_open_on) > String(b.applications_close_on)
      ? [{ name: 'applications_close_on', problem: 'must not be before applications open' }]
      : []),
    ...(b.applications_close_on && b.starts_on && String(b.applications_close_on) > String(b.starts_on)
      ? [{ name: 'starts_on', problem: 'must not be before applications close' }]
      : []),
  ],
  refs: { programme_id: 'programme' },
  filters: { programme_id: id.optional(), status: z.enum(['planned', 'open', 'closed']).optional() },
  sort: 'code',
  read: 'masters.read',
  manage: 'masters.manage',
  csv: {
    columns: ['programme_code', 'code', 'starts_on', 'applications_open_on', 'applications_close_on'],
    lookups: { programme_id: programmeLookup },
    example: { programme_code: 'DCA', code: '2027-01', starts_on: '2027-01-04', applications_open_on: '2026-10-01', applications_close_on: '2026-12-20' },
  },
}

export const sections: MasterSpec = {
  path: 'sections',
  table: 'section',
  object: 'section',
  label: 'Sections',
  columns: ['id', 'intake_id', 'code', 'capacity', 'status', ...AUDIT],
  create: z.object({
    intake_id: id,
    code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{1,20}$/, 'use letters, digits or hyphens'),
    capacity: z.number().int().min(1).max(500),
    status: z.enum(['active', 'closed']).optional(),
  }),
  fixed: ['intake_id'],
  refs: { intake_id: 'intake' },
  filters: { intake_id: id.optional(), status: z.enum(['active', 'closed']).optional() },
  sort: 'code',
  read: 'masters.read',
  manage: 'masters.manage',
  csv: {
    columns: ['programme_code', 'intake_code', 'code', 'capacity'],
    types: { capacity: 'int' },
    lookups: {
      intake_id: {
        from: ['programme_code', 'intake_code'],
        sql: 'SELECT i.id FROM intake i JOIN programme p ON p.id = i.programme_id WHERE p.code = $1 AND i.code = $2',
        label: 'intake',
      },
    },
    example: { programme_code: 'DCA', intake_code: '2027-01', code: 'DCA-B', capacity: '40' },
  },
}

export const rooms: MasterSpec = {
  path: 'rooms',
  table: 'room',
  object: 'room',
  label: 'Rooms',
  columns: ['id', 'code', 'name', 'type', 'capacity', 'equipment', 'building', 'bookable', 'status', ...AUDIT],
  create: z.object({
    code: z.string().trim().regex(/^[A-Za-z0-9 -]{1,30}$/, 'use letters, digits, spaces or hyphens'),
    name: z.string().trim().min(2).max(120),
    type: z.enum(ROOM_TYPES),
    capacity: z.number().int().min(1).max(2000),
    equipment: equipment.optional(),
    building: z.string().trim().max(80).nullable().optional(),
    bookable: z.boolean().optional(),
    status: z.enum(['active', 'out_of_service', 'retired']).optional(),
  }),
  fixed: ['code'],
  filters: { type: z.enum(ROOM_TYPES).optional(), status: z.enum(['active', 'out_of_service', 'retired']).optional() },
  search: ['code', 'name', 'building'],
  sort: 'code',
  read: 'masters.read',
  manage: 'masters.manage',
  csv: {
    columns: ['code', 'name', 'type', 'capacity', 'equipment', 'building', 'bookable'],
    types: { capacity: 'int', equipment: 'list', bookable: 'bool' },
    example: { code: 'LAB-2', name: 'Lab 2', type: 'laboratory', capacity: '30', equipment: 'computers;projector', building: 'Main block', bookable: 'yes' },
  },
}

export const courses: MasterSpec = {
  path: 'courses',
  table: 'course',
  object: 'course',
  label: 'Courses',
  columns: ['id', 'programme_id', 'code', 'name', 'term', 'hours_per_week', 'block_hours', 'room_type', 'equipment', 'status', ...AUDIT],
  create: z.object({
    programme_id: id,
    code,
    name: z.string().trim().min(2).max(160),
    term: z.number().int().min(1).max(12),
    hours_per_week: z.number().int().min(1).max(20),
    block_hours: z.number().int().min(1).max(4).optional(),
    room_type: z.enum(['classroom', 'laboratory', 'hall', 'auditorium']),
    equipment: equipment.optional(),
    status: z.enum(['active', 'retired']).optional(),
  }),
  fixed: ['programme_id', 'code'],
  // A 2-hour lab block needs an even number of weekly hours.
  check: (b) =>
    b.hours_per_week !== undefined && Number(b.hours_per_week) % Number(b.block_hours ?? 1) !== 0
      ? [{ name: 'hours_per_week', problem: `must be a multiple of the ${b.block_hours}-hour block` }]
      : [],
  refs: { programme_id: 'programme' },
  filters: { programme_id: id.optional(), term: z.coerce.number().int().optional(), room_type: z.string().max(20).optional() },
  search: ['code', 'name'],
  sort: 'code',
  read: 'masters.read',
  manage: 'masters.manage',
  csv: {
    columns: ['programme_code', 'code', 'name', 'term', 'hours_per_week', 'block_hours', 'room_type', 'equipment'],
    types: { term: 'int', hours_per_week: 'int', block_hours: 'int', equipment: 'list' },
    lookups: { programme_id: programmeLookup },
    example: { programme_code: 'DCA', code: 'DCA-DBL', name: 'Database lab', term: '1', hours_per_week: '2', block_hours: '2', room_type: 'laboratory', equipment: 'computers' },
  },
}

export const teachers: MasterSpec = {
  path: 'teachers',
  table: 'teacher',
  object: 'teacher',
  label: 'Teachers',
  columns: ['id', 'user_id', 'full_name', 'department', 'weekly_limit_h', 'other_duties_h', 'status', ...AUDIT],
  create: z.object({
    user_id: id.nullable().optional(),
    full_name: z.string().trim().min(2).max(120),
    department: z.string().trim().min(2).max(80),
    weekly_limit_h: z.number().int().min(1).max(40),
    other_duties_h: z.number().int().min(0).max(20).optional(),
    status: z.enum(['active', 'on_leave', 'left']).optional(),
  }),
  refs: { user_id: 'app_user' },
  filters: { department: z.string().max(80).optional(), status: z.enum(['active', 'on_leave', 'left']).optional() },
  search: ['full_name', 'department'],
  sort: 'lower(full_name)',
  read: 'masters.read',
  manage: 'masters.manage',
  csv: {
    columns: ['full_name', 'department', 'weekly_limit_h', 'other_duties_h', 'user_email'],
    types: { weekly_limit_h: 'int', other_duties_h: 'int' },
    lookups: { user_id: { from: ['user_email'], sql: 'SELECT id FROM app_user WHERE email = $1', label: 'user' } },
    example: { full_name: 'Prof. S. Kulkarni', department: 'Computer Applications', weekly_limit_h: '18', other_duties_h: '0', user_email: '' },
  },
}

export const qualifications: MasterSpec = {
  path: 'teacher-qualifications',
  table: 'teacher_qualification',
  object: 'teacher_qualification',
  label: 'Qualifications',
  columns: ['id', 'teacher_id', 'course_id', 'approved_by', 'approved_at', 'status', ...AUDIT],
  create: z.object({ teacher_id: id, course_id: id, status: z.enum(['approved', 'withdrawn']).optional() }),
  fixed: ['teacher_id', 'course_id'],
  refs: { teacher_id: 'teacher', course_id: 'course' },
  // The person who records it is the head of department approving it.
  serverValues: { approved_by: 'current_actor()', approved_at: 'now()' },
  filters: { teacher_id: id.optional(), course_id: id.optional(), status: z.enum(['approved', 'withdrawn']).optional() },
  sort: 'created_at::text',
  read: 'masters.read',
  manage: 'qualification.approve',
}

export const unavailability: MasterSpec = {
  path: 'teacher-unavailability',
  table: 'teacher_unavailability',
  object: 'teacher_unavailability',
  label: 'Unavailable times',
  columns: ['id', 'teacher_id', 'day', 'from_time', 'to_time', 'reason_category', ...AUDIT],
  create: z.object({
    teacher_id: id,
    day,
    from_time: time,
    to_time: time,
    // A category only: medical or personal details are never stored (PRD §6.7 G).
    reason_category: z.enum(['other_duty', 'personal', 'study', 'leave']),
  }),
  fixed: ['teacher_id'],
  check: beforeEnd('from_time', 'to_time'),
  refs: { teacher_id: 'teacher' },
  filters: { teacher_id: id.optional(), day: day.optional() },
  sort: `day::text || ' ' || from_time::text`,
  read: 'masters.read',
  manage: 'masters.manage',
}

export const timeSlots: MasterSpec = {
  path: 'time-slots',
  table: 'time_slot',
  object: 'time_slot',
  label: 'Time slots',
  columns: ['id', 'day', 'starts_at', 'ends_at', 'label', ...AUDIT],
  create: z.object({ day, starts_at: time, ends_at: time, label: z.string().trim().max(40).nullable().optional() }),
  check: beforeEnd('starts_at', 'ends_at'),
  filters: { day: day.optional() },
  sort: `day::text || ' ' || starts_at::text`,
  read: 'masters.read',
  manage: 'masters.manage',
  csv: {
    columns: ['day', 'starts_at', 'ends_at', 'label'],
    types: { day: 'int' },
    example: { day: '1', starts_at: '09:00', ends_at: '10:00', label: 'Period 1' },
  },
}

export const MASTERS = [programmes, intakes, sections, rooms, courses, teachers, qualifications, unavailability, timeSlots]
