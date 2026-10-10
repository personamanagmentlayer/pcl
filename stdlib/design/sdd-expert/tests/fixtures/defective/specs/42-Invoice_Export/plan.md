# Technical plan — Invoice Export (deliberately defective fixture)

| Field       | Value      |
| ----------- | ---------- |
| **Owner**   | Unassigned |
| **Status**  | draft      |
| **Created** | 2026-02-03 |

## 1. Context

We will read from Postgres, cache in Redis, and drop files into an S3 bucket. Contracts live in
`contracts/` — except that folder does not exist yet.

Requirements in scope: FR-001, FR-002, FR-777.

## 2. Constitution Check

| Article               | Verdict  | Evidence                                                   |
| --------------------- | -------- | ---------------------------------------------------------- |
| 1 — Library first     | pass     | The module imports the web framework, but only a little    |
| 2 — Contract first    | pass     | We will write the contract after the handler works         |
| 3 — Test first        | violated | Handlers were written before any assertion existed         |
| 4 — Observability     | N-A      | Nothing to observe yet                                     |
| 5 — Simplicity budget | violated | Six new runtime components                                 |
| 6 — Anti-abstraction  | violated | A wrapper around the ledger client with one implementation |

## 3. Architecture

An export handler, a queue, a worker, a cache, an object store and a notification hook.

## 10. Complexity Tracking

| ID   | Violation                          | Article | Why it is necessary  | Simpler alternative rejected because | Owner | Expiry |
| ---- | ---------------------------------- | ------- | -------------------- | ------------------------------------ | ----- | ------ |
| CT-1 | A wrapper around the ledger client | 6       | It was already there |                                      |       |        |

## 11. Open technical questions

None recorded.
