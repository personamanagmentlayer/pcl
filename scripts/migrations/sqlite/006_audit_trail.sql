-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - SQLite Audit Trail
-- Migration: 006_audit_trail.sql
-- Schema version: 5 -> 6 (recorded in PRAGMA user_version, last statement below)
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Applied by `SQLiteBackend.connect()` to a database at user_version 5, in the
-- same IMMEDIATE transaction as any migration before it (ADR-075).
--
-- 001 created `audit_log` and nothing ever wrote to it. Its shape does not fit
-- what the registry now records, so the table is rebuilt:
--
-- - `user_id` becomes `principal`: the acting principal (ADR-059) is a text
--   id such as `local:ada` or an account id, never a row of a users table;
-- - `outcome` says whether the entry opens a change (`authorized`), closes one
--   (`completed`, `failed`) or records a refusal (`denied`);
-- - `artifact_id` loses its foreign key: an entry about an artefact must
--   outlive the artefact — a purge is exactly what the trail is for — and an
--   artefact id holds no personal data;
-- - `at` is ISO-8601 UTC (`2026-12-19T10:00:00.000Z`), written by the backend,
--   so the order of the text is the order of time and retention is a range.
--
-- Rows already in the 001 table, if a host wrote some, are carried over.

CREATE TABLE audit_trail (
    id TEXT PRIMARY KEY,
    at TEXT NOT NULL,
    principal TEXT NOT NULL,
    action TEXT NOT NULL,
    outcome TEXT NOT NULL CHECK (outcome IN ('authorized', 'completed', 'failed', 'denied')),
    artifact_id TEXT,
    details TEXT NOT NULL,
    ip_address TEXT,
    user_agent TEXT
);

INSERT INTO audit_trail (id, at, principal, action, outcome, artifact_id, details, ip_address, user_agent)
SELECT
    id,
    strftime('%Y-%m-%dT%H:%M:%fZ', created_at),
    COALESCE(user_id, 'unknown'),
    action,
    'completed',
    artifact_id,
    COALESCE(details, '{}'),
    ip_address,
    user_agent
FROM audit_log;

DROP TABLE audit_log;
ALTER TABLE audit_trail RENAME TO audit_log;

CREATE INDEX idx_audit_log_at ON audit_log(at DESC, id DESC);
CREATE INDEX idx_audit_log_artifact ON audit_log(artifact_id, at DESC);
CREATE INDEX idx_audit_log_principal ON audit_log(principal, at DESC);

PRAGMA user_version = 6;
