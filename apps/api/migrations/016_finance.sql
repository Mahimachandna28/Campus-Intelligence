-- Campus Finance (PRD §6.4, §11): bank statements become payments; a payment
-- is connected to instalments by allocations; each connection gives a receipt.
-- Money records are never deleted. A wrong match is undone by a reversal
-- entry, and both stay visible.

CREATE TABLE bank_account (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  bank text NOT NULL,
  account_last4 text NOT NULL CHECK (account_last4 ~ '^\d{4}$'),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (organization_id, name)
);
CALL make_tenant_table('bank_account');

-- One import of a statement file. The file itself is not kept: its lines are.
CREATE TABLE bank_statement (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  bank_account_id uuid NOT NULL REFERENCES bank_account(id),
  file_name text,
  file_sha256 text NOT NULL,
  opening_paise bigint NOT NULL,
  closing_paise bigint NOT NULL,
  credits_paise bigint NOT NULL,
  debits_paise bigint NOT NULL,
  lines integer NOT NULL,
  new_lines integer NOT NULL,
  known_lines integer NOT NULL,
  debit_lines integer NOT NULL,
  matched integer NOT NULL,
  queued integer NOT NULL,
  formula text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  -- Opening + credits − debits = closing, or nothing is imported (§6.4 I).
  CHECK (opening_paise + credits_paise - debits_paise = closing_paise)
);
CALL make_tenant_table('bank_statement');

-- Money that arrived. Every payment is in exactly one state (§7.1):
-- queued (needs a person), receipted, not_fee, returned (cheque bounced or reversed by the bank).
CREATE TABLE payment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  bank_account_id uuid NOT NULL REFERENCES bank_account(id),
  bank_reference text NOT NULL CHECK (length(bank_reference) BETWEEN 1 AND 60),
  statement_id uuid REFERENCES bank_statement(id),
  value_date date NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  narration text CHECK (length(narration) <= 200),
  payer_name text,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'receipted', 'not_fee', 'returned')),
  status_changed_at timestamptz NOT NULL DEFAULT now(),
  best_score integer CHECK (best_score BETWEEN 0 AND 100),
  best_application_id uuid REFERENCES application(id),
  formula text,
  not_fee_reason text,
  notes jsonb NOT NULL DEFAULT '[]',
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  -- The same line in a second file is the same payment (§12.4).
  UNIQUE (organization_id, bank_account_id, bank_reference)
);
CALL make_tenant_table('payment');
CREATE INDEX payment_queue ON payment (organization_id, status, value_date);

-- Part of a payment, for one instalment or (with no instalment) kept as the
-- student's credit. A reversal is a new row with the opposite amount.
CREATE TABLE payment_allocation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  payment_id uuid NOT NULL REFERENCES payment(id),
  application_id uuid NOT NULL REFERENCES application(id),
  instalment_id uuid REFERENCES fee_plan_instalment(id),
  amount_paise bigint NOT NULL,
  reverses_id uuid UNIQUE REFERENCES payment_allocation(id),
  how text NOT NULL CHECK (how IN ('rule', 'person', 'reversal')),
  score integer CHECK (score BETWEEN 0 AND 100),
  reasons jsonb,
  formula text,
  note text CHECK (length(note) <= 500),
  approved_by uuid NOT NULL REFERENCES app_user(id) DEFAULT current_actor(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  -- An entry is positive; only a reversal is negative, and it names what it reverses.
  CHECK ((reverses_id IS NULL AND amount_paise > 0 AND how <> 'reversal') OR (reverses_id IS NOT NULL AND amount_paise < 0 AND how = 'reversal'))
);
CALL make_tenant_table('payment_allocation');
-- Append-only: the app can add entries but never change or remove one.
REVOKE UPDATE ON payment_allocation FROM campus_app;
CREATE INDEX payment_allocation_payment ON payment_allocation (payment_id);
CREATE INDEX payment_allocation_application ON payment_allocation (application_id);

-- The sum of allocations can never be more than the payment (§6.4 G).
CREATE FUNCTION allocation_within_payment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  total bigint;
  paid bigint;
BEGIN
  SELECT amount_paise INTO paid FROM payment WHERE id = NEW.payment_id;
  SELECT coalesce(sum(amount_paise), 0) INTO total FROM payment_allocation WHERE payment_id = NEW.payment_id;
  IF total > paid THEN
    RAISE EXCEPTION 'allocations (% paise) are more than the payment (% paise)', total, paid USING ERRCODE = 'check_violation', CONSTRAINT = 'allocation_within_payment';
  END IF;
  IF total < 0 THEN
    RAISE EXCEPTION 'more reversed than allocated' USING ERRCODE = 'check_violation', CONSTRAINT = 'allocation_within_payment';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER allocation_within_payment AFTER INSERT ON payment_allocation
  FOR EACH ROW EXECUTE FUNCTION allocation_within_payment();

-- One receipt per payment and student. A reversal cancels it; it is never removed.
CREATE TABLE receipt (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  receipt_no text NOT NULL,
  year integer NOT NULL,
  payment_id uuid NOT NULL REFERENCES payment(id),
  application_id uuid NOT NULL REFERENCES application(id),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  status text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'cancelled')),
  cancelled_reason text,
  issued_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (organization_id, receipt_no),
  CHECK (receipt_no ~ '^RCT-\d{4}-\d{4,}$')
);
CALL make_tenant_table('receipt');
CREATE UNIQUE INDEX receipt_one_issued ON receipt (payment_id, application_id) WHERE status = 'issued';

-- Refunds, waivers and reversals wait for the finance head (§6.4 C, CI-S13).
-- Two people: whoever asks can never be the one who approves.
CREATE TABLE finance_request (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  kind text NOT NULL CHECK (kind IN ('refund', 'waiver', 'reversal')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  application_id uuid REFERENCES application(id),
  payment_id uuid REFERENCES payment(id),
  instalment_id uuid REFERENCES fee_plan_instalment(id),
  amount_paise bigint CHECK (amount_paise > 0),
  reason text NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
  route text CHECK (route IN ('original', 'bank_transfer')),
  reversal_kind text CHECK (reversal_kind IN ('wrong_match', 'returned')),
  decided_by uuid REFERENCES app_user(id),
  decided_at timestamptz,
  decision_note text CHECK (length(decision_note) <= 500),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  CHECK (decided_by IS NULL OR decided_by <> created_by),
  CHECK (kind <> 'refund' OR (application_id IS NOT NULL AND amount_paise IS NOT NULL AND route IS NOT NULL)),
  CHECK (kind <> 'waiver' OR (instalment_id IS NOT NULL AND amount_paise IS NOT NULL)),
  CHECK (kind <> 'reversal' OR (payment_id IS NOT NULL AND reversal_kind IS NOT NULL))
);
CALL make_tenant_table('finance_request');
CREATE UNIQUE INDEX finance_request_one_reversal ON finance_request (payment_id) WHERE kind = 'reversal' AND status = 'pending';

-- An approved waiver lowers what is payable, and says so (§6.4 C).
ALTER TABLE fee_plan ADD COLUMN waived_paise bigint NOT NULL DEFAULT 0 CHECK (waived_paise >= 0);
ALTER TABLE fee_plan DROP CONSTRAINT fee_plan_check;
ALTER TABLE fee_plan ADD CONSTRAINT fee_plan_payable CHECK (payable_paise = total_paise - scholarship_paise - waived_paise);
