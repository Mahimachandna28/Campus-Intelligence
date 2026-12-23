-- ParentConnect (PRD §6.3, CI-M3). Who may hear what about which student, by
-- which channel and in which language. Default is no message: a guardian
-- receives a topic only with a verified link and a consent row that says yes.

CREATE TABLE guardian (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  user_id uuid REFERENCES app_user(id),
  full_name text NOT NULL CHECK (length(full_name) BETWEEN 2 AND 120),
  email citext,
  mobile text,
  email_verified boolean NOT NULL DEFAULT false,
  language text NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'hi')),
  -- "Wrong number reported": one click stops every message to this contact.
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'blocked')),
  blocked_reason text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor()
);
CALL make_tenant_table('guardian');
CREATE UNIQUE INDEX guardian_user ON guardian (user_id) WHERE user_id IS NOT NULL;

-- A guardian of a student (through the student's application, so the link exists from admission on).
CREATE TABLE guardian_link (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  application_id uuid NOT NULL REFERENCES application(id),
  guardian_id uuid NOT NULL REFERENCES guardian(id),
  relation text NOT NULL CHECK (relation IN ('father', 'mother', 'guardian', 'other')),
  status text NOT NULL DEFAULT 'unverified' CHECK (status IN ('unverified', 'verified', 'revoked')),
  verified_by uuid REFERENCES app_user(id),
  verified_at timestamptz,
  -- After the 18th birthday guardian access pauses until the student says what to share (§6.3 G).
  adult_share boolean NOT NULL DEFAULT false,
  -- Recorded instructions, e.g. for separated parents. The system never guesses.
  instructions text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (application_id, guardian_id)
);
CALL make_tenant_table('guardian_link');

-- Consent history: one row per change, never updated (§6.3 L).
CREATE TABLE guardian_consent (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  link_id uuid NOT NULL REFERENCES guardian_link(id),
  topic text NOT NULL CHECK (topic IN ('timetable', 'fees', 'attendance', 'general')),
  granted boolean NOT NULL,
  source text NOT NULL CHECK (source IN ('guardian', 'office', 'admission_form')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor()
);
ALTER TABLE guardian_consent ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant ON guardian_consent USING (organization_id = current_org()) WITH CHECK (organization_id = current_org());
GRANT SELECT, INSERT ON guardian_consent TO campus_app;
CREATE INDEX guardian_consent_latest ON guardian_consent (link_id, topic, id DESC);

-- Approved, versioned texts (§6.3 K). Placeholders look like {student}.
CREATE TABLE notice_template (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9-]{2,30}$'),
  template_version integer NOT NULL DEFAULT 1,
  language text NOT NULL CHECK (language IN ('en', 'hi')),
  topic text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'retired')),
  approved_by uuid REFERENCES app_user(id),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (organization_id, code, template_version, language)
);
CALL make_tenant_table('notice_template');

CREATE TABLE notice (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  topic text NOT NULL,
  template_code text NOT NULL,
  template_version integer NOT NULL,
  urgency text NOT NULL DEFAULT 'normal' CHECK (urgency IN ('normal', 'urgent')),
  title text NOT NULL,
  -- Who it is about: sections or applications; and the values for the placeholders.
  audience jsonb NOT NULL,
  vars jsonb NOT NULL DEFAULT '{}',
  source text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'needs_approval', 'sending', 'sent', 'cancelled')),
  counts jsonb NOT NULL DEFAULT '{}',
  sent_by uuid REFERENCES app_user(id),
  sent_at timestamptz,
  approved_by uuid REFERENCES app_user(id),
  approved_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  CHECK (approved_by IS NULL OR approved_by <> sent_by)
);
CALL make_tenant_table('notice');

CREATE TABLE delivery (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  notice_id uuid NOT NULL REFERENCES notice(id),
  link_id uuid REFERENCES guardian_link(id),
  guardian_id uuid REFERENCES guardian(id),
  application_id uuid NOT NULL REFERENCES application(id),
  channel text NOT NULL CHECK (channel IN ('email', 'portal')),
  language text NOT NULL,
  status text NOT NULL CHECK (status IN ('queued', 'sent', 'delayed', 'failed', 'held_for_summary',
                                         'skipped_consent', 'skipped_unverified', 'skipped_blocked', 'skipped_no_contact', 'skipped_adult')),
  reason text,
  to_masked text,
  subject text,
  body text,
  attempts integer NOT NULL DEFAULT 0,
  send_after timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor()
);
CALL make_tenant_table('delivery');
CREATE INDEX delivery_notice ON delivery (notice_id);
CREATE INDEX delivery_guardian ON delivery (guardian_id, created_at);

-- A reply becomes a conversation, assigned to an office with a due time (§6.3 F7).
CREATE TABLE conversation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  guardian_id uuid REFERENCES guardian(id),
  application_id uuid REFERENCES application(id),
  notice_id uuid REFERENCES notice(id),
  kind text NOT NULL DEFAULT 'reply' CHECK (kind IN ('reply', 'verify_contact')),
  subject text NOT NULL,
  office text NOT NULL,
  due_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor()
);
CALL make_tenant_table('conversation');

CREATE TABLE conversation_message (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  conversation_id uuid NOT NULL REFERENCES conversation(id),
  from_guardian boolean NOT NULL,
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  version integer NOT NULL DEFAULT 1
);
CALL make_tenant_table('conversation_message');
