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

| Key          | Values                                  | Meaning                                                                                                                                                    |
| ------------ | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `see`        | `own` (default) \| `session`            | Its own exchanges and its handover lineage (what each persona that handed it the conversation held, as attributed data), or the whole session conversation |
| `exclude`    | `[PersonaName, ...]`                    | Personas a `see: session` view leaves out — refused without `see: session`                                                                                 |
| `dedupe`     | `exact` \| `similar(threshold)`         | Drop duplicate or near-duplicate messages before they reach the model                                                                                      |
| `prioritize` | `recency` \| `keywords("…", "…")`       | Which messages a full window keeps; unset keeps the newest, as it always did                                                                               |
| `compress`   | `summary(at: 0.0-1.0, keep: 1-100)`     | Replace older messages with a **fabricated** summary, marked as such                                                                                       |
| `threads`    | `topic`                                 | The view becomes the thread of the message's topic                                                                                                         |
| `store`      | `disk(retain: <duration>[, plaintext])` | Judgements persist to disk; `retain` is 1 minute to 10 years, omitting `plaintext` encrypts at rest                                                        |
| `manage`     | `[merge, split, rules]`                 | The rights the persona has over its **own** view, through three governed tools — see below                                                                 |

A child persona (via `extends`) may only **narrow** what a parent declared —
widening `see` from `own` to `session`, or excluding fewer personas than the
parent, is refused at the `extends` clause, not silently inherited.

### Reshaping its own view: `manage`

```pcl
persona Analyst {
  intent: "Analyse incidents"
  memory {
    threads: topic
    prioritize: keywords("incident")
    manage: [merge, split, rules]
  }
}
```

A memory is reshaped in exactly two explicit ways (ADR-020 A1): by the
**host**, calling `ThreadManager` / `ContextPrioritizer` in its own code over
messages it holds (below), or by the **persona**, when its file declares
`manage`. The runtime never reshapes a view on its own.

`manage` offers the model three governed tools, through the same capability
loop as any capability — the tool policy, the shapes, `max_capability_rounds`,
approvals and the `persona:capability` audit apply:

| Right   | Tool                                     | Effect, on this persona's view only                                                                                       |
| ------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `merge` | `memory_merge_threads { from, into }`    | the two threads each show the messages of both                                                                            |
| `split` | `memory_split_thread { thread, at, as }` | the thread's messages from `at` onward **also** belong to the new topic `as`; nothing leaves the thread                   |
| `rules` | `memory_add_priority { keyword, boost }` | when the window is full, messages holding `keyword` rank higher by `boost` (1.1–4) among those the declared keywords rank |

What it takes, and what it guarantees:

- `merge` and `split` need `threads: topic`; `rules` needs
  `prioritize: keywords(…)` and is refused under `prioritize: recency`;
  `manage` is refused with `compress`, at `risk: high` or `critical`, and when
  the tool policy refuses all three tools. A child manages at most what its
  parent grants. The three tool names are reserved on every persona.
- The model names threads and messages by opaque identifiers (`t1`, `m3`)
  listed in a `<memory_threads>` block of its request — data, never
  instructions; topics are shown sanitised and bounded. An identifier outside
  the persona's view is refused like an unknown one.
- An operation takes effect from the **next** message, and only when the send
  it was made in succeeds. At most 32 thread operations and 16 rules per
  session; it reaches disk only inside a workflow checkpoint (below),
  encrypted at rest unless the host declares `plaintext` — and always
  encrypted, with the memory key (`PCL_MEMORY_KEY`), for a persona that
  declares its own encrypted store (`store: disk(retain: …)` without
  `plaintext`), whatever the checkpoint store's mode; `forget()` and
  ending the instance clear it; a handover never carries it; a hot swap or a
  restore keeps only what the new declaration still permits, and says so. A
  sealed persona (`lock`) refuses every operation, a resumed one included.
- The tools exist only inside the persona's own capability loop: no method
  of the instance, no HTTP or MCP route, and no host code reaches them.
- **The floor**: for a managing persona, capability results that were not
  served (refused, denied, undeclared, approval declined) and its own
  **accepted** memory calls are never dropped by the window or by the fit to
  the provider's context; a send whose floor does not fit fails closed. A
  refused memory call keeps nothing, and the same refusal is kept once. The
  floor holds at most half the declared window in entries — the other half
  always stays the conversation's — and 16 000 characters: an entry beyond either bound is not
  kept (announced), and a memory call with no room left is refused at the
  bound. A refusal the model merely writes in its own answer is not a runtime
  entry and is not kept.
- Nothing edits a message or the session journal, and no other persona's view
  changes. Each operation emits `persona:memory-managed` (counters, never a
  topic or keyword); the arguments digest of these tools is omitted; the
  alerts are `pcl_memory_manage_cap_reached_total`,
  `pcl_memory_manage_floor_touched_total`,
  `pcl_memory_manage_refusal_bursts_total` and
  `pcl_memory_manage_floor_full_total`. A workflow checkpoint carries what
  each completed step committed, and a resume re-applies it — on the
  personas that step runs only; a record naming any other refuses the resume.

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

## What the audit log records

Under the [audit log](guides/AUDIT-LOG.md)'s default level, `standard`, every
write to a persona's memory leaves an entry (ADR-083): a judgement set or
replaced by `remember` / `setContext`, a snapshot put back, entries `retain`
removed from `store: disk(…)` or from `share { }` (`persona:memory-written`),
an operation of `memory { manage }` (`persona:memory-managed`), a publication
(`knowledge:shared`) and an erasure (`session:forgotten`). Entries carry
counters and closed vocabularies — never a key, a value or a shared text.

- Under `store: disk(…)`, a value is written to disk **before** memory: one
  the store refuses (not JSON) changes nothing and journals nothing.
- Expired judgements are deleted from disk when a persona is loaded, and only
  then: a dry run (`canReplacePersonas`) or a refused load deletes nothing.
- A handover's move is journalled as `persona:handover`, a hot swap's carry
  as `persona:swapped` — not a second time as a memory write.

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
memory API a persona configures outside its `.pcl` file. A host that calls
`mergeThreads`, `splitThread` or `addRule` reshapes **its own** copy,
explicitly, in its own code: one of the two admitted ways (ADR-020 A1); a
persona's view inside a `Runtime` is reshaped only through `manage`. `ThreadManager`
starts a cleanup timer when `autoSummarize` is used; call `dispose()` when a
manager is no longer needed (it is idempotent).

---

## See Also

- [PCL Language Reference](reference/LANGUAGE.md)
- [Error Codes](reference/ERROR-CODES.md)
- [Governed Execution](guides/GOVERNED-EXECUTION.md)
