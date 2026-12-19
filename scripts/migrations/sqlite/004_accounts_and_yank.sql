-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - SQLite Accounts and Version Yank
-- Migration: 004_accounts_and_yank.sql
-- Schema version: 3 -> 4 (recorded in PRAGMA user_version, last statement below)
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Applied by `SQLiteBackend.connect()` to a database at user_version 3, in the
-- same IMMEDIATE transaction as any migration before it (ADR-065).
--
-- Version yank: a recorded version is withdrawn from new installs without
-- being erased. `yanked_at` is set exactly when `yanked` is 1; existing
-- versions read as not yanked.
--
-- Accounts: the HTTP server's accounts live beside the artefacts they own, so
-- they survive a restart. Uniqueness of a username and an email, without
-- regard to case, is decided by the UNIQUE columns `username_key` and
-- `email_key` (the lowercased values), never by a read before the write.
--
-- Sessions: the digest of a refresh token, never the token; removed with
-- their account (ON DELETE CASCADE).

ALTER TABLE versions ADD COLUMN yanked INTEGER NOT NULL DEFAULT 0 CHECK (yanked IN (0, 1));
ALTER TABLE versions ADD COLUMN yank_reason TEXT;
ALTER TABLE versions ADD COLUMN yanked_at TEXT;

CREATE INDEX idx_versions_yanked ON versions(artifact_id, version, yanked);

CREATE TABLE accounts (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    username_key TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL,
    email_key TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    full_name TEXT,
    roles TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE sessions (
    digest TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,

    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
);

CREATE INDEX idx_sessions_account ON sessions(account_id);

PRAGMA user_version = 4;
