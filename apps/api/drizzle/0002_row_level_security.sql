-- Defense in depth for tenant isolation.
--
-- Request handlers run every unit of work inside a transaction that first does:
--   SELECT set_config('app.user_id', '<user id>', true);
--   SET LOCAL ROLE footnote_tenant;
-- The footnote_tenant role can only touch tenant tables (never users/sessions),
-- and row-level security limits it to rows whose user_id equals app.user_id.
-- If app.user_id is missing or empty, every policy evaluates to false, so a bug
-- fails closed (no rows) instead of leaking another user's data.
--
-- The table owner (used by migrations, auth and the background worker) is not
-- subject to these policies; the worker scopes its work by explicit ids.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'footnote_tenant') THEN
    CREATE ROLE footnote_tenant NOLOGIN;
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_auth_members m
    JOIN pg_roles r ON r.oid = m.roleid
    JOIN pg_roles u ON u.oid = m.member
    WHERE r.rolname = 'footnote_tenant' AND u.rolname = current_user
  ) THEN
    EXECUTE format('GRANT footnote_tenant TO %I', current_user);
  END IF;
END $$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO footnote_tenant;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON
  documents, document_versions, document_files, chunks,
  conversations, messages, message_sources, jobs
TO footnote_tenant;
--> statement-breakpoint
GRANT USAGE, SELECT ON SEQUENCE jobs_id_seq TO footnote_tenant;
--> statement-breakpoint
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'documents', 'document_versions', 'document_files', 'chunks',
    'conversations', 'messages', 'message_sources', 'jobs'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO footnote_tenant '
      'USING (user_id = NULLIF(current_setting(''app.user_id'', true), '''')::uuid) '
      'WITH CHECK (user_id = NULLIF(current_setting(''app.user_id'', true), '''')::uuid)',
      t
    );
  END LOOP;
END $$;
