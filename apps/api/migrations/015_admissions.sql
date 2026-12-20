-- Admissions Desk (PRD §6.1, §11): enquiry → application → documents →
-- eligibility → offer with a seat hold and a fee plan → student.

-- The checklist depends on the programme (§6.1 F3).
ALTER TABLE programme ADD COLUMN required_documents text[] NOT NULL
  DEFAULT '{class_12_marksheet,photo,identity,transfer_certificate}';

-- Readable numbers (APP-2026-0187, STU-27-0034): one counter per name per organization.
CREATE TABLE number_counter (
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  name text NOT NULL,
  value integer NOT NULL DEFAULT 0,
  PRIMARY KEY (organization_id, name)
);
ALTER TABLE number_counter ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant ON number_counter USING (organization_id = current_org()) WITH CHECK (organization_id = current_org());
GRANT SELECT, INSERT, UPDATE ON number_counter TO campus_app;

-- Gaps are allowed (a rolled-back transaction skips a number); repeats are not.
CREATE FUNCTION next_number(counter text) RETURNS integer LANGUAGE sql AS $$
  INSERT INTO number_counter (organization_id, name, value) VALUES (current_org(), counter, 1)
  ON CONFLICT (organization_id, name) DO UPDATE SET value = number_counter.value + 1
  RETURNING value
$$;

CREATE TABLE enquiry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  full_name text NOT NULL CHECK (length(full_name) BETWEEN 2 AND 120),
  mobile text NOT NULL CHECK (mobile ~ '^\+91[6-9]\d{9}$'),
  date_of_birth date,
  programme_id uuid REFERENCES programme(id),
  source text NOT NULL CHECK (source IN ('form', 'phone', 'walk_in')),
  owner_id uuid REFERENCES app_user(id),
  next_contact_on date,
  note text CHECK (length(note) <= 1000),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'converted', 'closed')),
  application_id uuid,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor()
);
CALL make_tenant_table('enquiry');
CREATE INDEX enquiry_mobile ON enquiry (organization_id, mobile);
CREATE INDEX enquiry_name_dob ON enquiry (organization_id, lower(full_name), date_of_birth);

CREATE TABLE application (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  application_no text NOT NULL,
  enquiry_id uuid REFERENCES enquiry(id),
  programme_id uuid NOT NULL REFERENCES programme(id),
  intake_id uuid NOT NULL REFERENCES intake(id),
  full_name text NOT NULL CHECK (length(full_name) BETWEEN 2 AND 120),
  date_of_birth date NOT NULL CHECK (date_of_birth < CURRENT_DATE),
  mobile text NOT NULL CHECK (mobile ~ '^\+91[6-9]\d{9}$'),
  address jsonb NOT NULL,
  class_12_percent numeric(5,2) CHECK (class_12_percent BETWEEN 0 AND 100),
  -- Only the last four digits of an identity number (§6.1 G).
  identity_last4 text CHECK (identity_last4 ~ '^\d{4}$'),
  guardian jsonb,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft', 'submitted', 'in_review', 'eligible', 'not_eligible', 'offered', 'accepted', 'enrolled',
    'rejected', 'withdrawn', 'expired')),
  status_changed_at timestamptz NOT NULL DEFAULT now(),
  channel text NOT NULL DEFAULT 'staff' CHECK (channel IN ('staff', 'public')),
  owner_id uuid REFERENCES app_user(id),
  next_contact_on date,
  -- Each rule with its result, from the last check (§6.1 F6).
  eligibility jsonb,
  recommended_by uuid REFERENCES app_user(id),
  recommended_at timestamptz,
  decision_reason text,
  applicant_token_hash text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (organization_id, application_no),
  -- Finds a repeated application (§6.1 L).
  UNIQUE (organization_id, programme_id, intake_id, mobile, date_of_birth)
);
CALL make_tenant_table('application');
CREATE INDEX application_board ON application (organization_id, status, owner_id);
ALTER TABLE enquiry ADD FOREIGN KEY (application_id) REFERENCES application(id);

CREATE TABLE application_document (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  application_id uuid NOT NULL REFERENCES application(id),
  kind text NOT NULL CHECK (kind ~ '^[a-z0-9_]{2,40}$'),
  file_key text NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  mime text NOT NULL CHECK (mime IN ('application/pdf', 'image/jpeg', 'image/png')),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  original_name text,
  status text NOT NULL DEFAULT 'uploaded' CHECK (status IN ('uploaded', 'verified', 'returned', 'replaced')),
  -- Fields read by a model; never copied without a person (§11).
  suggested jsonb,
  -- Fields the officer typed or confirmed.
  fields jsonb,
  verified_by uuid REFERENCES app_user(id),
  verified_at timestamptz,
  return_reason text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  CHECK (status <> 'returned' OR length(return_reason) >= 5),
  CHECK (status <> 'verified' OR verified_by IS NOT NULL)
);
CALL make_tenant_table('application_document');
-- One current file per kind; replaced ones stay for the history.
CREATE UNIQUE INDEX application_document_current ON application_document (application_id, kind) WHERE status <> 'replaced';

CREATE TABLE seat_hold (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  section_id uuid NOT NULL REFERENCES section(id),
  application_id uuid NOT NULL REFERENCES application(id),
  expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'used', 'expired', 'released')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor()
);
CALL make_tenant_table('seat_hold');
CREATE UNIQUE INDEX seat_hold_one_active ON seat_hold (application_id) WHERE status = 'active';
CREATE INDEX seat_hold_expiry ON seat_hold (expires_at) WHERE status = 'active';
CREATE INDEX seat_hold_section ON seat_hold (section_id) WHERE status = 'active';

-- Created with the offer (§6.1 F8); Campus Finance collects against it.
CREATE TABLE fee_plan (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  application_id uuid NOT NULL REFERENCES application(id),
  fee_structure_id uuid NOT NULL REFERENCES fee_structure(id),
  scholarship_code text,
  total_paise bigint NOT NULL CHECK (total_paise > 0),
  scholarship_paise bigint NOT NULL DEFAULT 0 CHECK (scholarship_paise >= 0),
  payable_paise bigint NOT NULL CHECK (payable_paise > 0),
  refundable_paise bigint NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  CHECK (payable_paise = total_paise - scholarship_paise)
);
CALL make_tenant_table('fee_plan');
CREATE UNIQUE INDEX fee_plan_one_active ON fee_plan (application_id) WHERE status = 'active';

CREATE TABLE fee_plan_instalment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  fee_plan_id uuid NOT NULL REFERENCES fee_plan(id),
  seq integer NOT NULL CHECK (seq >= 1),
  due_on date NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  paid_paise bigint NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (fee_plan_id, seq),
  CHECK (paid_paise BETWEEN 0 AND amount_paise)
);
CALL make_tenant_table('fee_plan_instalment');

-- An application is a request to join; a student is a person who has joined (§11).
CREATE TABLE student (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  student_no text NOT NULL,
  application_id uuid NOT NULL REFERENCES application(id),
  full_name text NOT NULL,
  date_of_birth date NOT NULL,
  programme_id uuid NOT NULL REFERENCES programme(id),
  intake_id uuid NOT NULL REFERENCES intake(id),
  section_id uuid NOT NULL REFERENCES section(id),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'left')),
  enrolled_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (organization_id, student_no),
  UNIQUE (application_id)
);
CALL make_tenant_table('student');
CREATE INDEX student_section ON student (section_id) WHERE status = 'active';

-- One-time codes for the public form (§6.1 E: mobile verified by a code).
-- Only hashes are stored. A verified code yields a short-lived mobile token.
CREATE TABLE mobile_verification (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  mobile text NOT NULL CHECK (mobile ~ '^\+91[6-9]\d{9}$'),
  code_hash text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  token_hash text UNIQUE,
  token_expires_at timestamptz,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor()
);
CALL make_tenant_table('mobile_verification');
CREATE INDEX mobile_verification_recent ON mobile_verification (organization_id, mobile, created_at DESC);
