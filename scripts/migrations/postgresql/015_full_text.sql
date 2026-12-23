-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - PostgreSQL Full-Text Search and Registry State
-- Migration: 015_full_text.sql
-- Schema version: 13 -> 15 (recorded in pcl_schema_version, read by
-- `PostgreSQLBackend.connect()`, which refuses any other version)
-- Requires: 013_organizations.sql. Rolled back by 016_rollback_015.sql.
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Applied by hand, in one transaction (psql --single-transaction -f …): the
-- backend does not migrate a PostgreSQL database itself. Version 14 is the
-- number of the rollback script of 013, never a schema; the schema goes 13 -> 15.
--
-- Full-text search (ADR-074 D4). `artifacts.search_document` is written by the
-- backend in the same transaction as every write of the artefact — not a
-- generated column, because tags, skills and keywords live in tables of their
-- own — and is NULL for an artefact that is not published and live: drafts and
-- deleted artefacts are in no index and in no ranking (security review of
-- 2026-12-19). Weights: name A, description B, tags/skills/keywords C, source D;
-- text configuration `simple` (no stemming, correct for every language).
--
-- `idx_artifacts_fts` (001) is dropped: it indexed name, description and
-- author in the `english` configuration, nothing queried it, and every write
-- paid for it. The trigram indexes of 001 on name and description stay: they
-- answer `fuzzy` searches (pg_trgm is created by 001).
--
-- Registry state (ADR-074, security review): whether the search engine's
-- index is known to be out of step with the registry. A closed set of keys;
-- `version` moves on every write, so a reindex clears only what it read.

DROP INDEX IF EXISTS idx_artifacts_fts;

ALTER TABLE artifacts ADD COLUMN search_document tsvector;

UPDATE artifacts a SET search_document =
    setweight(to_tsvector('simple', COALESCE(a.name, '')), 'A') ||
    setweight(to_tsvector('simple', COALESCE(a.description, '')), 'B') ||
    setweight(to_tsvector('simple', COALESCE((SELECT string_agg(t.tag, ' ') FROM tags t WHERE t.artifact_id = a.id), '')), 'C') ||
    setweight(to_tsvector('simple', COALESCE((SELECT string_agg(s.skill, ' ') FROM skills s WHERE s.artifact_id = a.id), '')), 'C') ||
    setweight(to_tsvector('simple', COALESCE((SELECT string_agg(k.keyword, ' ') FROM keywords k WHERE k.artifact_id = a.id), '')), 'C') ||
    setweight(to_tsvector('simple', COALESCE(a.source, '')), 'D')
WHERE a.published = TRUE AND a.deleted = FALSE;

CREATE INDEX idx_artifacts_search_document ON artifacts USING GIN (search_document)
    WHERE search_document IS NOT NULL;

CREATE TABLE registry_state (
    key VARCHAR(32) PRIMARY KEY CHECK (key IN ('search_index_stale', 'search_index_missing')),
    value JSONB NOT NULL,
    version BIGINT NOT NULL CHECK (version > 0),
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL
);

UPDATE pcl_schema_version SET version = 15 WHERE version = 13;

COMMENT ON COLUMN artifacts.search_document IS 'Full-text document of a published, live artefact; NULL otherwise (ADR-074)';
COMMENT ON TABLE registry_state IS 'Whether the search index is out of step with the registry (ADR-074)';
