-- Programmes and intakes (PRD §2.1, §6.1). DCA January 2027 is one intake.
CREATE TABLE programme (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9-]{2,20}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 3 AND 160),
  department text NOT NULL,
  duration_months integer NOT NULL CHECK (duration_months BETWEEN 1 AND 72),
  min_age integer CHECK (min_age BETWEEN 10 AND 60),
  max_age integer CHECK (max_age BETWEEN 10 AND 80),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (organization_id, code),
  CHECK (min_age IS NULL OR max_age IS NULL OR min_age <= max_age)
);
CALL make_tenant_table('programme');

CREATE TABLE intake (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  programme_id uuid NOT NULL REFERENCES programme(id),
  code text NOT NULL CHECK (code ~ '^\d{4}-(0[1-9]|1[0-2])$'),   -- e.g. 2027-01
  starts_on date NOT NULL,
  applications_open_on date NOT NULL,
  applications_close_on date NOT NULL,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'open', 'closed')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (organization_id, programme_id, code),
  CHECK (applications_open_on <= applications_close_on)
);
CALL make_tenant_table('intake');
