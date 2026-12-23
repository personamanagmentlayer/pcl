-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - SQLite Full-Text Search and Registry State
-- Migration: 009_full_text.sql
-- Schema version: 8 -> 9 (recorded in PRAGMA user_version, last statement below)
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Applied by `SQLiteBackend.connect()` to a database at user_version 8, in the
-- same IMMEDIATE transaction as any migration before it (ADR-074 D3).
--
-- Two FTS5 tables with their own content, one row per SEARCHABLE artefact
-- (published and not deleted, `isSearchable` in src/registry/search/lexical.ts):
-- `artifact_search` (unicode61, diacritics removed) ranks with bm25();
-- `artifact_search_trigram` answers `fuzzy` searches. Drafts and deleted
-- artefacts never have a row: bm25() reads its statistics over the whole
-- table, so a draft's words must not be in it (security review of
-- 2026-12-19 — a rare word in a draft would shift public scores).
--
-- No trigger keeps them: the backend writes and removes the rows in the same
-- transaction as the artefact (create, update, delete, purge). The earliest
-- 001 had triggers naming columns the table did not have, and every write
-- failed; tags, skills and keywords live in other tables, which a trigger on
-- `artifacts` does not see change.
--
-- `registry_state` holds the registry's own state documents (ADR-074): a
-- closed set of keys, a JSON value the manager validates, and a version for
-- compare-and-set.
--
-- Reversal: this repository ships no SQLite rollback files (001-008 have
-- none); the backend refuses a database at a newer user_version. To return a
-- database to version 8 by hand, in one transaction:
--   DROP TABLE artifact_search; DROP TABLE artifact_search_trigram;
--   DROP TABLE registry_state; PRAGMA user_version = 8;
-- Nothing else depends on these tables.

CREATE VIRTUAL TABLE artifact_search USING fts5(
    artifact_id UNINDEXED,
    name,
    description,
    tags,
    skills,
    keywords,
    source,
    tokenize = 'unicode61 remove_diacritics 2'
);

CREATE VIRTUAL TABLE artifact_search_trigram USING fts5(
    artifact_id UNINDEXED,
    name,
    description,
    tags,
    skills,
    keywords,
    source,
    tokenize = 'trigram'
);

INSERT INTO artifact_search (artifact_id, name, description, tags, skills, keywords, source)
SELECT
    a.id,
    a.name,
    COALESCE(a.description, ''),
    COALESCE((SELECT group_concat(tag, ' ') FROM (SELECT tag FROM tags WHERE artifact_id = a.id ORDER BY rowid)), ''),
    COALESCE((SELECT group_concat(skill, ' ') FROM (SELECT skill FROM skills WHERE artifact_id = a.id ORDER BY rowid)), ''),
    COALESCE((SELECT group_concat(keyword, ' ') FROM (SELECT keyword FROM keywords WHERE artifact_id = a.id ORDER BY rowid)), ''),
    a.source
FROM artifacts a
WHERE a.published = 1 AND a.deleted = 0;

INSERT INTO artifact_search_trigram (artifact_id, name, description, tags, skills, keywords, source)
SELECT artifact_id, name, description, tags, skills, keywords, source FROM artifact_search;

CREATE TABLE registry_state (
    key TEXT PRIMARY KEY CHECK (key IN ('search_index_stale', 'search_index_missing')),
    value TEXT NOT NULL,
    version INTEGER NOT NULL CHECK (version >= 1),
    updated_at TEXT NOT NULL
);

PRAGMA user_version = 9;
