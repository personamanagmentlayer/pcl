-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - SQLite Organisations
-- Migration: 007_organizations.sql
-- Schema version: 6 -> 7 (recorded in PRAGMA user_version, last statement below)
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Applied by `SQLiteBackend.connect()` to a database at user_version 6, in the
-- same IMMEDIATE transaction as any migration before it (ADR-079).
--
-- An organisation owns every artefact name scoped `@<name>/…`: the first
-- artefact created under it claims it, every later one needs a member. The
-- primary key on `name` is what makes a claim atomic: of two concurrent
-- `INSERT … ON CONFLICT(name) DO NOTHING`, one inserts.
--
-- `members` is a JSON array of principal ids (ADR-059), never empty.
-- `created_at`, `updated_at` are ISO-8601 UTC, written by the backend.

CREATE TABLE organizations (
    name TEXT PRIMARY KEY,
    members TEXT NOT NULL CHECK (json_valid(members) AND json_type(members) = 'array' AND json_array_length(members) > 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

PRAGMA user_version = 7;
