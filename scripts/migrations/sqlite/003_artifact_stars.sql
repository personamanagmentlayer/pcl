-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - SQLite Stars and Counters
-- Migration: 003_artifact_stars.sql
-- Schema version: 2 -> 3 (recorded in PRAGMA user_version, last statement below)
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Applied by `SQLiteBackend.connect()` to a database at user_version 2, in the
-- same IMMEDIATE transaction as any migration before it (ADR-056).
--
-- Stars: one row per (artefact, principal) — starring twice is one star, and
-- `artifacts.stars` is kept equal to the number of rows by the backend, in the
-- same transaction. A purge removes the rows (ON DELETE CASCADE).
--
-- Counters: `trigger_artifacts_updated_at` (001) rewrote `updated_at` on every
-- UPDATE, so counting a view looked like changing the artefact. Every write
-- path of the backend sets `updated_at` itself, so the trigger is dropped and a
-- counter increment leaves `updated_at` alone, as on every other backend.

CREATE TABLE artifact_stars (
    artifact_id TEXT NOT NULL,
    principal TEXT NOT NULL,

    PRIMARY KEY (artifact_id, principal),
    FOREIGN KEY (artifact_id) REFERENCES artifacts(id) ON DELETE CASCADE
);

DROP TRIGGER IF EXISTS trigger_artifacts_updated_at;

PRAGMA user_version = 3;
