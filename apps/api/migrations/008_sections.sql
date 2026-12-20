-- A section is a group that studies together (PRD §2.1). Section B: 40 seats.
CREATE TABLE section (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  intake_id uuid NOT NULL REFERENCES intake(id),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9-]{1,20}$'),           -- e.g. DCA-B
  capacity integer NOT NULL CHECK (capacity BETWEEN 1 AND 500),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (organization_id, intake_id, code)
);
CALL make_tenant_table('section');
