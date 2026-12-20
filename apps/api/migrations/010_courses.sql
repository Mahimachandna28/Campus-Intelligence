-- Courses in a programme term (PRD §6.2 E). Database lab: 2 hours together, laboratory.
CREATE TABLE course (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  programme_id uuid NOT NULL REFERENCES programme(id),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9-]{2,20}$'),
  name text NOT NULL,
  term integer NOT NULL CHECK (term BETWEEN 1 AND 12),
  hours_per_week integer NOT NULL CHECK (hours_per_week BETWEEN 1 AND 20),
  -- Hours that must be consecutive, e.g. a 2-hour lab block.
  block_hours integer NOT NULL DEFAULT 1 CHECK (block_hours BETWEEN 1 AND 4),
  room_type text NOT NULL CHECK (room_type IN ('classroom', 'laboratory', 'hall', 'auditorium')),
  equipment text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (organization_id, code),
  CHECK (hours_per_week % block_hours = 0)
);
CALL make_tenant_table('course');
