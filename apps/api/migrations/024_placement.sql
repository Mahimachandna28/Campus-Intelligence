-- Placement Intelligence (PRD §6.8): employers, openings, skills, consent, matches and shortlists.

CREATE TABLE employer (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 160),
  city text NOT NULL CHECK (length(city) BETWEEN 2 AND 80),
  contact_name text NOT NULL CHECK (length(contact_name) BETWEEN 2 AND 120),
  contact_email text NOT NULL CHECK (contact_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  -- New employers need approval before an opening is published (§6.8 F2).
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  approved_by uuid REFERENCES app_user(id),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (organization_id, name)
);
CALL make_tenant_table('employer');

-- The form has no field for photo, age, gender, religion, caste or family income (§6.8 G, I).
CREATE TABLE job_opening (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  employer_id uuid NOT NULL REFERENCES employer(id),
  title text NOT NULL CHECK (length(title) BETWEEN 3 AND 120),
  place text NOT NULL CHECK (length(place) BETWEEN 2 AND 80),
  positions integer NOT NULL CHECK (positions BETWEEN 1 AND 500),
  last_date date NOT NULL,
  pay_min_paise bigint NOT NULL CHECK (pay_min_paise > 0),
  pay_max_paise bigint NOT NULL,
  description text CHECK (length(description) <= 4000),
  programme_ids uuid[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'closed')),
  published_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  CHECK (pay_min_paise <= pay_max_paise)
);
CALL make_tenant_table('job_opening');

CREATE TABLE job_skill (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  opening_id uuid NOT NULL REFERENCES job_opening(id),
  skill text NOT NULL CHECK (length(skill) BETWEEN 1 AND 60),
  weight smallint NOT NULL CHECK (weight BETWEEN 1 AND 5),
  must boolean NOT NULL DEFAULT false,
  min_level smallint NOT NULL DEFAULT 1 CHECK (min_level BETWEEN 1 AND 4),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (opening_id, skill)
);
CALL make_tenant_table('job_skill');

-- "MS Excel" and "Spreadsheet" are one skill, through an approved list of equal terms (§6.8 I).
CREATE TABLE skill_term (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  term text NOT NULL CHECK (term = lower(term) AND length(term) BETWEEN 1 AND 60),
  skill text NOT NULL CHECK (length(skill) BETWEEN 1 AND 60),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (organization_id, term)
);
CALL make_tenant_table('skill_term');

CREATE TABLE student_skill (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  student_id uuid NOT NULL REFERENCES student(id),
  skill text NOT NULL CHECK (length(skill) BETWEEN 1 AND 60),
  level smallint NOT NULL CHECK (level BETWEEN 0 AND 4),
  -- verified: a teacher or a test confirmed it (trust 1.0). self: the student's own statement (0.5).
  evidence text NOT NULL CHECK (evidence IN ('verified', 'self')),
  evidence_note text CHECK (length(evidence_note) <= 200),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (student_id, skill)
);
CALL make_tenant_table('student_skill');

-- Permission for placement use, checked every time (§6.8 E).
CREATE TABLE placement_consent (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  student_id uuid NOT NULL REFERENCES student(id),
  given_at timestamptz NOT NULL DEFAULT now(),
  valid_until date NOT NULL,
  withdrawn_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (student_id)
);
CALL make_tenant_table('placement_consent');

-- Self-declared, optional, and read only for group totals (§6.8 G). The matcher never receives it.
CREATE TABLE placement_profile (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  student_id uuid NOT NULL REFERENCES student(id),
  gender text CHECK (gender IN ('female', 'male', 'other')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (student_id)
);
CALL make_tenant_table('placement_profile');

-- Calculated in the background, with the formula version (§6.8 K). The score sorts and explains; it never rejects.
CREATE TABLE placement_match (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  opening_id uuid NOT NULL REFERENCES job_opening(id),
  student_id uuid NOT NULL REFERENCES student(id),
  score numeric(5, 2) NOT NULL CHECK (score BETWEEN 0 AND 100),
  must_ok boolean NOT NULL,
  details jsonb NOT NULL,
  explanation text NOT NULL,
  formula text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (opening_id, student_id)
);
CALL make_tenant_table('placement_match');

CREATE TABLE job_application (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  opening_id uuid NOT NULL REFERENCES job_opening(id),
  student_id uuid NOT NULL REFERENCES student(id),
  status text NOT NULL DEFAULT 'applied' CHECK (status IN ('applied', 'shortlisted', 'interview', 'offer', 'accepted', 'declined', 'withdrawn')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (opening_id, student_id)
);
CALL make_tenant_table('job_application');

-- Each addition or removal keeps its reason (§6.8 F6, AC3).
CREATE TABLE shortlist_decision (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  opening_id uuid NOT NULL REFERENCES job_opening(id),
  student_id uuid NOT NULL REFERENCES student(id),
  action text NOT NULL CHECK (action IN ('add', 'remove')),
  reason text NOT NULL CHECK (length(reason) BETWEEN 5 AND 300),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor()
);
CALL make_tenant_table('shortlist_decision');

-- What went to an employer, when, and with which fields (§6.8 F7, I).
CREATE TABLE employer_share (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  opening_id uuid NOT NULL REFERENCES job_opening(id),
  fields text[] NOT NULL,
  student_ids uuid[] NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor()
);
CALL make_tenant_table('employer_share');
