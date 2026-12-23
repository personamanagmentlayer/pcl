-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - PostgreSQL Package Manifest
-- Migration: 017_package_manifest.sql
-- Schema version: 15 -> 17 (recorded in pcl_schema_version, read by
-- `PostgreSQLBackend.connect()`, which refuses any other version)
-- Requires: 015_full_text.sql. Rolled back by 018_rollback_017.sql.
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Applied by hand, in one transaction (psql --single-transaction -f …): the
-- backend does not migrate a PostgreSQL database itself. Version 16 is the
-- number of the rollback script of 015, never a schema; the schema goes 15 -> 17.
--
-- Package manifest (ADR-077): an artefact's head, and each version recorded
-- of it, may carry the dependency manifest it declares — a JSON object with
-- `dependencies` and/or `peerDependencies`, each a map of artefact name to
-- version range. The backend validates it on every write and every read
-- (`src/registry/manifest.ts`); the CHECK below only keeps the column an
-- object. A version's manifest is written once, when the version is recorded,
-- and never changed (ADR-077 C1): `{}` when it declares nothing. NULL on a
-- version means it was recorded before this migration — its manifest is
-- unknown, never an invented empty set.
--
-- Stored, not searched: no index.

ALTER TABLE artifacts
    ADD COLUMN manifest JSONB,
    ADD CONSTRAINT artifacts_manifest_object CHECK (manifest IS NULL OR jsonb_typeof(manifest) = 'object');

ALTER TABLE versions
    ADD COLUMN manifest JSONB,
    ADD CONSTRAINT versions_manifest_object CHECK (manifest IS NULL OR jsonb_typeof(manifest) = 'object');

UPDATE pcl_schema_version SET version = 17 WHERE version = 15;

COMMENT ON COLUMN artifacts.manifest IS 'Dependency manifest the head declares: {dependencies?, peerDependencies?} (ADR-077)';
COMMENT ON COLUMN versions.manifest IS 'Dependency manifest frozen with the version; NULL = recorded before ADR-077 (unknown)';
