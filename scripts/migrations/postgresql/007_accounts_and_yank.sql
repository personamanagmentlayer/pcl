-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - PostgreSQL Accounts and Version Yank
-- Migration: 007_accounts_and_yank.sql
-- Schema version: 5 -> 7 (recorded in pcl_schema_version, read by
-- `PostgreSQLBackend.connect()`, which refuses any other version)
-- Requires: 005_artifact_stars.sql. Rolled back by 008_rollback_007.sql.
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Applied by hand, in one transaction (psql --single-transaction -f …): the
-- backend does not migrate a PostgreSQL database itself. Version 6 is the
-- number of the rollback script of 005, never a schema; the schema goes 5 -> 7.
--
-- Version yank (ADR-065): a recorded version may be withdrawn from new
-- installs without being erased. `yanked_at` is set exactly when `yanked` is,
-- and a version that is not yanked carries no reason. Existing versions read
-- as not yanked.
--
-- Accounts (ADR-065): the HTTP server's accounts live beside the artefacts
-- they own, so a restart keeps an account's id — the principal id on the
-- artefacts' access lists. Ids are principal ids (`user_<ms>_<hex>`), not
-- UUIDs. Usernames and emails are unique without regard to case, decided by
-- the two unique indexes below, whose names the backend maps to the field.
--
-- Sessions: the SHA-256 digest of a refresh token, never the token. Erased
-- with their account (ON DELETE CASCADE).

ALTER TABLE versions
    ADD COLUMN yanked BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN yank_reason TEXT,
    ADD COLUMN yanked_at TIMESTAMP WITH TIME ZONE;

ALTER TABLE versions
    ADD CONSTRAINT versions_yank_dated CHECK (yanked = (yanked_at IS NOT NULL)),
    ADD CONSTRAINT versions_yank_reason CHECK (yanked OR yank_reason IS NULL);

CREATE TABLE accounts (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    email TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    full_name TEXT,
    roles TEXT[] NOT NULL DEFAULT '{}',
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX accounts_username_key ON accounts (lower(username));
CREATE UNIQUE INDEX accounts_email_key ON accounts (lower(email));

CREATE TABLE sessions (
    digest TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL
);

CREATE INDEX idx_sessions_account ON sessions(account_id);

UPDATE pcl_schema_version SET version = 7 WHERE version = 5;

COMMENT ON TABLE accounts IS 'HTTP server accounts; id is the principal id (ADR-065)';
COMMENT ON TABLE sessions IS 'Refresh sessions by token digest, spent once (ADR-065)';
