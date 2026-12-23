# src/utils

> One file: `nearest-name.ts`, the edit-distance "did you mean" every diagnostic shares.

## Role in the pipeline

Not part of the compiler or runtime proper — a shared helper for diagnostics.

## Entry points

`src/utils/nearest-name.ts`: `nearestName(word, candidates)` — the closest candidate within a typo (at most a third of the word, never more than 3 edits), or null.

## Consumed by

`nearestName`: `src/semantic/index.ts` (a misspelt merge mode) and `src/compose/refused-forms.ts` (a decorator a typo away from a hook, ADR-039). Moved here from the analyzer so the two share one implementation.

## Depends on

Nothing — no imports from any other `src/` module.

## Key files

| file              | lines | what it does                                        |
| ----------------- | ----- | --------------------------------------------------- |
| `nearest-name.ts` | 48    | `nearestName` and its two-row Levenshtein distance. |

## History

`queue.ts` (`ConcurrencyQueue`, `limit`, `batchProcess`) was deleted on
2026-12-19: a second bounded-concurrency queue beside
`src/runtime/scheduler.ts` (`TaskScheduler`), with no caller, no export and
no claim in `docs/`. Bounding concurrent work is `TaskScheduler`'s job.
