# src/access

> Resource authorization (ADR-015): what a persona's capabilities may be **called with**. One pure module — canonicalisation, the closed predicate vocabulary, containment, policy compilation, inheritance narrowing, the decision — shared by the parser, the analyzer, the loader, the runtime, every codegen target, `explain` and the LSP, so none of them can decide differently from the others.

## Role in the pipeline

Not a phase. A model-produced resource crosses PCL's boundary in one place — a capability argument, after shape validation and before the handler runs — and the decision taken there (`src/runtime/access.ts`) is `decideAccess` from this module. Everything upstream (the grammar's words, the analyzer's refusals, the document spelling) reads the same vocabulary and compiles policies with the same functions. No I/O: what needs I/O (resolvers, the request-stage verifier) is the runtime's.

## Entry points

| file                   | what it exports                                                                                                                                                             |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vocabulary.ts`        | the closed lists: kinds, resource types, predicates per kind, settings, outcomes, bounds                                                                                    |
| `canonical.ts`         | one canonicaliser per type (`canonicalPath`, `canonicalUrl`, `canonicalHost`, …) — the control                                                                              |
| `regex.ts`             | `LinearRegex`: the `matches` fence (refusal by construct) and the Thompson-NFA matcher under a step budget                                                                  |
| `predicate.ts`         | `compileClause`, `evaluateClause`, `clauseContains` / `ruleContains` (containment, `'undecided'` for regex), glob, CIDR, private networks                                   |
| `policy.ts`            | `AccessPolicy` — the plain-data policy every consumer shares; naming and description helpers                                                                                |
| `from-ast.ts`          | `accessPolicyFromDeclaration`: the grammar's nodes to a policy, with a span for every position                                                                              |
| `compile.ts`           | `compileAccessPolicy`: the D5 checks (`067`–`071`, `100`) and the compiled form the runtime enforces                                                                        |
| `narrow.ts`            | `narrowAccessPolicy`: inheritance only narrows (D8, `072`)                                                                                                                  |
| `governed.ts`          | `ungovernedArguments`, `kindsGoverned`: the two halves of `066`                                                                                                             |
| `decide.ts`            | `decideAccess`: canonicalise → deny → allow → refuse, plus the resolvers still owed                                                                                         |
| `shape.ts`             | resource-typed capability fields (`Path<read>`, `Resource<K>`) and their JSON schema                                                                                        |
| `resolver-registry.ts` | the resolver contract, `ResolverRegistry`, and `mergeResolverSources` — the one rule that an id from two sources (built-in, project, host) is refused (A17)                 |
| `resolvers/`           | the two shipped resolvers, `fs.realpath-inside-root` and `net.resolves-public` — **the only I/O in this module**, imported by the runtime and never by the pure files above |
| `prompt.ts`            | `buildAccessPrompt` (runtime and prompt target, one text) and `describeAccessSurface` (`explain`, Markdown)                                                                 |

## Consumed by

`src/parser/index.ts` (the predicate words), `src/semantic/access.ts` and `src/semantic/index.ts`, `src/compose/persona-inheritance.ts` (`EffectivePersona.access`), `src/loader/access-builder.ts` and `src/loader/capability-builder.ts`, `src/runtime/access.ts`, `src/runtime/index.ts` and `src/runtime/capabilities.ts`, `src/codegen/index.ts`, `src/commands/families/observability.ts` (`explain`), `src/lsp/access-assist.ts`.

## Depends on

`src/ast` (types only, in `from-ast.ts`, `governed.ts`, `shape.ts`) and `src/types` (`Span`, `VERIFIER_ID_PATTERN`). Nothing from the runtime, the loader or the analyzer: the dependency points one way, into this module. `resolvers/` alone adds `node:fs/promises` and `node:dns/promises`.

## Published surface

Not a package subpath. A host meets it through the runtime: `ResolverRegistry`, `ResourceResolver`, `ResolverRequest`, `ResolverVerdict`, `AccessDecisionRecord` from `@pcl/sdk/runtime`.

## Tests

`tests/access/` (canonical corpora with idempotence fuzzing and a `node:path` differential, the regex fence and budget, the predicate and containment matrix, the decision order, compilation and narrowing); the integration through every consumer is in `tests/semantic/access.test.ts`, `tests/parser/access-grammar.test.ts`, `tests/loader/access-round-trip.test.ts`, `tests/runtime/access.test.ts`, `tests/codegen/access-targets.test.ts`, `tests/commands/explain-access.test.ts`, `tests/lsp/access-assist.test.ts`, `tests/eval/access-replay.test.ts`.
