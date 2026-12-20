-- Eligibility and scholarship rules (PRD §6.1 G): rules differ by state,
-- university and council, so they are approved settings with a source and a
-- date, never code. Two approved versions of one rule may not overlap in time.
CREATE TABLE eligibility_rule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  programme_id uuid NOT NULL REFERENCES programme(id),
  kind text NOT NULL CHECK (kind IN ('min_class_12_percent', 'min_age', 'max_age')),
  value numeric(6,2) NOT NULL,
  source text NOT NULL CHECK (length(source) BETWEEN 3 AND 300),
  valid_from date NOT NULL,
  valid_to date,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'withdrawn')),
  approved_by uuid REFERENCES app_user(id),
  approved_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  CHECK (valid_to IS NULL OR valid_from <= valid_to),
  CHECK (kind <> 'min_class_12_percent' OR value BETWEEN 0 AND 100),
  EXCLUDE USING gist (
    organization_id WITH =, programme_id WITH =, kind WITH =,
    daterange(valid_from, valid_to, '[]') WITH &&
  ) WHERE (status = 'approved')
);
CALL make_tenant_table('eligibility_rule');

CREATE TABLE scholarship_rule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9-]{2,30}$'),                 -- e.g. MERIT-10
  name text NOT NULL,
  percent numeric(5,2) NOT NULL CHECK (percent > 0 AND percent <= 100),
  applies_to_head text NOT NULL CHECK (applies_to_head ~ '^[a-z_]{2,30}$'), -- e.g. tuition
  programme_id uuid REFERENCES programme(id),                              -- null = every programme
  source text NOT NULL CHECK (length(source) BETWEEN 3 AND 300),
  valid_from date NOT NULL,
  valid_to date,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'withdrawn')),
  approved_by uuid REFERENCES app_user(id),
  approved_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  CHECK (valid_to IS NULL OR valid_from <= valid_to),
  EXCLUDE USING gist (organization_id WITH =, code WITH =, daterange(valid_from, valid_to, '[]') WITH &&) WHERE (status = 'approved')
);
CALL make_tenant_table('scholarship_rule');
