-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - PostgreSQL Rollback Script
-- Migration: 020_rollback_019.sql
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Rolls back 019_artifact_reports.sql: back to schema version 17. Every abuse
-- report is lost, open or resolved — export what the moderators still need
-- (`pcl registry report list -f json`) before running it. Nothing else
-- depends on the table. A backend at schema 17 refuses to connect for this
-- version of PCL, so roll back only with the version that ran on 17.
--
-- ═══════════════════════════════════════════════════════════════════════════════

DROP TABLE IF EXISTS artifact_reports;

UPDATE pcl_schema_version SET version = 17 WHERE version = 19;
