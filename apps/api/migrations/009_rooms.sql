-- Rooms and laboratories (PRD §6.2 E, §6.5). Lab 2: 30 seats, computers.
CREATE TABLE room (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  code text NOT NULL CHECK (code ~ '^[A-Za-z0-9 -]{1,30}$'),
  name text NOT NULL,
  type text NOT NULL CHECK (type IN ('classroom', 'laboratory', 'hall', 'auditorium', 'office')),
  capacity integer NOT NULL CHECK (capacity > 0 AND capacity <= 2000),
  equipment text[] NOT NULL DEFAULT '{}',
  building text,
  bookable boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'out_of_service', 'retired')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (organization_id, code)
);
CALL make_tenant_table('room');
