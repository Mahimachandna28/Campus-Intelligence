-- Payment gateway sandbox (P1): online payment of an instalment from the guardian portal.

-- An order for one instalment, created before the guardian is sent to the gateway.
CREATE TABLE gateway_order (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  application_id uuid NOT NULL REFERENCES application(id),
  instalment_id uuid NOT NULL REFERENCES fee_plan_instalment(id),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  -- amount_mismatch: the gateway reported another amount; the payment waits in the accounts queue.
  status text NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'paid', 'failed', 'amount_mismatch')),
  gateway_reference text CHECK (length(gateway_reference) <= 60),
  payment_id uuid REFERENCES payment(id),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor()
);
CALL make_tenant_table('gateway_order');
-- One open order per instalment: two tabs cannot pay twice.
CREATE UNIQUE INDEX gateway_order_open ON gateway_order (instalment_id) WHERE status = 'created';

-- Every verified event, once: an event ID already processed is ignored (PRD §15.1).
CREATE TABLE gateway_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  event_id text NOT NULL CHECK (event_id ~ '^evt_[A-Za-z0-9]{8,40}$'),
  type text NOT NULL,
  order_id uuid REFERENCES gateway_order(id),
  outcome text NOT NULL CHECK (outcome IN ('receipted', 'failed', 'amount_mismatch', 'ignored')),
  payload jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (event_id)
);
CALL make_tenant_table('gateway_event');
