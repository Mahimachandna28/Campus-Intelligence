-- Sign-in sessions and attempts. PRD §12.2, §15.1.
-- The cookie holds a random token; only its SHA-256 hash is stored.
CREATE TABLE user_session (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id),
  user_id uuid NOT NULL REFERENCES app_user(id),
  token_hash bytea NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  ip inet,
  user_agent text
);
CREATE INDEX user_session_user ON user_session (user_id);

-- Five failures for one email in 15 minutes lock sign-in for 15 minutes.
CREATE TABLE login_attempt (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email citext NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  success boolean NOT NULL,
  ip inet
);
CREATE INDEX login_attempt_email_time ON login_attempt (email, occurred_at DESC);
