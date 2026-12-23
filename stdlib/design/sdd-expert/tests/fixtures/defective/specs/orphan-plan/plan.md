# Technical plan — Credit notes (deliberately defective fixture)

There is no spec.md beside this plan, and this plan has no Constitution Check section. Both are
on purpose: gates are sequential (S6) and the constitution outranks the plan (S9).

| Field      | Value      |
| ---------- | ---------- |
| **Owner**  | Unassigned |
| **Status** | draft      |

## 1. Architecture

A handler, a worker and a store.

## 2. Decisions

| ID      | Decision                | Rationale              |
| ------- | ----------------------- | ---------------------- |
| ADR-001 | Reuse the export worker | It is already deployed |
