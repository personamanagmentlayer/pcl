-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - SQLite Artifact Files
-- Migration: 005_artifact_files.sql
-- Schema version: 4 -> 5 (recorded in PRAGMA user_version, last statement below)
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Applied by `SQLiteBackend.connect()` to a database at user_version 4, in the
-- same IMMEDIATE transaction as any migration before it (ADR-067 D12).
--
-- An artefact, and each version recorded of it, may carry the pinned tables
-- its source names (`table("./policies/x.json", sha256: "…")`): a JSON array of
-- `{ "path", "text" }` objects, in the order written, validated by the backend
-- on every write and every read (`src/registry/files.ts`). NULL is no files:
-- every artefact and version written before this migration reads without
-- them, never with an invented empty list.
--
-- The column is stored, not searched: no index, no full-text table.

ALTER TABLE artifacts ADD COLUMN files TEXT;
ALTER TABLE versions ADD COLUMN files TEXT;

-- The view is rebuilt so `a.*` carries `files`, as 002 rebuilt it for
-- `access_owner`, rather than relying on when SQLite expands `*`.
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

PRAGMA user_version = 5;
