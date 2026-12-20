-- One call sets up a new business table the same way every time:
-- row-level security by organization, grants for the app role (never DELETE:
-- records are corrected, not removed) and the updated_at/updated_by trigger.
CREATE PROCEDURE make_tenant_table(t regclass) LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('CREATE POLICY tenant ON %s USING (organization_id = current_org()) WITH CHECK (organization_id = current_org())', t);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %s TO campus_app', t);
  EXECUTE format('CREATE TRIGGER touch BEFORE UPDATE ON %s FOR EACH ROW EXECUTE FUNCTION touch_row()', t);
END $$;
