# PCL Features

What PCL does today, grouped by area. Each line points to the page that
specifies it; that page, not this one, is the reference. Nothing here is a
plan: a capability that is proposed but not built is named as such, with its
status.

---

## The language

PCL is a declarative language: a `.pcl` file declares personas and how work
flows between them, and contains no code. It accepts a construct only when its
worst-case cost and its observable effect can be decided at compile time
([The language boundary](reference/LANGUAGE.md#the-language-boundary),
ADR-025). Bounded control flow exists — `loop … times N`, `A <->(N) B`,
`when:`, `gate()`, `on_failure` — unbounded or opaque control flow does not.

- **Personas** — intent, tone, depth, tier, model, constraints, contracts,
  inheritance with `extends` (a contract is never inherited) and composition
  with `requires(...)`. [Persona Declaration](reference/LANGUAGE.md#persona-declaration),
  [Composition and inheritance](guides/COMPOSITION.md)
- **Teams** — twelve merge modes that pick or combine answers, plus
  `merge: custom(Name)` implemented in your project.
  [Merge modes](reference/LANGUAGE.md#merge-modes)
- **Workflows** — sequence, parallel, choice, background, bounded feedback
  loops, accumulation, composition, gates and declarative failure policies
  (`retry`, `timeout`, `fallback`, `when`, `on_failure`).
  [Workflow Declaration](reference/LANGUAGE.md#workflow-declaration)
- **Routers, experiments, state machines** — declarative selection; arms with
  fixed shares, each caller assigned by hash and never by a draw; finite states
  with bounded transitions.
  [Routers](reference/LANGUAGE.md#routers),
  [Experiments](reference/LANGUAGE.md#experiments),
  [State machines](reference/LANGUAGE.md#state-machines)
- **Declared capabilities** — a computation a persona may call is a signature:
  `fn` (implemented by a file in the project's `capabilities/` folder) or
  `capability` (implemented by the host). Arguments and results are validated
  on every call, rounds are bounded.
  [Declared capabilities](reference/LANGUAGE.md#declared-capabilities)
- **Skills** — reusable instruction blocks: declared in PCL or read from a
  `SKILL.md`, described with `skills { }`, referenced with `skills: [ … ]`.
  A bare name in the brackets is looked up in the project, then the standard
  library, then — only when `pcl.json` configures one — a registry, whose
  skills are pinned by SHA-256 in `pcl-lock.json` on first use and can be
  required to carry an organisation's signature.
  [Skills Integration Guide](skills/SKILLS_INTEGRATION_GUIDE.md)
- **Persona metadata** — `meta { }` states who wrote a persona, under which
  licence, and when; never in the prompt, never inherited, covered by the
  signature. `pcl stamp` writes `modified`. [Metadata](reference/LANGUAGE.md#metadata-meta)
- **Types** — primitives, arrays, unions, intersections, object shapes,
  literal types, `enum`, `Map`, `Set`, `Tuple`, `Option`, `Result`.
  [Type System](reference/LANGUAGE.md#type-system)
- **Names and modules** — `const` folded at compile time, `param` (a persona
  variant chosen from an `enum`), `slot` (an agent template filled by the
  host), `module`, `export`, `import` of project files.
  [Named values](reference/LANGUAGE.md#named-values-const),
  [Imports](reference/LANGUAGE.md#imports)
- **Four input formats** — a persona can be written in `.pcl`, YAML, JSON or
  Markdown. [Persona definition formats](reference/PERSONA-FORMATS.md)
- **Diagnostics** — every error and warning has a code, a span and a
  suggested fix. [Error codes](reference/ERROR-CODES.md)

## Governance

The controls a persona declares and the runtime enforces. What each one
does — and does not — is stated in [Standards and compliance](#standards-and-compliance)
below and in the [Governance Model](GOVERNANCE_MODEL.md).

- **Tool policy and capability bounds** — a tool outside the policy is never
  offered. [Declared capabilities](reference/LANGUAGE.md#declared-capabilities)
- **Resource access rules** — `access { }` decides each resource argument
  before the host's handler runs. [Access control](guides/ACCESS-CONTROL.md)
- **The lock** — a sealed persona refuses reconfiguration.
  [The lock](reference/LANGUAGE.md#the-lock)
- **Human approval** — `approval { }` names who decides and within what
  time. [Approval](reference/LANGUAGE.md#approval)
- **Risk classification** — `risk:` with the proofs each level requires.
  [Risk](reference/LANGUAGE.md#risk)
- **Deterministic gates** — a workflow step passes only on a verifier's
  evidence (a process or a container), never on a model's opinion.
  [Governed execution](guides/GOVERNED-EXECUTION.md)
- **Signed personas** — `pcl keygen`, `pcl sign`, `pcl verify`: detached
  hybrid signatures (Ed25519 and ML-DSA-65) covering the persona and the
  skills it composes. [Signature migration](guides/SIGNATURE-MIGRATION.md)
- **Sealed audit log** — one entry per governed effect, every write to a
  persona's memory included, content-free, verified and sealed with
  `pcl audit`. [The sealed audit log](guides/AUDIT-LOG.md)

## Running personas

- **Runtime** — `Runtime.load` installs only a program `analyze()` accepted
  (ADR-080). [Loading a program into a runtime](reference/LANGUAGE.md#loading-a-program-into-a-runtime)
- **Ten provider types** — Anthropic, OpenAI, Google Gemini, Mistral,
  DeepSeek, Groq, Cohere, Azure OpenAI, AWS Bedrock, Ollama; fallback,
  routing and ensembles across them; model tiers and prompt caching.
  [Providers Guide](providers/README.md)
- **One system prompt** — the prompt `pcl gen -t prompt` prints is the prompt
  the runtime sends, byte for byte (ADR-045).
- **Budgets and context** — token budgets reserved before a call, context
  trimming, conversation memory on both sides.
  [Memory & Context](MEMORY_CONTEXT.md)
- **Offline evaluation** — `pcl eval` replays a workflow against scripted
  responses: no key, no network, deterministic.
  [Quick Start](QUICK_START.md#3-run-it-without-a-provider)
- **Hot reload and persona swap** — edit, save, keep the conversation.
  [Hot reload](guides/HOT-RELOAD.md)
- **Prompts in files and grounded answers** — text read from project files,
  retrieval of passages before each message.
  [Prompts in files](guides/PROJECT-TEXT-AND-RETRIEVAL.md)
- **Command language** — operate a live runtime from `pcl repl`, `pcl cmd` or
  `Runtime.execute`, including the PQL query language.
  [Command reference](reference/COMMANDS.md)

## Serving

- **MCP** — `pcl serve mcp <file>` serves a file's personas, teams and
  workflows to an MCP client over stdio. stdio is the only server transport.
  [MCP Integration Guide](MCP_INTEGRATION_GUIDE.md)
- **HTTP** — `pcl serve http` starts the registry API on 127.0.0.1,
  authorized per object and per function; with `--program`, also
  `POST /api/v1/execute`. [Running personas over HTTP](guides/EXECUTE-ROUTE.md)
- **Other languages** — no runtime outside TypeScript: another language reads
  the JSON or YAML documents, or calls the HTTP execution route.
  [Multi-Language Integration](guides/MULTI-LANGUAGE.md)

## Registry, packages and skills

- **Registry** — five backends (memory, JSON file, SQLite, PostgreSQL,
  MongoDB), full-text search (optionally Elasticsearch), versions that can be
  yanked, organisation-owned scoped names, accounts for the HTTP server,
  export and import. [Registry Usage Guide](guides/REGISTRY-USAGE.md)
- **Projects** — `pcl init`, `pcl build`, `pcl install`, with `pcl.json` and
  a committed `pcl-lock.json`. [Build System](BUILD-SYSTEM.md)
- **Standard library** — 203 skills under `stdlib/`, composed by name.
  [Skills Integration Guide](skills/SKILLS_INTEGRATION_GUIDE.md)
- **SKILL.md interoperability** — import, export and lossless conversion
  between PCL and the Agent Skills and Claude Code formats; fields PCL does
  not act on are carried, never dropped.
  [Agent Skills](skills/AGENT-SKILLS-COMPATIBILITY.md),
  [Claude Code](skills/CLAUDE-CODE-COMPATIBILITY.md)

## Tooling

- **CLI** — `pcl check`, `fmt`, `gen`, `run`, `eval`, `repl`, `serve`,
  `registry`, `skill`, `sign`, `audit` and more; an option a command does not
  take is refused, never ignored. [Command reference](reference/COMMANDS.md)
- **Code generation** — seven targets, and the list is closed (ADR-022,
  amended by ADR-073 for `python`):

  | `-t`         | Produces                                            |
  | ------------ | --------------------------------------------------- |
  | `prompt`     | the system prompt the runtime sends, byte for byte  |
  | `typescript` | typed code against `@pcl/sdk/runtime`               |
  | `javascript` | the same, untyped                                   |
  | `json`       | the PCL-native document schema — also an **input**  |
  | `yaml`       | the same, in YAML — also an **input**               |
  | `markdown`   | documentation                                       |
  | `python`     | the program's **types** for a Python host: no logic |

  `python` emits types only, for the Python SDK. The SDK is a native host
  around the one TypeScript engine, which runs as its subprocess; it is
  **not** a second implementation of PCL. The SDK is in the repository and
  builds from source. It is not published on PyPI, and its design record
  (ADR-073) is still **Proposed** (2026-12-20). There is no Go, Rust or other
  language target. [Python SDK](guides/PYTHON-SDK.md) ·
  [Code Generator API](api/CODEGEN.md)

- **Language server** — `pcl-lsp`: diagnostics, completion, hover, go to
  definition, references, symbols, formatting, rename, semantic tokens,
  folding and quick fixes. Configurations for VS Code, Neovim, Emacs,
  JetBrains and a tree-sitter grammar. [Editor Support](guides/EDITORS.md)
- **Shell completions** — Bash, Zsh, Fish, PowerShell (`pcl completion`).
  [Installation](INSTALLATION.md#1-shell-completions)

## Observability

- **Events** — one typed `RuntimeEvent` union for every decision; summaries
  carry identifiers and digests, not content. [Events](api/EVENTS.md)
- **Tracing, metrics, SLOs, health probes** — OpenTelemetry workflow spans,
  Prometheus-named metrics, error budgets, liveness and readiness routes.
  [Observability Guide](OBSERVABILITY.md)

---

## Standards and compliance

**PCL makes no system compliant; it provides mechanisms whose evidence is
verifiable.** It holds no certification and claims conformance to no standard or
regulation — no ISO/IEC 27001, 42001 or 23894, no EU AI Act, no OWASP list, no
NIST publication, and no ARAL conformance profile. A standard names outcomes for
an organisation; a language can only offer controls an assessor can inspect.

The controls that exist, each with the document that states exactly what it does
and what it does not:

| Mechanism                               | What it gives an assessor                                                                                                                             | Where it is specified                                                                                          |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Access rules (`access { }`)             | a resource argument of a capability call is decided by rule before the host's handler runs; every decision is an event carrying a digest of the value | [Access control](guides/ACCESS-CONTROL.md)                                                                     |
| The lock                                | a sealed persona refuses reconfiguration, and each refusal is an event                                                                                | [The lock](reference/LANGUAGE.md#the-lock)                                                                     |
| Contracts (`verify`, bound constraints) | a generation is checked by a verifier the host registered; a violation is a `persona:contract-failed` event, never silent                             | [Constraint Block](reference/LANGUAGE.md#constraint-block), [Governed execution](guides/GOVERNED-EXECUTION.md) |
| Declared capabilities and tool policy   | arguments and results validated against declared shapes, a tool outside the policy never offered, a bound on rounds                                   | [Declared capabilities](reference/LANGUAGE.md#declared-capabilities)                                           |
| Deterministic gates and run records     | a workflow step passes only on a verifier's evidence; `createRunRecorder` writes one content-free record per finished run                             | [Governed execution](guides/GOVERNED-EXECUTION.md)                                                             |
| The event stream                        | every decision above is a typed event; summaries carry identifiers and digests, not content                                                           | [Events](api/EVENTS.md)                                                                                        |

What the codebase implements of common engineering practice (RFC 7807 errors,
OpenTelemetry, SLO tracking) is described, with its caveats, in
[Standards compliance](STANDARDS-COMPLIANCE.md). None of it is certified, and no
conformance suite from any standard body has been run against it.

---

## Measuring it yourself

Test counts and coverage are not quoted on this page: a number without the
date and the command that produced it cannot be checked. Run them on your
checkout:

```bash
npx vitest run              # the whole suite
npx vitest run --coverage   # coverage, with the enforced thresholds
```
