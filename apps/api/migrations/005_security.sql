-- Application role, least-privilege grants and row-level security. PRD §11.2, §15.1.
-- The API connects as campus_app. It owns nothing, cannot bypass RLS, and gets
-- only the privileges listed here. New tables get no access until granted.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'campus_app') THEN
    CREATE ROLE campus_app NOLOGIN NOBYPASSRLS;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO campus_app;
GRANT SELECT ON organization TO campus_app;
GRANT SELECT, INSERT, UPDATE ON app_user TO campus_app;
GRANT SELECT, INSERT ON audit_event TO campus_app;           -- no UPDATE, no DELETE
GRANT SELECT, INSERT, UPDATE ON user_session TO campus_app;
GRANT SELECT, INSERT ON login_attempt TO campus_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON idempotency_key TO campus_app;
GRANT SELECT, INSERT ON outbox_event TO campus_app;
GRANT UPDATE (published_at) ON outbox_event TO campus_app;
GRANT SELECT, INSERT, UPDATE ON job TO campus_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO campus_app;

-- Every tenant table: rows are visible and writable only for the current organization.
ALTER TABLE organization ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant ON organization USING (id = current_org());

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['app_user', 'audit_event', 'user_session', 'idempotency_key', 'outbox_event', 'job'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON %I USING (organization_id = current_org()) WITH CHECK (organization_id = current_org())', t);
  END LOOP;
END $$;

-- Two narrow look-ups that must work before the tenant is known.
-- SECURITY DEFINER lets them read across tenants, and they return only what sign-in needs.
CREATE FUNCTION auth_find_user(p_email citext)
RETURNS TABLE (id uuid, organization_id uuid, full_name text, roles text[], status text, valid_until timestamptz, password_hash text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT u.id, u.organization_id, u.full_name, u.roles, u.status, u.valid_until, u.password_hash
  FROM app_user u JOIN organization o ON o.id = u.organization_id
  WHERE u.email = p_email AND o.status = 'active'
$$;

CREATE FUNCTION auth_session(p_token_hash bytea)
RETURNS TABLE (session_id uuid, user_id uuid, organization_id uuid, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.id, s.user_id, s.organization_id, s.expires_at
  FROM user_session s
  JOIN app_user u ON u.id = s.user_id
  JOIN organization o ON o.id = s.organization_id
  WHERE s.token_hash = p_token_hash
    AND s.revoked_at IS NULL
    AND s.expires_at > now()
    AND u.status = 'active'
    AND (u.valid_until IS NULL OR u.valid_until > now())
    AND o.status = 'active'
$$;

REVOKE ALL ON FUNCTION auth_find_user(citext), auth_session(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_find_user(citext), auth_session(bytea) TO campus_app;
