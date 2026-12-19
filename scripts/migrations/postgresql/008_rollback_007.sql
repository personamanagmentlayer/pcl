-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - PostgreSQL Rollback Script
-- Migration: 008_rollback_007.sql
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Rolls back 007_accounts_and_yank.sql: back to schema version 5. Every
-- account and session is lost — the HTTP server then knows no one, and every
-- artefact an account owned keeps that owner id, which no new account can
-- receive — and every yank is withdrawn: yanked versions become installable
-- again.
--
-- ═══════════════════════════════════════════════════════════════════════════════

DROP TABLE IF EXISTS sessions;
DROP TABLE IF EXISTS accounts;

ALTER TABLE versions
    DROP CONSTRAINT IF EXISTS versions_yank_reason,
    DROP CONSTRAINT IF EXISTS versions_yank_dated,
    DROP COLUMN IF EXISTS yanked_at,
    DROP COLUMN IF EXISTS yank_reason,
    DROP COLUMN IF EXISTS yanked;

UPDATE pcl_schema_version SET version = 5 WHERE version = 7;
