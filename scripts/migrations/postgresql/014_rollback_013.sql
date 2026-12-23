-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - PostgreSQL Rollback Script
-- Migration: 014_rollback_013.sql
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Rolls back 013_organizations.sql: back to schema version 11. Every
-- organisation and its members are lost; scoped artefacts stay, and the next
-- artefact created under a scope claims it again (ADR-079) — a backend at
-- schema 11 refuses to connect for this version of PCL, so roll back only with
-- the version that ran on 11.
--
-- ═══════════════════════════════════════════════════════════════════════════════

DROP TABLE IF EXISTS organizations;

UPDATE pcl_schema_version SET version = 11 WHERE version = 13;
