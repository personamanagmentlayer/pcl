-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - SQLite Abuse Reports
-- Migration: 010_artifact_reports.sql
-- Schema version: 9 -> 10 (recorded in PRAGMA user_version, last statement below)
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Applied by `SQLiteBackend.connect()` to a database at user_version 9, in the
-- same IMMEDIATE transaction as any migration before it.
--
-- An abuse report on an artefact (`src/registry/reports.ts`): filed by a
-- principal that may read the artefact and holds no write grant on it, read
-- by the administrators, resolved by them. It changes nothing about the
-- artefact.
--
-- `artifact_id` has no foreign key: a report outlives its artefact's purge —
-- what was reported about a purged artefact is still the moderation record.
--
-- `reporter` is personal data: NULL once the report has been resolved for 180
-- days, and once its account is deleted — set by the backend, never hashed.
--
-- One open report per reporter, artefact and version (a NULL version is the
-- artefact as a whole): decided by the partial unique index below, so two
-- concurrent filings cannot both succeed. The daily quota is counted in the
-- filing's transaction.
--
-- Dates are ISO-8601 UTC, written by the backend: the order of the text is the
-- order of time.
--
-- Reversal: this repository ships no SQLite rollback files; the backend
-- refuses a database at a newer user_version. To return a database to version
-- 9 by hand, in one transaction (every report is lost):
--   DROP TABLE artifact_reports; PRAGMA user_version = 9;
-- Nothing else depends on this table.

CREATE TABLE artifact_reports (
    id TEXT PRIMARY KEY,
    artifact_id TEXT NOT NULL,
    version TEXT CHECK (version IS NULL OR version <> ''),
    reporter TEXT,
    reason TEXT NOT NULL,
    filed_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
    resolved_by TEXT,
    resolved_at TEXT,
    resolution TEXT,
    CHECK ((status = 'resolved') = (resolved_at IS NOT NULL)),
    CHECK (status = 'resolved' OR (resolved_by IS NULL AND resolution IS NULL))
);

CREATE UNIQUE INDEX idx_artifact_reports_open
    ON artifact_reports(reporter, artifact_id, COALESCE(version, ''))
    WHERE status = 'open' AND reporter IS NOT NULL;

CREATE INDEX idx_artifact_reports_reporter ON artifact_reports(reporter, filed_at);
CREATE INDEX idx_artifact_reports_artifact ON artifact_reports(artifact_id, filed_at DESC);
CREATE INDEX idx_artifact_reports_status ON artifact_reports(status, filed_at DESC);
CREATE INDEX idx_artifact_reports_resolved ON artifact_reports(resolved_at) WHERE reporter IS NOT NULL;

PRAGMA user_version = 10;
