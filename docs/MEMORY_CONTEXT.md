# Memory & Context Guide

**Verified against:** `src/compose/session-settings.ts`, `src/ast/index.ts`,
`src/index.ts`, `src/runtime/cache/equivalence.ts`,
`tests/semantic/session-settings-diagnostics.test.ts`,
`tests/runtime/cache/equivalent-collisions.test.ts`,
`tests/runtime/session/session-principal.test.ts` (2026-12-18, ADR-020,
ADR-067)

A persona's view of the conversation, what it writes to disk, what it shares
with other personas, and what is replayed from cache are each declared in the
`.pcl` file, not configured on a host object. **Everything here is off unless
declared** (ADR-020 D14): a persona with no `memory { }` sees only its own
exchanges, keeps nothing on disk, deduplicates nothing and summarizes
nothing; a persona with no `share { }` neither publishes nor receives; with
no `cache:` nothing is replayed.

There is no `MemoryManager` and no `ContextWindow` persona-facing API — both
were removed on 2026-10-16. `MemoryManager`'s only behaviors of its own were
regex-based "knowledge extraction" and keyword-tag guessing, which a later
decision of that date forbids as fabrication. A host that wants the runtime's
own mechanisms directly (outside a `Runtime` instance, over messages it holds
itself) composes `MemoryStorage`, `ContextPrioritizer`, `SemanticDeduplicator`
and `KnowledgeSharing` from `@pcl/sdk` — the same pieces `Runtime.load` composes
internally. There is no single facade class.

---

## `memory { }`

```pcl
persona Analyst {
  intent: "Analyse incoming reports"
  memory {
    see: session            // own (default) | session
    exclude: [Auditor]       // only meaningful with see: session
    dedupe: exact            // exact | similar(0.85)
    prioritize: recency      // recency | keywords("incident", "outage")
    compress: summary(at: 0.8, keep: 10)
    threads: topic
    store: disk(retain: 30d) // or disk(retain: 30d, plaintext)
  }
}
```

Every key is optional and independent; declaring `memory { }` with none set
is a no-op equivalent to not declaring it. The full, closed set of keys — a
key outside this list, or a value outside the shape shown, is
[E_SEMANTIC_082](reference/ERROR-CODES.md#e_semantic_082-memory-not-applicable):

| Key          | Values                                  | Meaning                                                                                             |
| ------------ | --------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `see`        | `own` (default) \| `session`            | Its own exchanges, or the whole session conversation                                                |
| `exclude`    | `[PersonaName, ...]`                    | Personas a `see: session` view leaves out — refused without `see: session`                          |
| `dedupe`     | `exact` \| `similar(threshold)`         | Drop duplicate or near-duplicate messages before they reach the model                               |
| `prioritize` | `recency` \| `keywords("…", "…")`       | Which messages a full window keeps; unset keeps the newest, as it always did                        |
| `compress`   | `summary(at: 0.0-1.0, keep: 1-100)`     | Replace older messages with a **fabricated** summary, marked as such                                |
| `threads`    | `topic`                                 | The view becomes the thread of the message's topic                                                  |
| `store`      | `disk(retain: <duration>[, plaintext])` | Judgements persist to disk; `retain` is 1 minute to 10 years, omitting `plaintext` encrypts at rest |

A child persona (via `extends`) may only **narrow** what a parent declared —
widening `see` from `own` to `session`, or excluding fewer personas than the
parent, is refused at the `extends` clause, not silently inherited.

---

## `share { }`

```pcl
persona IncidentResponder {
  intent: "Coordinate on active incidents"
  share {
    publish: [incidents]
    receive: [incidents]
    limit: 5        // entries injected per invocation; 1-50, default 5
    retain: 7d       // entries older than this are purged and not read
  }
}
```

`share { }` is a declared, two-sided, topic-scoped channel (ADR-020 D7): a
persona only publishes the topics it lists under `publish`, and only reads
the topics it lists under `receive`. `limit` only has an effect alongside
`receive`. A persona that `publish`es anything is offered a reserved tool,
`share_knowledge` (`SHARE_KNOWLEDGE_TOOL` in `src/compose/session-settings.ts`)
— no declared capability may shadow that name. A refused `share { }` is
[E_SEMANTIC_083](reference/ERROR-CODES.md#e_semantic_083-share-not-applicable).

---

## `cache:`

```pcl
persona FAQBot {
  intent: "Answer frequently asked questions"
  cache: exact(ttl: 10m)   // 1 second to 1 day
}
```

`cache: exact(ttl: …)` replays an identical prior call within the TTL: the
key is the SHA-256 of the whole request — system prompt, history, model,
sampling, tools, images, provider (ADR-020 D9, D15).

### Equivalent requests, as the file declares them

```pcl
persona Helpdesk {
  intent: "Answer the helpdesk"
  cache: equivalent(ttl: 10m, fold: [case, space, politeness, terminal], ignore: ["the"], synonyms: [["summarize", "sum up"]])
}
```

`cache: equivalent(…)` replays an answer for a request whose **last prompt**
has the same canonical form as one already answered, everything else in the
request being identical (ADR-067 D8). There is **no similarity score and no
threshold**: a threshold of 0.95 replays, for any prompt of thirty words or
more, the answer written for a prompt that differs by one word ("the staging
team" and "the production team"). Two prompts are one only when they differ
by what the file declares:

| `fold` rule  | Two prompts that become one                                      | What it never touches                                                        |
| ------------ | ---------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `case`       | `Summarize` / `summarize`                                        | — declare it only if case never matters (`Foo` and `foo` become one)         |
| `space`      | `the  report` / `the report`, spaces at the end of a line        | indentation: `    b()` and `b()` stay two programs                           |
| `politeness` | `please summarize` / `summarize`, `…report, thanks!` / `…report` | the middle of a prompt; a closing word not after punctuation (`says thanks`) |
| `terminal`   | `Summarize the report.` / `Summarize the report`                 | `?` and `!`; `cd ..`; `list files in .`                                      |
| `width`      | `ＳＵＭＭＡＲＩＺＥ` / `SUMMARIZE` (full-width forms only)       | general NFKC: `2³` and `23`, `x²` and `x2` stay different                    |

`ignore: ["the"]` removes whole words; `synonyms: [["summarize", "sum up"]]`
replaces every member of a group by its first. Both match a word only where
it stands alone (`a()`, `a.txt`, `foo_bar` are never touched), and both are
strings. No other punctuation is ever removed: `6 / 3` and `6 * 3`, `-5` and
`5` stay different requests. A prompt that folds to nothing is never cached.

What is refused, at compile time:

- a negation in `ignore` or `synonyms` (`"not"`, `"sans"`, any `…n't`) —
  [E_SEMANTIC_198](reference/ERROR-CODES.md#e_semantic_198-equivalent-cache-unsafe);
- `cache: equivalent` on a persona whose effective `risk` is `high` or
  `critical` — E_SEMANTIC_198; `exact` stays allowed;
- a child whose cache replays more than its parent's: a longer `ttl`,
  `equivalent` under `exact` or under no cache, or any rule, word or group
  its parent does not declare —
  [E_SEMANTIC_084](reference/ERROR-CODES.md#e_semantic_084-cache-not-applicable).

### What a hit says, and what it never says

A hit is announced by `persona:cache-hit` with the entry's ordinal in the
persona's cache, `match: "exact"` or `"equivalent"`, the `fold`/`ignore`/
`synonyms` rules that made the two prompts one, and the entry's age — never
the prompt, the answer, or a digest a reader holding the system prompt could
test guesses against. It is never counted as a model call.

### Whose answers a cache holds

A runtime holds **one caller's** session (ADR-067 D0): the first call that
touches it fixes its holder, and a call from anyone else — or a call that
mixes calls with and without a caller — is refused before any provider is
reached. `reset()` ends the session: the conversation goes with the holder.
Create one runtime per caller (the HTTP server already does, one per request).
The cache key also holds the holder's keyed digest, so two callers never
share a cached answer.

### Reproducible, within its bounds

Whether a request hits is a pure function of the persona's cache and the
request, and the cache's content is a function of the session's earlier
requests — the status of the conversation history itself. Under `pcl eval`
the ttl runs on the replay's virtual clock. Under concurrency (team members
in parallel), which of two identical requests is answered first can decide
which one is cached: the promise is for a sequential session and for `pcl eval`.
The canonical form depends on the Unicode version of the runtime
(`process.versions.unicode`) for case folding of recently added characters.

A cache declaration the runtime cannot apply is
[E_SEMANTIC_084](reference/ERROR-CODES.md#e_semantic_084-cache-not-applicable).

---

## What each diagnostic means

`memory`, `share` and `cache` problems are reported as one of:

- **error** (`memory`/`share`/`cache` kind) — the declaration cannot be
  applied as written: an unknown key, an out-of-range value, or a widening
  across `extends`.
- **warning** (`nondeterministic` kind) — a declared layer makes two runs of
  the same file differ, or writes text nobody wrote (`compress: summary(…)`
  is the latter: the summary is fabricated, and the runtime marks it as
  such).
- **warning** (`plaintext` kind) — `store: disk(..., plaintext)` keeps
  judgements unencrypted at rest.

---

## Public exports (`@pcl/sdk`)

```typescript
import {
  // Long-term memory and knowledge sharing
  MemoryStorage,
  DiskMemoryPersistence,
  FileKnowledgeStore,
  KnowledgeSharing,
  KnowledgeShareError,
  memoryKeyFrom,
  sharedKnowledgeBlock,
  MAX_SHARED_CONTENT_CHARS,
  type MemoryPersistence,
  type KnowledgeStore,
  type SharedKnowledge,

  // Context-window reducers
  ContextPrioritizer,
  SemanticDeduplicator,
  wordPairSimilarity,
  type ContextMessage,
  type DeduplicationResult,
  type PrioritizationConfig,
  type PrioritizationRule,

  // Multi-turn threading
  ThreadManager,
  type ConversationThread,
  type ThreadConfig,
} from '@pcl/sdk';
```

These are exported for a host that wants to run the same reducers the
runtime runs internally, over messages it holds itself — not a separate
memory API a persona configures outside its `.pcl` file. `ThreadManager`
starts a cleanup timer when `autoSummarize` is used; call `dispose()` when a
manager is no longer needed (it is idempotent).

---

## See Also

- [PCL Language Reference](reference/LANGUAGE.md)
- [Error Codes](reference/ERROR-CODES.md)
- [Governed Execution](guides/GOVERNED-EXECUTION.md)
