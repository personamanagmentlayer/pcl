-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - SQLite Object Access
-- Migration: 002_object_access.sql
-- Schema version: 1 -> 2 (recorded in PRAGMA user_version, last statement below)
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Applied by `SQLiteBackend.connect()` to a database at user_version 1 (after
-- 001 on a new database), in the same IMMEDIATE transaction as any migration
-- before it.
--
-- Object-level access (ADR-059): an artefact's owner is the column
-- `artifacts.access_owner`, its editors and viewers rows of `access_grants`.
-- An artefact with no owner is unowned (written before ADR-059): it carries no
-- grants either, and only an administrator may change it.
--
-- Versions are recorded by `RegistryManager` when a version is published, and
-- by no one else: the trigger 001 created snapshotted the outgoing version on
-- every version change — drafts included — which no other backend did, so the
-- same history differed by backend.

ALTER TABLE artifacts ADD COLUMN access_owner TEXT;

CREATE TABLE access_grants (
    artifact_id TEXT NOT NULL,
    principal TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('editor', 'viewer')),

    -- One role per principal per artefact.
    PRIMARY KEY (artifact_id, principal),
    FOREIGN KEY (artifact_id) REFERENCES artifacts(id) ON DELETE CASCADE
);

CREATE INDEX idx_access_grants_principal ON access_grants(principal);
CREATE INDEX idx_artifacts_access_owner ON artifacts(access_owner);

DROP TRIGGER IF EXISTS trigger_artifacts_version_snapshot;

-- The view is rebuilt so `a.*` carries `access_owner`, with the editors and
-- viewers as JSON arrays in grant order.
DROP VIEW IF EXISTS artifacts_full;
CREATE VIEW artifacts_full AS
SELECT
    a.*,
    (SELECT json_group_array(tag ORDER BY rowid) FROM tags WHERE artifact_id = a.id) AS tags,
    (SELECT json_group_array(skill ORDER BY rowid) FROM skills WHERE artifact_id = a.id) AS skills,
    (SELECT json_group_array(keyword ORDER BY rowid) FROM keywords WHERE artifact_id = a.id) AS keywords,
    (SELECT json_group_array(principal ORDER BY rowid) FROM access_grants WHERE artifact_id = a.id AND role = 'editor') AS editors,
    (SELECT json_group_array(principal ORDER BY rowid) FROM access_grants WHERE artifact_id = a.id AND role = 'viewer') AS viewers
FROM artifacts a;

PRAGMA user_version = 2;
