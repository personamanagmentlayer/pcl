-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - SQLite Package Manifest
-- Migration: 008_package_manifest.sql
-- Schema version: 7 -> 8 (recorded in PRAGMA user_version, last statement below)
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Applied by `SQLiteBackend.connect()` to a database at user_version 7, in the
-- same IMMEDIATE transaction as any migration before it (ADR-077).
--
-- An artefact's head, and each version recorded of it, may carry the
-- dependency manifest it declares: a JSON object with `dependencies` and/or
-- `peerDependencies`, each a map of artefact name to version range, validated
-- by the backend on every write and every read (`src/registry/manifest.ts`).
-- The version's column is written once, when the version is recorded, and
-- never changed (ADR-077 C1). NULL is no manifest: a version recorded before
-- this migration reads without one — unknown, never an invented empty set.
--
-- The column is stored, not searched: no index, no full-text table.

ALTER TABLE artifacts ADD COLUMN manifest TEXT;
ALTER TABLE versions ADD COLUMN manifest TEXT;

-- The view is rebuilt so `a.*` carries `manifest`, as 005 rebuilt it for
-- `files`, rather than relying on when SQLite expands `*`.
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

PRAGMA user_version = 8;
