-- Campus Admin (PRD §6.5): room bookings and service requests.

-- A booking blocks its room until 15 minutes after it ends, for cleaning
-- (§6.5 G). The exclusion constraint is the final word: two people booking
-- the same hall in the same second cannot both succeed (§6.5 I).
CREATE TABLE room_booking (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  room_id uuid NOT NULL REFERENCES room(id),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  blocked_until timestamptz NOT NULL,
  attendees integer NOT NULL CHECK (attendees BETWEEN 1 AND 2000),
  purpose text NOT NULL CHECK (length(purpose) BETWEEN 5 AND 200),
  -- requested: waits for the campus administrator (halls). at_risk: the timetable moved onto it.
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'confirmed', 'at_risk', 'rejected', 'cancelled')),
  requested_by uuid NOT NULL REFERENCES app_user(id) DEFAULT current_actor(),
  decided_by uuid REFERENCES app_user(id),
  decided_at timestamptz,
  decision_note text CHECK (length(decision_note) <= 300),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  CHECK (ends_at > starts_at AND ends_at - starts_at <= interval '12 hours'),
  CHECK (blocked_until = ends_at + interval '15 minutes'),
  CONSTRAINT booking_no_overlap EXCLUDE USING gist (
    organization_id WITH =, room_id WITH =, tstzrange(starts_at, blocked_until) WITH &&
  ) WHERE (status IN ('requested', 'confirmed', 'at_risk'))
);
CALL make_tenant_table('room_booking');
CREATE INDEX room_booking_day ON room_booking (organization_id, starts_at);

-- The people who fix things. They are not users: the administrator records their progress.
CREATE TABLE technician (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  full_name text NOT NULL CHECK (length(full_name) BETWEEN 2 AND 120),
  trade text NOT NULL CHECK (trade IN ('electrical', 'plumbing', 'it_av', 'carpentry', 'cleaning', 'general')),
  available boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor()
);
CALL make_tenant_table('technician');

CREATE TABLE service_request (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  request_no text NOT NULL,
  category text NOT NULL CHECK (category IN ('electrical', 'plumbing', 'it_av', 'furniture', 'cleaning', 'painting', 'other')),
  room_id uuid REFERENCES room(id),
  location text NOT NULL CHECK (length(location) BETWEEN 2 AND 120),
  description text NOT NULL CHECK (length(description) BETWEEN 5 AND 1000),
  photo_key text,
  priority text NOT NULL CHECK (priority IN ('critical', 'high', 'normal', 'low')),
  priority_reason text NOT NULL,
  -- A critical word was found: the emergency number was shown at once.
  emergency boolean NOT NULL DEFAULT false,
  respond_by timestamptz NOT NULL,
  resolve_by timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'assigned', 'in_progress', 'resolved', 'closed', 'reopened')),
  technician_id uuid REFERENCES technician(id),
  first_response_at timestamptz,
  resolved_at timestamptz,
  requested_by uuid NOT NULL REFERENCES app_user(id) DEFAULT current_actor(),
  -- Others who reported the same problem and joined this request.
  also_reported_by uuid[] NOT NULL DEFAULT '{}',
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (organization_id, request_no)
);
CALL make_tenant_table('service_request');
CREATE INDEX service_request_open ON service_request (organization_id, status, room_id, category);

-- Every change, in order. A reopened request keeps its first history (§6.5 AC3).
CREATE TABLE request_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  request_id uuid NOT NULL REFERENCES service_request(id),
  kind text NOT NULL CHECK (kind IN ('received', 'assigned', 'in_progress', 'resolved', 'confirmed', 'reopened', 'joined', 'priority', 'note')),
  note text CHECK (length(note) <= 1000),
  from_status text,
  to_status text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor()
);
CALL make_tenant_table('request_event');
CREATE INDEX request_event_request ON request_event (request_id, created_at);
