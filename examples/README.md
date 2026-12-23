# PCL examples

Runnable examples for this repository. To learn PCL, start with the
[Quick Start](../docs/QUICK_START.md); come back here for complete files to read
and run.

Every `.pcl`, `.yaml` and persona `.md` file below is checked by
`tests/examples/examples-compile.test.ts` on every suite run, and its list of
exceptions is empty. The commands were run from the repository root on
2026-12-20 against `npm run build`; in a clone, `pcl` is
`node dist/cli/index.js` (or run `npm link` once). Nothing listed as **offline**
needs an API key or a network connection.

## Files you can check and compile

| File                                                                   | What it shows                                                                                                                | Try                                                                                        |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| [`personas/`](personas/)                                               | governed personas, an ARAL manifest, `access { }`, and the same language read from YAML and Markdown                         | see [personas/README.md](personas/README.md)                                               |
| [`workflows/advanced-operators.pcl`](workflows/advanced-operators.pcl) | every workflow operator in one file that compiles                                                                            | `pcl check examples/workflows/advanced-operators.pcl`                                      |
| [`showcase/showcase.pcl`](showcase/showcase.pcl)                       | one security-review pipeline: personas, a team, a workflow, a router, providers, and two `fn` implemented in `capabilities/` | `pcl check showcase.pcl` from `examples/showcase/` (its `pcl.json` marks the project root) |

## Scripts that run a persona offline

| Example                                                            | What it shows                                                                                                                                                                          | Run (offline)                                                                             |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [`eval/`](eval/)                                                   | a governed code review — gates, a diagnosis persona, fast tier with prompt caching — replayed against scripted responses                                                               | `pcl eval examples/eval/suite.json`                                                       |
| [`agent-demo/`](agent-demo/)                                       | a bounded autonomous coding agent: capabilities, tool policy, `access { }`, `approval { }`, a round bound                                                                              | `npx tsx examples/agent-demo/prove-the-frame.ts` — see [its README](agent-demo/README.md) |
| [`uses case/dependency-triage/`](<uses case/dependency-triage/>)   | triaging a vulnerability advisory: two personas, a gate, a cost known before the run (README in French)                                                                                | `npx tsx "examples/uses case/dependency-triage/triage.ts" --offline`                      |
| [`uses case/ai-agent-assistant/`](<uses case/ai-agent-assistant/>) | what keeps an agent inside its frame: nine scenarios where a scripted model misbehaves and PCL refuses (README in French)                                                              | `npx tsx "examples/uses case/ai-agent-assistant/agent.ts" --list`                         |
| [`memory-demo.ts`](memory-demo.ts)                                 | the memory and context primitives (`MemoryStorage`, `ContextPrioritizer`, `SemanticDeduplicator`, `ThreadManager`, `KnowledgeSharing`) composed directly, as the runtime composes them | `npx tsx examples/memory-demo.ts`                                                         |

`agent-demo/live-call.ts`, the non-offline modes of the two `uses case/`
scripts and [`runtime-providers.ts`](runtime-providers.ts) call a real provider:
they need the provider's API key in the environment and cost money. They were
not run for this page.

## Where to go next

- [Getting Started: Writing Personas](../docs/guides/GETTING-STARTED.md)
- [Core Concepts](../docs/CORE_CONCEPTS.md)
- [Language Reference](../docs/reference/LANGUAGE.md)
