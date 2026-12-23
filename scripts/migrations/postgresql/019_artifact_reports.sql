-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - PostgreSQL Abuse Reports
-- Migration: 019_artifact_reports.sql
-- Schema version: 17 -> 19 (recorded in pcl_schema_version, read by
-- `PostgreSQLBackend.connect()`, which refuses any other version)
-- Requires: 017_package_manifest.sql. Rolled back by 020_rollback_019.sql.
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Applied by hand, in one transaction (psql --single-transaction -f …): the
-- backend does not migrate a PostgreSQL database itself. Version 18 is the
-- number of the rollback script of 017, never a schema; the schema goes 17 -> 19.
--
-- An abuse report on an artefact (`src/registry/reports.ts`): filed by a
-- principal that may read the artefact and holds no write grant on it, read
-- by the administrators, resolved by them. It changes nothing about the
-- artefact.
--
-- `artifact_id` is TEXT with no foreign key: a report outlives its
-- artefact's purge — what was reported about a purged artefact is still the
-- moderation record.
--
-- `reporter` is personal data: NULL once the report has been resolved for 180
-- days, and once its account is deleted — set by the backend, never hashed.
--
-- One open report per reporter, artefact and version (a NULL version is the
-- artefact as a whole): decided by the partial unique index below, so two
-- concurrent filings cannot both succeed. The daily quota is counted in the
-- filing's transaction under a transaction-scoped advisory lock keyed on the
-- reporter, so two filings by one reporter are serialised.

CREATE TABLE artifact_reports (
    id UUID PRIMARY KEY,
    artifact_id TEXT NOT NULL,
    version TEXT CHECK (version IS NULL OR version <> ''),
    reporter TEXT,
    -- Bounds are the backend's (`reportReasonProblem`, UTF-16 units): a
    -- char_length CHECK would count code points and disagree on astral text.
    reason TEXT NOT NULL CHECK (reason <> ''),
    filed_at TIMESTAMP WITH TIME ZONE NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
    resolved_by TEXT,
    resolved_at TIMESTAMP WITH TIME ZONE,
    resolution TEXT,
    CONSTRAINT artifact_reports_resolution_dated CHECK ((status = 'resolved') = (resolved_at IS NOT NULL)),
    CONSTRAINT artifact_reports_open_unresolved CHECK (status = 'resolved' OR (resolved_by IS NULL AND resolution IS NULL))
);

CREATE UNIQUE INDEX idx_artifact_reports_open
    ON artifact_reports (reporter, artifact_id, COALESCE(version, ''))
    WHERE status = 'open' AND reporter IS NOT NULL;

CREATE INDEX idx_artifact_reports_reporter ON artifact_reports (reporter, filed_at);
CREATE INDEX idx_artifact_reports_artifact ON artifact_reports (artifact_id, filed_at DESC);
CREATE INDEX idx_artifact_reports_status ON artifact_reports (status, filed_at DESC);
CREATE INDEX idx_artifact_reports_resolved ON artifact_reports (resolved_at) WHERE reporter IS NOT NULL;

UPDATE pcl_schema_version SET version = 19 WHERE version = 17;

COMMENT ON TABLE artifact_reports IS 'Abuse reports on artefacts; reporter is personal data, nulled 180 days after resolution';
