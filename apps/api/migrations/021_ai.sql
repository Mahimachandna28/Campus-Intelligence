-- Every model call (PRD §13.3): task, model, prompt version, tokens, cost,
-- time taken, the result of the checks, and what the person then decided.
CREATE TABLE ai_call (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  task text NOT NULL CHECK (task ~ '^[a-z-]{3,40}$'),
  prompt_version integer NOT NULL,
  model text,
  object_type text,
  object_id uuid,
  -- ok: passed the schema and business checks. The others hand the work to a person.
  status text NOT NULL CHECK (status IN ('ok', 'invalid', 'check_failed', 'refused', 'timeout', 'error', 'off')),
  problems jsonb,
  input_tokens integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  cost_paise numeric(12, 4) NOT NULL DEFAULT 0,
  latency_ms integer NOT NULL DEFAULT 0,
  attempts integer NOT NULL DEFAULT 1,
  -- The person's decision on the suggestion.
  review text CHECK (review IN ('accepted', 'edited', 'rejected')),
  reviewed_by uuid REFERENCES app_user(id),
  reviewed_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor()
);
CALL make_tenant_table('ai_call');
CREATE INDEX ai_call_day ON ai_call (organization_id, created_at);
CREATE INDEX ai_call_object ON ai_call (object_id);

-- The Reply Sorter files a guardian's reply with an office; staff can move it with one click.
ALTER TABLE conversation
  ADD COLUMN office_reason text CHECK (length(office_reason) <= 200),
  ADD COLUMN sorted_by text NOT NULL DEFAULT 'rule' CHECK (sorted_by IN ('rule', 'ai', 'staff'));
