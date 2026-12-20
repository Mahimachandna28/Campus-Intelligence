// How the Setup screen shows and edits each kind of master record. The API
// checks every value again; these only shape the table and the form.

export type Row = Record<string, unknown> & { id: string; version: number }
export type Page<T> = { items: T[]; next_cursor: string | null }

export type Summary = {
  path: string
  label: string
  count: number
  csv: { columns: string[]; example: Record<string, string> } | null
  can_manage: boolean
  approval: { can_approve: boolean } | null
}

export type Field =
  | { key: string; label: string; type: 'text' | 'date' | 'time'; placeholder?: string; optional?: boolean; upper?: boolean }
  | { key: string; label: string; type: 'number'; min?: number; max?: number; optional?: boolean }
  | { key: string; label: string; type: 'select'; options: readonly string[]; optional?: boolean }
  | { key: string; label: string; type: 'list'; placeholder?: string; optional?: boolean }
  | { key: string; label: string; type: 'bool'; optional?: boolean }
  /** A link to another kind, chosen by its label. */
  | { key: string; label: string; type: 'ref'; to: string; optional?: boolean }

export type Column = { key: string; label: string; ref?: string; mono?: boolean; format?: (v: unknown, row: Row) => string }

export const DAYS = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const hhmm = (v: unknown) => String(v ?? '').slice(0, 5)
const list = (v: unknown) => (Array.isArray(v) && v.length ? v.join(', ') : '—')

export type Kind = {
  hue: string
  blurb: string
  columns: Column[]
  form: Field[]
  /** Text shown for a record when another kind links to it. */
  title: (r: Row) => string
}

export const KINDS: Record<string, Kind> = {
  programmes: {
    hue: '#FFB020',
    blurb: 'What the institute teaches, and for how long.',
    title: (r) => `${r.code} · ${r.name}`,
    columns: [
      { key: 'code', label: 'Code', mono: true },
      { key: 'name', label: 'Name' },
      { key: 'department', label: 'Department' },
      { key: 'duration_months', label: 'Months' },
      { key: 'status', label: 'Status' },
    ],
    form: [
      { key: 'code', label: 'Code', type: 'text', placeholder: 'DCA', upper: true },
      { key: 'name', label: 'Name', type: 'text', placeholder: 'Diploma in Computer Applications' },
      { key: 'department', label: 'Department', type: 'text', placeholder: 'Computer Applications' },
      { key: 'duration_months', label: 'Duration (months)', type: 'number', min: 1, max: 72 },
      { key: 'min_age', label: 'Minimum age', type: 'number', min: 10, max: 60, optional: true },
    ],
  },
  intakes: {
    hue: '#3DDBD9',
    blurb: 'When each batch starts and when applications are open.',
    title: (r) => String(r.code),
    columns: [
      { key: 'programme_id', label: 'Programme', ref: 'programmes' },
      { key: 'code', label: 'Intake', mono: true },
      { key: 'starts_on', label: 'Starts' },
      { key: 'applications_close_on', label: 'Applications close' },
      { key: 'status', label: 'Status' },
    ],
    form: [
      { key: 'programme_id', label: 'Programme', type: 'ref', to: 'programmes' },
      { key: 'code', label: 'Intake (YYYY-MM)', type: 'text', placeholder: '2027-01' },
      { key: 'applications_open_on', label: 'Applications open', type: 'date' },
      { key: 'applications_close_on', label: 'Applications close', type: 'date' },
      { key: 'starts_on', label: 'Classes start', type: 'date' },
    ],
  },
  sections: {
    hue: '#7EE081',
    blurb: 'Groups that study together, with their seats.',
    title: (r) => String(r.code),
    columns: [
      { key: 'code', label: 'Section', mono: true },
      { key: 'intake_id', label: 'Intake', ref: 'intakes' },
      { key: 'capacity', label: 'Seats' },
      { key: 'status', label: 'Status' },
    ],
    form: [
      { key: 'intake_id', label: 'Intake', type: 'ref', to: 'intakes' },
      { key: 'code', label: 'Code', type: 'text', placeholder: 'DCA-B', upper: true },
      { key: 'capacity', label: 'Seats', type: 'number', min: 1, max: 500 },
    ],
  },
  rooms: {
    hue: '#FF8A5B',
    blurb: 'Classrooms, laboratories and halls, with seats and equipment.',
    title: (r) => String(r.name),
    columns: [
      { key: 'code', label: 'Code', mono: true },
      { key: 'name', label: 'Name' },
      { key: 'type', label: 'Type' },
      { key: 'capacity', label: 'Seats' },
      { key: 'equipment', label: 'Equipment', format: list },
    ],
    form: [
      { key: 'code', label: 'Code', type: 'text', placeholder: 'LAB-2' },
      { key: 'name', label: 'Name', type: 'text', placeholder: 'Lab 2' },
      { key: 'type', label: 'Type', type: 'select', options: ['classroom', 'laboratory', 'hall', 'auditorium', 'office'] },
      { key: 'capacity', label: 'Seats', type: 'number', min: 1, max: 2000 },
      { key: 'equipment', label: 'Equipment', type: 'list', placeholder: 'computers, projector', optional: true },
      { key: 'building', label: 'Building', type: 'text', optional: true },
    ],
  },
  courses: {
    hue: '#B79CFF',
    blurb: 'What each term needs: weekly hours, block length and room type.',
    title: (r) => `${r.code} · ${r.name}`,
    columns: [
      { key: 'code', label: 'Code', mono: true },
      { key: 'name', label: 'Name' },
      { key: 'term', label: 'Term' },
      { key: 'hours_per_week', label: 'Hours / week', format: (v, r) => (Number(r.block_hours) > 1 ? `${v} (blocks of ${r.block_hours})` : String(v)) },
      { key: 'room_type', label: 'Room' },
    ],
    form: [
      { key: 'programme_id', label: 'Programme', type: 'ref', to: 'programmes' },
      { key: 'code', label: 'Code', type: 'text', placeholder: 'DCA-DBL', upper: true },
      { key: 'name', label: 'Name', type: 'text', placeholder: 'Database laboratory' },
      { key: 'term', label: 'Term', type: 'number', min: 1, max: 12 },
      { key: 'hours_per_week', label: 'Hours a week', type: 'number', min: 1, max: 20 },
      { key: 'block_hours', label: 'Hours together', type: 'number', min: 1, max: 4, optional: true },
      { key: 'room_type', label: 'Room type', type: 'select', options: ['classroom', 'laboratory', 'hall', 'auditorium'] },
    ],
  },
  teachers: {
    hue: '#8EC5FF',
    blurb: 'Who teaches, their weekly limit and other duties.',
    title: (r) => String(r.full_name),
    columns: [
      { key: 'full_name', label: 'Teacher' },
      { key: 'department', label: 'Department' },
      { key: 'weekly_limit_h', label: 'Limit (h)' },
      { key: 'other_duties_h', label: 'Other duties (h)' },
      { key: 'status', label: 'Status' },
    ],
    form: [
      { key: 'full_name', label: 'Full name', type: 'text' },
      { key: 'department', label: 'Department', type: 'text', placeholder: 'Computer Applications' },
      { key: 'weekly_limit_h', label: 'Weekly limit (hours)', type: 'number', min: 1, max: 40 },
      { key: 'other_duties_h', label: 'Other duties (hours)', type: 'number', min: 0, max: 20, optional: true },
    ],
  },
  'teacher-qualifications': {
    hue: '#F78FB3',
    blurb: 'Which teacher may teach which course, approved by the head of department.',
    title: (r) => String(r.id).slice(0, 8),
    columns: [
      { key: 'teacher_id', label: 'Teacher', ref: 'teachers' },
      { key: 'course_id', label: 'Course', ref: 'courses' },
      { key: 'approved_at', label: 'Approved', format: (v) => (v ? new Date(String(v)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—') },
      { key: 'status', label: 'Status' },
    ],
    form: [
      { key: 'teacher_id', label: 'Teacher', type: 'ref', to: 'teachers' },
      { key: 'course_id', label: 'Course', type: 'ref', to: 'courses' },
    ],
  },
  'teacher-unavailability': {
    hue: '#FF5D5D',
    blurb: 'When a teacher cannot teach. A category only, never the reason.',
    title: (r) => String(r.id).slice(0, 8),
    columns: [
      { key: 'teacher_id', label: 'Teacher', ref: 'teachers' },
      { key: 'day', label: 'Day', format: (v) => DAYS[Number(v)] },
      { key: 'from_time', label: 'From', format: hhmm },
      { key: 'to_time', label: 'To', format: hhmm },
      { key: 'reason_category', label: 'Category' },
    ],
    form: [
      { key: 'teacher_id', label: 'Teacher', type: 'ref', to: 'teachers' },
      { key: 'day', label: 'Day (1 = Monday)', type: 'number', min: 1, max: 7 },
      { key: 'from_time', label: 'From', type: 'time' },
      { key: 'to_time', label: 'To', type: 'time' },
      { key: 'reason_category', label: 'Category', type: 'select', options: ['other_duty', 'personal', 'study', 'leave'] },
    ],
  },
  'time-slots': {
    hue: '#FFD166',
    blurb: 'The teaching week: days and periods.',
    title: (r) => `${DAYS[Number(r.day)]} ${hhmm(r.starts_at)}`,
    columns: [
      { key: 'day', label: 'Day', format: (v) => DAYS[Number(v)] },
      { key: 'starts_at', label: 'Starts', format: hhmm },
      { key: 'ends_at', label: 'Ends', format: hhmm },
      { key: 'label', label: 'Label' },
    ],
    form: [
      { key: 'day', label: 'Day (1 = Monday)', type: 'number', min: 1, max: 7 },
      { key: 'starts_at', label: 'Starts', type: 'time' },
      { key: 'ends_at', label: 'Ends', type: 'time' },
      { key: 'label', label: 'Label', type: 'text', optional: true },
    ],
  },
  'eligibility-rules': {
    hue: '#3DDBD9',
    blurb: 'Admission rules with their source and the dates they apply.',
    title: (r) => String(r.kind),
    columns: [
      { key: 'programme_id', label: 'Programme', ref: 'programmes' },
      { key: 'kind', label: 'Rule', format: (v) => String(v).replace(/_/g, ' ') },
      { key: 'value', label: 'Value' },
      { key: 'source', label: 'Source' },
      { key: 'status', label: 'Status' },
    ],
    form: [
      { key: 'programme_id', label: 'Programme', type: 'ref', to: 'programmes' },
      { key: 'kind', label: 'Rule', type: 'select', options: ['min_class_12_percent', 'min_age', 'max_age'] },
      { key: 'value', label: 'Value', type: 'number', min: 0, max: 100 },
      { key: 'source', label: 'Source', type: 'text', placeholder: 'University ordinance 14, clause 3' },
      { key: 'valid_from', label: 'Valid from', type: 'date' },
      { key: 'valid_to', label: 'Valid to', type: 'date', optional: true },
    ],
  },
  'scholarship-rules': {
    hue: '#7EE081',
    blurb: 'Scholarships with their source, percent and dates.',
    title: (r) => String(r.code),
    columns: [
      { key: 'code', label: 'Code', mono: true },
      { key: 'name', label: 'Name' },
      { key: 'percent', label: '%', format: (v, r) => `${v}% of ${r.applies_to_head}` },
      { key: 'source', label: 'Source' },
      { key: 'status', label: 'Status' },
    ],
    form: [
      { key: 'code', label: 'Code', type: 'text', placeholder: 'MERIT-10', upper: true },
      { key: 'name', label: 'Name', type: 'text', placeholder: 'Merit scholarship' },
      { key: 'percent', label: 'Percent', type: 'number', min: 0, max: 100 },
      { key: 'applies_to_head', label: 'Fee head', type: 'text', placeholder: 'tuition' },
      { key: 'source', label: 'Source', type: 'text' },
      { key: 'valid_from', label: 'Valid from', type: 'date' },
    ],
  },
}

export const STATUS_HUE: Record<string, string> = {
  active: '#7EE081',
  approved: '#7EE081',
  open: '#7EE081',
  draft: '#FFB020',
  planned: '#FFB020',
  on_leave: '#FFB020',
  out_of_service: '#FF5D5D',
  withdrawn: '#8F93A3',
  retired: '#8F93A3',
  closed: '#8F93A3',
  left: '#8F93A3',
}
