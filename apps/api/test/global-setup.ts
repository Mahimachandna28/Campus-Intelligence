// Fresh schema and demo data before the test run.
export default async function setup() {
  process.env.DATABASE_URL ??= 'postgres://campus:campus@localhost:5432/campus_test'
  const { ownerPool } = await import('../src/db/pool.js')
  await ownerPool.query(`DO $$ DECLARE r record; BEGIN
    FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
      EXECUTE format('DROP TABLE IF EXISTS %I CASCADE', r.tablename);
    END LOOP;
    DROP FUNCTION IF EXISTS current_org, current_actor, touch_row, auth_find_user, auth_session, fee_structure_frozen, next_number, allocation_within_payment, meeting_frozen_guard CASCADE;
    DROP PROCEDURE IF EXISTS make_tenant_table;
  END $$`)
  const { migrate } = await import('../src/db/migrate.js')
  const { seed } = await import('../src/db/seed.js')
  await migrate(() => {})
  // The app role is created without a login by the migration; tests sign in with a known password.
  await ownerPool.query(`ALTER ROLE campus_app LOGIN PASSWORD 'campus_app'`)
  await seed()
  await ownerPool.end()
}
