-- pgvector powers semantic search. Fail with an actionable message when the
-- Postgres server doesn't ship it, instead of a cryptic "type vector does not exist".
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
    RAISE EXCEPTION 'The pgvector extension is not available on this PostgreSQL server. Use a Postgres image that bundles pgvector (for example pgvector/pgvector:pg18, or a pgvector template on Railway) and redeploy.';
  END IF;
END $$;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS vector;
