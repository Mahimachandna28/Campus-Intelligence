-- Fee structures (PRD §3.2, §6.4). Amounts are integer paise.
-- Accounts prepare a structure; the finance head approves it. Once approved,
-- its heads and instalments cannot change: a new structure replaces it.
CREATE TABLE fee_structure (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  programme_id uuid NOT NULL REFERENCES programme(id),
  intake_id uuid NOT NULL REFERENCES intake(id),
  name text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'retired')),
  source text,
  approved_by uuid REFERENCES app_user(id),
  approved_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  CHECK (status <> 'approved' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)),
  -- Two-person rule, enforced by the database too.
  CHECK (approved_by IS NULL OR approved_by <> created_by)
);
CALL make_tenant_table('fee_structure');
-- Accounts use one approved structure per programme and intake.
CREATE UNIQUE INDEX fee_structure_one_approved ON fee_structure (organization_id, programme_id, intake_id) WHERE status = 'approved';

CREATE TABLE fee_head (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  fee_structure_id uuid NOT NULL REFERENCES fee_structure(id),
  code text NOT NULL CHECK (code ~ '^[a-z_]{2,30}$'),                   -- e.g. tuition
  name text NOT NULL,
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  -- A refundable deposit is a separate balance, not income (PRD §6.4 G).
  refundable boolean NOT NULL DEFAULT false,
  position integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (fee_structure_id, code)
);
CALL make_tenant_table('fee_head');
GRANT DELETE ON fee_head TO campus_app;   -- only while the structure is a draft (trigger below)

CREATE TABLE instalment_rule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  fee_structure_id uuid NOT NULL REFERENCES fee_structure(id),
  seq integer NOT NULL CHECK (seq BETWEEN 1 AND 24),
  percent numeric(5,2) NOT NULL CHECK (percent > 0 AND percent <= 100),
  due_kind text NOT NULL CHECK (due_kind IN ('at_admission', 'on_date')),
  due_on date,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (fee_structure_id, seq),
  CHECK ((due_kind = 'on_date') = (due_on IS NOT NULL))
);
CALL make_tenant_table('instalment_rule');
GRANT DELETE ON instalment_rule TO campus_app;

-- Heads and instalments of an approved structure are frozen.
CREATE FUNCTION fee_structure_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s text;
BEGIN
  SELECT status INTO s FROM fee_structure WHERE id = coalesce(NEW.fee_structure_id, OLD.fee_structure_id);
  IF s <> 'draft' THEN
    RAISE EXCEPTION 'fee structure is % and cannot change', s USING ERRCODE = 'check_violation';
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER frozen BEFORE INSERT OR UPDATE OR DELETE ON fee_head FOR EACH ROW EXECUTE FUNCTION fee_structure_frozen();
CREATE TRIGGER frozen BEFORE INSERT OR UPDATE OR DELETE ON instalment_rule FOR EACH ROW EXECUTE FUNCTION fee_structure_frozen();
