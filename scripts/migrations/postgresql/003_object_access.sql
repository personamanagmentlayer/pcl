-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - PostgreSQL Object Access
-- Migration: 003_object_access.sql
-- Schema version: 3 (recorded in pcl_schema_version, read by
-- `PostgreSQLBackend.connect()`, which refuses any other version)
-- Requires: 001_initial_schema.sql. Rolled back by 004_rollback_003.sql.
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Applied by hand, in one transaction (psql --single-transaction -f …): the
-- backend does not migrate a PostgreSQL database itself.
--
-- Object-level access (ADR-059): an artefact's owner is the column
-- `artifacts.access_owner`, its editors and viewers rows of `access_grants`, in
-- grant order (`ord`). An artefact with no owner is unowned (written before
-- ADR-059): it carries no grants either, and only an administrator may change
-- it.
--
-- Versions are recorded by `RegistryManager` when a version is published, and
-- by no one else: the trigger 001 created snapshotted the outgoing version on
-- every version change — drafts included — which no other backend did.

ALTER TABLE artifacts ADD COLUMN access_owner TEXT;

CREATE TABLE access_grants (
    artifact_id UUID NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    principal TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
    ord BIGINT GENERATED ALWAYS AS IDENTITY,

    -- One role per principal per artefact.
    PRIMARY KEY (artifact_id, principal)
);

CREATE INDEX idx_access_grants_principal ON access_grants(principal);
CREATE INDEX idx_artifacts_access_owner ON artifacts(access_owner);

DROP TRIGGER IF EXISTS trigger_artifacts_version_snapshot ON artifacts;
DROP FUNCTION IF EXISTS manage_artifact_versions();

CREATE TABLE pcl_schema_version (
    version INTEGER NOT NULL
);
INSERT INTO pcl_schema_version (version) VALUES (3);

COMMENT ON COLUMN artifacts.access_owner IS 'Owner principal id (ADR-059); NULL for an unowned artefact';
COMMENT ON TABLE access_grants IS 'Editors and viewers of an artefact (ADR-059)';
COMMENT ON TABLE pcl_schema_version IS 'Registry schema version; the backend runs on exactly one';
