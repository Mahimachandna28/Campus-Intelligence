-- Weekly time slots (PRD §5.1: 5 days, 6 slots). Slots on one day may not overlap.
CREATE TABLE time_slot (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  day smallint NOT NULL CHECK (day BETWEEN 1 AND 7),              -- 1 = Monday
  starts_at time NOT NULL,
  ends_at time NOT NULL,
  label text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  CHECK (starts_at < ends_at),
  -- The database itself refuses overlapping slots on the same day.
  EXCLUDE USING gist (
    organization_id WITH =,
    day WITH =,
    int4range(extract(epoch FROM starts_at)::int, extract(epoch FROM ends_at)::int) WITH &&
  )
);
CALL make_tenant_table('time_slot');
