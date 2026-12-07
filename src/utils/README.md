# src/utils

> Two files: `nearest-name.ts`, the edit-distance "did you mean" every diagnostic shares, and `queue.ts`, `ConcurrencyQueue`, a bounded-concurrency async task queue with per-task timeout, meant to prevent API rate-limit errors from too many parallel provider calls.

## Role in the pipeline

Not part of the compiler or runtime proper — a general-purpose concurrency primitive that reads like it was built for bounding parallel provider requests (the file's own comment: "Prevents API errors due to too many concurrent requests"), but is not currently called from anywhere that makes provider requests.

## Entry points

`src/utils/nearest-name.ts`: `nearestName(word, candidates)` — the closest candidate within a typo (at most a third of the word, never more than 3 edits), or null.

`src/utils/queue.ts`: `ConcurrencyQueue` (the class — `add`/enqueue with a per-task `id`, `concurrency` and `timeout` options), `QueueOptions`, `QueueTask<T>`. The file's own test (`tests/utils/queue.test.ts`) also exercises `limit` and `batchProcess` helpers imported alongside `ConcurrencyQueue`.

## Consumed by

`nearestName`: `src/semantic/index.ts` (a misspelt merge mode) and `src/compose/refused-forms.ts` (a decorator a typo away from a hook, ADR-039). Moved here from the analyzer so the two share one implementation.

`ConcurrencyQueue`: nothing in `src/` (checked 2026-10-11 via `node C:/tmp/who.mjs utils` and a direct grep for `ConcurrencyQueue`/`utils/queue` across `src/`). The only usage anywhere in the repository is its own test file.

## Depends on

Nothing — no imports from any other `src/` module.

## Key files

| file              | lines | what it does                                                                                                                                                                   |
| ----------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `nearest-name.ts` | 48    | `nearestName` and its two-row Levenshtein distance.                                                                                                                            |
| `queue.ts`        | 159   | `ConcurrencyQueue`: bounded-concurrency task scheduling with per-task timeout and promise-based resolution; `QueueTask<T>` tracks `addedAt` for diagnosing queue backpressure. |

## Declared but unconsumed

`queue.ts` (checked 2026-10-11). `ConcurrencyQueue` is fully implemented and tested in isolation but has no call site anywhere — in particular, nothing in `src/runtime/providers` (where a bounded-concurrency limiter over concurrent provider calls would be the natural fit, alongside `src/runtime/providers/rate-limiter.ts`) constructs one. It reads as infrastructure built ahead of the feature that would use it, and that feature has not yet arrived.

## Published surface

Not independently published: no exports subpath, not a `tsup` build entry, not re-exported from `src/index.ts`. A package consumer cannot reach this at all except by a deep, unsupported import into `src/` — it is effectively internal-only despite having no internal caller either.

## Tests

`tests/utils/queue.test.ts` — thorough (concurrency limits, timeout behavior, task ordering) but exercises the class in isolation, not against any real call site.

## Invariants and gotchas

- Before extending or relying on this for a new concurrency-bounding need, decide whether it should finally be wired into `src/runtime/providers` (as the natural caller its own doc comment implies) or removed — a utility this complete, this tested, and this uncalled is exactly the "declared but unconsumed" pattern this project's own discipline treats as a defect, not a style of code worth leaving as-is.
