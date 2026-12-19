-- ═══════════════════════════════════════════════════════════════════════════════
-- PCL Registry - SQLite Initial Schema
-- Migration: 001_initial_schema.sql
-- Schema version: 1 (recorded in PRAGMA user_version, last statement below)
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- Applied by `SQLiteBackend.connect()` to a database whose user_version is 0
-- and which holds no `artifacts` table, inside one IMMEDIATE transaction: either
-- every statement below lands, user_version included, or none does. A host that
-- applies it by hand must do the same.
--
-- Connection settings (journal_mode, foreign_keys, synchronous) are not set
-- here: they belong to each connection, and `connect()` sets them from its
-- configuration. `journal_mode = WAL` cannot be changed inside a transaction,
-- and a migration that forced it would override `wal: false`.
--
-- No full-text table. The earlier version of this file declared an
-- external-content FTS5 table (`content='artifacts'`) whose columns
-- (`artifact_id`, `tags`, `skills`) `artifacts` does not have, so every tag
-- insert, update, soft delete and purge failed with
-- `no such column: T.artifact_id`. Nothing ever read that table — the SQLite
-- backend has no search, and `RegistryManager.search` filters `find()` results
-- — so it is removed rather than repaired into an index nobody queries.

-- ═══════════════════════════════════════════════════════════════════════════════
--                              TABLES
-- ═══════════════════════════════════════════════════════════════════════════════

-- Artifacts table (main registry storage)
CREATE TABLE IF NOT EXISTS artifacts (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL CHECK(type IN ('persona', 'team', 'workflow', 'skill')),

    -- Metadata
    name TEXT NOT NULL,
    slug TEXT,
    description TEXT,
    version TEXT NOT NULL,
    author TEXT,
    author_email TEXT,
    organization TEXT,
    license TEXT,
    repository TEXT,
    homepage TEXT,
    custom TEXT DEFAULT '{}', -- JSON string

    -- Source code
    source TEXT NOT NULL,

    -- Statistics
    downloads INTEGER DEFAULT 0,
    stars INTEGER DEFAULT 0,
    views INTEGER DEFAULT 0,
    last_accessed TEXT, -- ISO 8601 datetime

    -- Timestamps
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    published INTEGER DEFAULT 0, -- Boolean (0 or 1)
    deleted INTEGER DEFAULT 0    -- Boolean (0 or 1)

    -- Slug uniqueness is the partial index `idx_artifacts_slug_live` below, not
    -- a table constraint: UNIQUE(slug, deleted) let only one soft-deleted
    -- artefact per slug exist, so deleting the second one failed.
);

-- Versions table (version history)
CREATE TABLE IF NOT EXISTS versions (
    id TEXT PRIMARY KEY,
    artifact_id TEXT NOT NULL,
    version TEXT NOT NULL,
    source TEXT NOT NULL,
    changelog TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    published INTEGER DEFAULT 0,

    FOREIGN KEY (artifact_id) REFERENCES artifacts(id) ON DELETE CASCADE,
    UNIQUE(artifact_id, version)
);

-- Tags table (many-to-many relationship)
CREATE TABLE IF NOT EXISTS tags (
    artifact_id TEXT NOT NULL,
    tag TEXT NOT NULL,

    PRIMARY KEY (artifact_id, tag),
    FOREIGN KEY (artifact_id) REFERENCES artifacts(id) ON DELETE CASCADE
);

-- Skills table (many-to-many relationship for personas)
CREATE TABLE IF NOT EXISTS skills (
    artifact_id TEXT NOT NULL,
    skill TEXT NOT NULL,

    PRIMARY KEY (artifact_id, skill),
    FOREIGN KEY (artifact_id) REFERENCES artifacts(id) ON DELETE CASCADE
);

-- Keywords table (many-to-many relationship for search)
CREATE TABLE IF NOT EXISTS keywords (
    artifact_id TEXT NOT NULL,
    keyword TEXT NOT NULL,

    PRIMARY KEY (artifact_id, keyword),
    FOREIGN KEY (artifact_id) REFERENCES artifacts(id) ON DELETE CASCADE
);

-- Dependencies table (artifact dependencies)
CREATE TABLE IF NOT EXISTS dependencies (
    artifact_id TEXT NOT NULL,
    dependency_id TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),

    PRIMARY KEY (artifact_id, dependency_id),
    FOREIGN KEY (artifact_id) REFERENCES artifacts(id) ON DELETE CASCADE,
    FOREIGN KEY (dependency_id) REFERENCES artifacts(id) ON DELETE CASCADE,
    CHECK (artifact_id != dependency_id)
);

-- Audit log table (for tracking changes)
CREATE TABLE IF NOT EXISTS audit_log (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    artifact_id TEXT,
    action TEXT NOT NULL, -- CREATE, READ, UPDATE, DELETE, PUBLISH
    details TEXT, -- JSON string
    ip_address TEXT,
    user_agent TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),

    FOREIGN KEY (artifact_id) REFERENCES artifacts(id) ON DELETE SET NULL
);

-- ═══════════════════════════════════════════════════════════════════════════════
--                              INDEXES
-- ═══════════════════════════════════════════════════════════════════════════════

-- One live artefact per slug; any number of soft-deleted ones. NULL slugs never
-- conflict (SQLite treats NULLs as distinct in a unique index).
CREATE UNIQUE INDEX IF NOT EXISTS idx_artifacts_slug_live ON artifacts(slug) WHERE deleted = 0;

-- Artifacts indexes
CREATE INDEX IF NOT EXISTS idx_artifacts_type ON artifacts(type) WHERE deleted = 0;
CREATE INDEX IF NOT EXISTS idx_artifacts_author ON artifacts(author) WHERE deleted = 0;
CREATE INDEX IF NOT EXISTS idx_artifacts_organization ON artifacts(organization) WHERE deleted = 0;
CREATE INDEX IF NOT EXISTS idx_artifacts_published ON artifacts(published) WHERE deleted = 0;
CREATE INDEX IF NOT EXISTS idx_artifacts_created_at ON artifacts(created_at DESC) WHERE deleted = 0;
CREATE INDEX IF NOT EXISTS idx_artifacts_updated_at ON artifacts(updated_at DESC) WHERE deleted = 0;
CREATE INDEX IF NOT EXISTS idx_artifacts_downloads ON artifacts(downloads DESC) WHERE deleted = 0;
CREATE INDEX IF NOT EXISTS idx_artifacts_stars ON artifacts(stars DESC) WHERE deleted = 0;

-- Tags indexes
CREATE INDEX IF NOT EXISTS idx_tags_tag ON tags(tag);
CREATE INDEX IF NOT EXISTS idx_tags_artifact_id ON tags(artifact_id);

-- Skills indexes
CREATE INDEX IF NOT EXISTS idx_skills_skill ON skills(skill);
CREATE INDEX IF NOT EXISTS idx_skills_artifact_id ON skills(artifact_id);

-- Keywords indexes
CREATE INDEX IF NOT EXISTS idx_keywords_keyword ON keywords(keyword);
CREATE INDEX IF NOT EXISTS idx_keywords_artifact_id ON keywords(artifact_id);

-- Versions indexes
CREATE INDEX IF NOT EXISTS idx_versions_artifact_id ON versions(artifact_id);
CREATE INDEX IF NOT EXISTS idx_versions_created_at ON versions(created_at DESC);

-- Dependencies indexes
CREATE INDEX IF NOT EXISTS idx_dependencies_artifact_id ON dependencies(artifact_id);
CREATE INDEX IF NOT EXISTS idx_dependencies_dependency_id ON dependencies(dependency_id);

-- Audit log indexes
CREATE INDEX IF NOT EXISTS idx_audit_log_artifact_id ON audit_log(artifact_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_action ON audit_log(action);
CREATE INDEX IF NOT EXISTS idx_audit_log_created_at ON audit_log(created_at DESC);

-- ═══════════════════════════════════════════════════════════════════════════════
--                              TRIGGERS FOR AUTO-UPDATE
-- ═══════════════════════════════════════════════════════════════════════════════

-- Auto-update updated_at on artifacts
CREATE TRIGGER IF NOT EXISTS trigger_artifacts_updated_at
    AFTER UPDATE ON artifacts
    FOR EACH ROW
BEGIN
    UPDATE artifacts SET updated_at = datetime('now') WHERE id = NEW.id;
END;

-- Auto-create version snapshots when version changes
CREATE TRIGGER IF NOT EXISTS trigger_artifacts_version_snapshot
    AFTER UPDATE ON artifacts
    FOR EACH ROW
    WHEN OLD.version != NEW.version
BEGIN
    INSERT OR IGNORE INTO versions (id, artifact_id, version, source, published)
    VALUES (
        lower(hex(randomblob(16))),
        OLD.id,
        OLD.version,
        OLD.source,
        OLD.published
    );
END;

-- ═══════════════════════════════════════════════════════════════════════════════
--                              VIEWS
-- ═══════════════════════════════════════════════════════════════════════════════

-- Artifacts with their labels, each label list a JSON array in insertion order.
-- JSON rather than GROUP_CONCAT(label, ','): a comma-joined list cannot carry a
-- label that contains a comma (it came back split in two), and GROUP_CONCAT's
-- order is unspecified. The ORDER BY inside the aggregate needs SQLite 3.44;
-- every `better-sqlite3` the peer range admits (>= 11) bundles a later one.
CREATE VIEW IF NOT EXISTS artifacts_full AS
SELECT
    a.*,
    (SELECT json_group_array(tag ORDER BY rowid) FROM tags WHERE artifact_id = a.id) AS tags,
    (SELECT json_group_array(skill ORDER BY rowid) FROM skills WHERE artifact_id = a.id) AS skills,
    (SELECT json_group_array(keyword ORDER BY rowid) FROM keywords WHERE artifact_id = a.id) AS keywords
FROM artifacts a;

-- ═══════════════════════════════════════════════════════════════════════════════
--                              SCHEMA VERSION
-- ═══════════════════════════════════════════════════════════════════════════════

PRAGMA user_version = 1;
