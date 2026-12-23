-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - PostgreSQL Rollback Script
-- Migration: 016_rollback_015.sql
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Rolls back 015_full_text.sql: back to schema version 13. The search
-- documents and the registry state are lost (the state only records that an
-- external search index needs a reindex: run `pcl registry reindex` after
-- migrating forward again). `idx_artifacts_fts` is recreated exactly as 001
-- defines it. A backend at schema 13 refuses to connect for this version of
-- PCL, so roll back only with the version that ran on 13.
--
-- ═══════════════════════════════════════════════════════════════════════════════

DROP TABLE IF EXISTS registry_state;

DROP INDEX IF EXISTS idx_artifacts_search_document;

ALTER TABLE artifacts DROP COLUMN IF EXISTS search_document;

CREATE INDEX idx_artifacts_fts ON artifacts USING GIN (
    to_tsvector('english',
        COALESCE(name, '') || ' ' ||
        COALESCE(description, '') || ' ' ||
        COALESCE(author, '')
    )
) WHERE deleted = FALSE;

UPDATE pcl_schema_version SET version = 13 WHERE version = 15;
