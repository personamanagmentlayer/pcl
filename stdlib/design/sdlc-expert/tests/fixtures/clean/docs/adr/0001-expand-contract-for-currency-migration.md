# ADR 0001 — Expand/contract for the currency migration

**Status**: accepted · **Date**: 2026-05-04 · **Deciders**: Priya Raman, Wei Chen ·
**Risk class**: R3

## Context

`invoices.amount_cents` is an integer with an implicit USD assumption. Multi-currency
billing needs `total_minor` plus `currency`. The table holds 84 million rows and the
service deploys several times a day with a rolling strategy.

## Decision

Expand/contract in six steps, with the read switch behind a flag and the contract step
in its own later deploy.

## Alternatives rejected

| Alternative                                       | Why not                                                                                            |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Single migration renaming and widening the column | Blocks the deploy, rewrites 84M rows, and old instances cannot read the new schema during the roll |
| Dual-table with a view                            | Adds a permanent indirection to pay a one-off migration cost                                       |
| Maintenance window                                | Four hours of downtime on a money path, for a change that does not need it                         |

## Consequences

Six deploys instead of one, and a reconciliation query that must be clean before the
read switch. The backfill is a separate resumable job, not part of any migration.
