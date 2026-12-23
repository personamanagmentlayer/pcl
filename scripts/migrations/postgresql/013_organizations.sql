-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - PostgreSQL Organisations
-- Migration: 013_organizations.sql
-- Schema version: 11 -> 13 (recorded in pcl_schema_version, read by
-- `PostgreSQLBackend.connect()`, which refuses any other version)
-- Requires: 011_audit_trail.sql. Rolled back by 014_rollback_013.sql.
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Applied by hand, in one transaction (psql --single-transaction -f …): the
-- backend does not migrate a PostgreSQL database itself. Version 12 is the
-- number of the rollback script of 011, never a schema; the schema goes 11 -> 13.
--
-- Organisations (ADR-079). An organisation owns every artefact name scoped
-- `@<name>/…`: the first artefact created under it claims it, every later one
-- needs a member. The primary key on `name` is what makes a claim atomic: of
-- two concurrent `INSERT … ON CONFLICT (name) DO NOTHING`, one inserts.
-- `members` holds principal ids (ADR-059) and is never empty.

CREATE TABLE organizations (
    name TEXT PRIMARY KEY CHECK (name ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
    members TEXT[] NOT NULL CHECK (cardinality(members) > 0),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL
);

UPDATE pcl_schema_version SET version = 13 WHERE version = 11;

COMMENT ON TABLE organizations IS 'Owners of scoped artefact names (ADR-079)';
