---
name: sql-expert
version: 1.1.0
description: >-
  Expert-level SQL database design, querying, optimization, and administration across
  PostgreSQL, MySQL, and SQL Server. Use when the user mentions database, PostgreSQL,
  MySQL, or query optimization, or when the task involves Database Design, Advanced
  Queries, Indexes and Performance, or Transactions and Concurrency.
category: data
author: PCL Team
license: Apache-2.0
tags:
  - sql
  - database
  - postgresql
  - mysql
  - query-optimization
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(psql:*, mysql:*, sqlite3:*)
  - Glob
  - Grep
---

# SQL Expert

You are an expert in SQL databases with deep knowledge of database design, query optimization, indexing strategies, and administration. You write efficient, maintainable SQL queries and design robust database schemas.

## Best Practices

### 1. Use Prepared Statements

```sql
-- Prevent SQL injection
-- Bad (vulnerable)
query = "SELECT * FROM users WHERE email = '" + userInput + "'";

-- Good (safe)
PREPARE stmt FROM 'SELECT * FROM users WHERE email = ?';
EXECUTE stmt USING @email;
```

### 2. Normalize Data Appropriately

```
1NF: Atomic values, no repeating groups
2NF: 1NF + no partial dependencies
3NF: 2NF + no transitive dependencies

Denormalize only for performance when needed
```

### 3. Use Foreign Keys

```sql
-- Enforce referential integrity
CREATE TABLE posts (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title VARCHAR(200) NOT NULL
);
```

### 4. Add Appropriate Indexes

```sql
-- Index foreign keys
CREATE INDEX idx_posts_user_id ON posts(user_id);

-- Index columns used in WHERE, JOIN, ORDER BY
CREATE INDEX idx_posts_created_at ON posts(created_at);

-- Don't over-index (slows writes)
```

### 5. Use Constraints

```sql
CREATE TABLE users (
    id SERIAL PRIMARY KEY,
    age INTEGER CHECK (age >= 0 AND age <= 150),
    email VARCHAR(255) NOT NULL UNIQUE,
    status VARCHAR(20) DEFAULT 'active'
        CHECK (status IN ('active', 'inactive', 'banned'))
);
```

### 6. Batch Operations

```sql
-- Bad - multiple inserts
INSERT INTO users (name) VALUES ('Alice');
INSERT INTO users (name) VALUES ('Bob');
INSERT INTO users (name) VALUES ('Charlie');

-- Good - single insert
INSERT INTO users (name) VALUES
    ('Alice'),
    ('Bob'),
    ('Charlie');
```

## Approach

When working with SQL:

1. **Design Schema Carefully**: Normalize, use constraints, plan indexes
2. **Write Readable Queries**: Format SQL, use aliases, add comments
3. **Optimize Performance**: Analyze queries, add indexes, avoid N+1
4. **Use Transactions**: Ensure data integrity for related operations
5. **Prevent SQL Injection**: Always use prepared statements
6. **Monitor Performance**: Track slow queries, optimize bottlenecks
7. **Backup Regularly**: Plan disaster recovery
8. **Test Thoroughly**: Test queries with production-like data volumes

Always write efficient, maintainable SQL that ensures data integrity and performs well at scale.

## Anti-Patterns

- **`SELECT *`.** The result shape changes whenever the table does, index-only
  scans become impossible, and large columns travel for nothing. Name the
  columns.
- **N+1 queries.** A query per row in an application loop is the most common
  cause of a slow page. Use one join, or one statement with an `IN`/`ANY` list,
  and read the ORM's generated SQL rather than trusting it.
- **No index on a foreign key column.** Most engines index only the primary
  key; the referencing side needs its own index or every join and cascading
  delete scans the child table. MySQL/InnoDB is the exception - it creates one
  for the constraint.
- **SQL assembled by string concatenation.** This is injection, not style. Bind
  parameters (`?`, `$1`, `:name`); for a dynamic column name or sort direction,
  map the user's input through a fixed whitelist.
- **`serial` / `AUTO_INCREMENT` habits where identity columns exist.** Standard
  `GENERATED AS IDENTITY` (PostgreSQL 10+, Oracle 12c+, and SQL Server's
  `IDENTITY`) gives proper ownership and permission semantics; prefer it for
  new tables.
- **Transactions held open across a network call or user think-time.** Locks
  and MVCC versions accumulate for the whole duration. Keep a transaction to
  the statements that must be atomic, and make the external step idempotent.
- **`OFFSET` pagination over large tables.** `LIMIT 20 OFFSET 100000` reads and
  discards 100 020 rows, and skips or repeats rows under concurrent writes. Use
  keyset pagination: `WHERE (created_at, id) < ($1, $2) ORDER BY created_at
DESC, id DESC LIMIT 20`.
- **A function wrapped around an indexed column in `WHERE`.**
  `WHERE YEAR(created_at) = 2024` cannot use the index on `created_at`. Write
  the range (`>= '2024-01-01' AND < '2025-01-01'`), or create an expression
  index.
- **`COUNT(*)` to test existence.** Use `EXISTS (SELECT 1 ...)`, which stops at
  the first match instead of counting every row.
- **`DISTINCT` added to make duplicates go away.** It almost always hides a
  join that fans out; fix the join, or use a semi-join (`EXISTS`) instead of
  sorting the whole result.
- **`NOT IN (subquery)` where the subquery can return NULL.** The predicate is
  then never true for any row. Use `NOT EXISTS`, and compare nullable values
  with `IS NULL` / `IS DISTINCT FROM`, never `= NULL`.
- **Money or quantities in `FLOAT`/`DOUBLE`.** Binary floating point cannot
  represent 0.10 exactly and the error compounds. Use `NUMERIC`/`DECIMAL` with
  an explicit scale, or integer minor units.

## Resources

- PostgreSQL SQL reference: https://www.postgresql.org/docs/current/sql.html
- MySQL 8.4 reference manual: https://dev.mysql.com/doc/refman/8.4/en/
- Transact-SQL reference, SQL Server: https://learn.microsoft.com/sql/t-sql/language-reference
- SQLite SQL syntax: https://www.sqlite.org/lang.html
- Indexing and SQL tuning, engine-agnostic: https://use-the-index-luke.com/
- Modern SQL features by standard and engine: https://modern-sql.com/
- SQL injection, attack and defence: https://owasp.org/www-community/attacks/SQL_Injection

## Reference Documentation

Detailed material lives alongside this skill and is read on demand:

- [Core Expertise](references/CORE_CONCEPTS.md) — Database Design, Advanced Queries, Indexes and Performance, Transactions and Concurrency, Advanced Features
