-- Who did or saw what. Append-only for the application role. PRD §11.1, §15.1.
CREATE TABLE audit_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor_id uuid NOT NULL,
  action text NOT NULL CHECK (action ~ '^[a-z_]+\.[a-z_]+$'),
  object_type text NOT NULL,
  object_id uuid,
  before jsonb,
  after jsonb,
  request_id text NOT NULL
);
CREATE INDEX audit_event_org_time ON audit_event (organization_id, occurred_at DESC);
CREATE INDEX audit_event_object ON audit_event (object_type, object_id);
