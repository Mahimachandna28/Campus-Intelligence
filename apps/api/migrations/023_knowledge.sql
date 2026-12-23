-- Campus Knowledge (PRD §6.6): approved policies, their passages, and questions.

CREATE TABLE policy_document (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9-]{2,30}$'),
  title text NOT NULL CHECK (length(title) BETWEEN 3 AND 160),
  -- The office that owns the rule and answers questions about it.
  owner_office text NOT NULL CHECK (length(owner_office) BETWEEN 3 AND 80),
  contact text NOT NULL CHECK (length(contact) BETWEEN 3 AND 160),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (organization_id, code)
);
CALL make_tenant_table('policy_document');

CREATE TABLE policy_version (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  document_id uuid NOT NULL REFERENCES policy_document(id),
  number integer NOT NULL CHECK (number > 0),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'withdrawn')),
  -- Who may read it: checked before search, so a student never learns a staff policy exists (§6.6 G).
  audience text[] NOT NULL CHECK (cardinality(audience) >= 1 AND audience <@ ARRAY['student', 'guardian', 'staff']::text[]),
  valid_from date,
  valid_to date,
  source_name text CHECK (length(source_name) <= 160),
  approved_by uuid REFERENCES app_user(id),
  approved_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (document_id, number),
  CHECK (status <> 'approved' OR valid_from IS NOT NULL),
  CHECK (valid_to IS NULL OR valid_to >= valid_from),
  -- No two approved versions of one policy apply on the same day (§6.6 E).
  CONSTRAINT policy_one_valid EXCLUDE USING gist (document_id WITH =, daterange(valid_from, valid_to, '[]') WITH &&) WHERE (status = 'approved')
);
CALL make_tenant_table('policy_version');

-- A passage is one numbered section: what search finds and what an answer cites.
CREATE TABLE policy_passage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  version_id uuid NOT NULL REFERENCES policy_version(id),
  seq integer NOT NULL,
  section text NOT NULL CHECK (length(section) BETWEEN 1 AND 20),
  heading text NOT NULL CHECK (length(heading) BETWEEN 1 AND 200),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 6000),
  audience text[] NOT NULL,
  words tsvector GENERATED ALWAYS AS (setweight(to_tsvector('english', heading), 'A') || setweight(to_tsvector('english', body), 'B')) STORED,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (version_id, seq)
);
CALL make_tenant_table('policy_passage');
CREATE INDEX policy_passage_words ON policy_passage USING gin (words);

-- Questions are stored without the asker's name (§6.6 H): only their role.
CREATE TABLE policy_question (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  question text NOT NULL CHECK (length(question) BETWEEN 3 AND 500),
  asker_role text NOT NULL CHECK (asker_role IN ('student', 'guardian', 'staff')),
  -- answered: written from passages and checked. search_only: the model was not used. not_found. fixed_contact: safety.
  outcome text NOT NULL CHECK (outcome IN ('answered', 'search_only', 'not_found', 'fixed_contact')),
  -- Exactly the passages the model was shown, in order: the log T-14 reads.
  passage_ids uuid[] NOT NULL DEFAULT '{}',
  answer jsonb,
  ai_call_id uuid REFERENCES ai_call(id),
  helpful boolean,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Not who asked: set to the system user by the route, never the person.
  created_by uuid REFERENCES app_user(id),
  updated_by uuid REFERENCES app_user(id)
);
CALL make_tenant_table('policy_question');
CREATE INDEX policy_question_open ON policy_question (organization_id, outcome, created_at);

-- Feedback must not record who asked either: no touch trigger here, the route sets updated_at.
DROP TRIGGER touch ON policy_question;
