# PCL Features

**Complete feature overview for PCL (Persona Control Language)**

---

## Core Language (Phase 1) ✅

### Parsing & Analysis

- ✅ Parse PCL files to AST
- ✅ Type checking and semantic analysis
- ✅ Expression evaluator
- ✅ Error recovery and helpful diagnostics

### Runtime System

- ✅ Persona activation and management
- ✅ Team composition
- ✅ Workflow orchestration
- ✅ State management
- ✅ Snapshot and restore

### Capabilities

A persona may ask for a computation the `.pcl` file never contains. The file
declares the **shape**; PCL validates the arguments before the call and the
result after it, applies the persona's tool policy, and bounds the rounds.

- `capability` — the embedding host registers the handler; a missing handler is
  refused at load
- `fn` — the same declaration written as a signature; the code is a file in the
  project's `capabilities/` folder (a TypeScript or JavaScript module, or a
  process in any language speaking JSON on stdin and stdout); a missing file is
  refused at compile time

Both are specified in [Declared capabilities](reference/LANGUAGE.md#declared-capabilities)
(ADR-013, ADR-026).

### AI Provider Support

- ✅ **10 AI providers** supported, each a `pcl run --provider <type>` value
  (ADR-051, `src/runtime/providers/`):
  - Anthropic
  - OpenAI
  - Google Gemini
  - Mistral AI
  - DeepSeek
  - Groq
  - Cohere
  - Azure OpenAI
  - AWS Bedrock
  - Ollama (local models)
  - Plus Mock — a library test double, not one of the 10 the command line
    constructs

### Enterprise Provider Features

- ✅ Automatic health monitoring with circuit breakers
- ✅ Fallback chains with 3 strategies (sequential, health-based, fastest)
- ✅ Rate limiting with token bucket algorithm
- ✅ Cost tracking with pre-configured pricing
- ✅ Support for local LLMs (Ollama) with zero cost

### Registry System

- ✅ 4 backend options:
  - Memory (fast, in-memory)
  - JSON File (portable, git-friendly)
  - SQLite (production-ready)
  - PostgreSQL (enterprise-scale)
- ✅ Full-text search with filters
- ✅ Version management with SemVer
- ✅ Cache systems (Redis, Memory, Multi-layer)
- ✅ CLI with 7 registry commands

---

## IDE Support (Phase 2.1) ✅

### Language Server Protocol (LSP)

- ✅ Full LSP implementation
- ✅ Real-time diagnostics and error detection
- ✅ IntelliSense auto-completion (26 keywords, 13 snippets)
- ✅ Hover documentation (30+ properties)
- ✅ Go to definition (Ctrl+Click)
- ✅ Find all references
- ✅ Document outline/symbols
- ✅ Auto-formatting
- ✅ Quick fixes for an unknown persona (`E_TYPE_002`) and for an unbounded feedback loop, loop or escalation (`E_SEMANTIC_011`); no refactorings
- ✅ Symbol renaming

### VSCode Extension

- ✅ Syntax highlighting
- ✅ Code snippets
- ✅ Error squiggles
- ✅ IntelliSense integration

---

## Skills Ecosystem (Phase 2.2) ✅

### Compatibility

- ✅ **100% compatible** with [Agent Skills](https://agentskills.io) specification
- ✅ **95% compatible** with [Claude Code](https://code.claude.com/docs/en/skills) SKILL.md format

### Features

- ✅ Import skills from agentskills.io and Claude Code
- ✅ Bidirectional skill conversion (PCL ↔ SKILL.md)
- ✅ Skill loader for YAML frontmatter + Markdown
- ✅ Progressive disclosure pattern
- ✅ Multi-file skills support
- ✅ Skill dependency resolution
- ✅ Skill composition patterns

---

## Model Context Protocol (Phase 3.3) ✅

### MCP Integration

- ✅ **`pcl serve mcp <file.pcl>`** - compiles a file and serves it to an MCP client over stdio
- ✅ **Tools** - `persona_list`, `persona_get`, `team_list`, `team_get`, `workflow_list` always;
  `persona_execute`, `team_execute`, `workflow_run` only when a provider API key
  (`ANTHROPIC_API_KEY` or `OPENAI_API_KEY`) is in the environment
- ✅ **Arguments validated** before anything runs (required, no coercion, bounded sizes, undeclared arguments refused)

### Transport

- ✅ **stdio** is the only server transport. Remote MCP over HTTP is not provided.
- A client-side `StreamableHttpTransport` exists in `@pcl/sdk/mcp` to connect `PclMcpClient` to a remote MCP server.

### Resources

- ✅ `pcl://persona/<name>` and `pcl://team/<name>` - one per loaded persona and team
- No prompts, no logging capability, no subscriptions.

See the [MCP Integration Guide](MCP_INTEGRATION_GUIDE.md).

---

## Observability (Phase 3.4) ✅

### Metrics

- ✅ Counter, gauge, histogram metrics
- ✅ OpenTelemetry integration
- ✅ Prometheus exporter
- ✅ Custom metric collection

### SLO Tracking

- ✅ Error budget calculation
- ✅ Burn rate monitoring
- ✅ SLO violation alerts
- ✅ Historical tracking

### Tracing

- ✅ Distributed tracing
- ✅ Span management
- ✅ Context propagation
- ✅ Performance profiling

### Health Checks

- ✅ Liveness probes
- ✅ Readiness probes
- ✅ Dependency health
- ✅ Circuit breaker status

### Logging

- ✅ Structured logging
- ✅ Log levels (debug, info, warn, error)
- ✅ Semantic conventions (OpenTelemetry)
- ✅ Context enrichment

---

## CLI Tools ✅

### Core Commands

```bash
pcl parse <file>     # Parse PCL → AST
pcl check <file>     # Type check PCL file
pcl repl             # Interactive REPL
pcl gen <file>       # Code generation
```

### Registry Commands

```bash
pcl registry init --backend json-file  # Initialize registry
pcl registry create <file>       # Add persona
pcl registry search <query>      # Search personas
pcl registry list                # List all personas
pcl registry info <id|slug>      # View details
pcl registry publish <id|slug>   # Publish persona
pcl registry delete <id|slug>    # Delete persona
```

### Skills Commands

```bash
pcl skill create <name>   # Write a new SKILL.md from a template
pcl skill wizard          # Same, interactively
pcl skill lint <file>     # Lint a skill for best practices and quality
pcl skill validate <file> # Validate against agentskills or claude-code
pcl skill compile <file>  # Compile, print hash and token/example counts
pcl skill optimize <file> # Rewrite to spend fewer tokens
pcl skill test <file>     # Check examples and declared dependencies
pcl skill install <ref>   # Install from the standard library or registry
pcl skill publish <file>  # Publish to the registry
pcl skill search [query]  # Search the registry
```

The subcommand is `skill`, singular. `pcl skill test` checks a skill's example
blocks and dependencies; it does not execute them.

### Build Commands

```bash
pcl gen <file> --target prompt        # The system prompt the runtime sends
pcl gen <file> --target typescript    # Transpile to TypeScript
pcl gen <file> --target json          # Generate JSON document
pcl build --target prompt             # Build the pcl.json project (no file argument)
```

### Shell Completions

- ✅ Bash
- ✅ Zsh
- ✅ Fish
- ✅ PowerShell

---

## Code Generation ✅

### Supported targets — six, and the list is closed (ADR-022)

| `-t`         | Produces                                           |
| ------------ | -------------------------------------------------- |
| `prompt`     | the system prompt the runtime sends, byte for byte |
| `typescript` | typed code against `@pcl/sdk/runtime`              |
| `javascript` | the same, untyped                                  |
| `json`       | the PCL-native document schema — also an **input** |
| `yaml`       | the same, in YAML — also an **input**              |
| `markdown`   | documentation                                      |

> **"11 languages total" was withdrawn on 2026-10-16.** `python`, `go`,
> `rust`, `java`, `csharp`, `ruby`, `php` and `shell` answered
> `Unknown target`, and were never built for a reason worth stating: a
> generation target exists to produce an artefact that a **runtime
> consumes**, and there is no PCL runtime in those languages — nor will there
> be, since a second implementation would be a second source of truth about
> what a persona is.
>
> Without a runtime, a `python` target could only emit an inert structure,
> which `json` and `yaml` already do better — they are inputs too, so the
> round trip is tested.
>
> **What is true**: PCL is language-agnostic through those universal formats,
> and the generated prompt can be sent from anywhere. What does **not** cross
> the boundary is the governed runtime — contracts, gates, failure policies,
> bounds. See [MULTI-LANGUAGE.md](guides/MULTI-LANGUAGE.md).

### Multi-Target Generation

- ✅ Generate multiple targets simultaneously
- ✅ Target-specific optimizations
- ✅ Consistent behavior across targets

---

## Type System

### Built-in types

- `String`, `Int`, `Float`, `Bool`, `Void`, `Never`, `Any`, `Unknown`

### Composite types

- `Array<T>` and `T[]`
- Union types: `T1 | T2`
- Intersection types: `T1 & T2`
- Object shapes: `{ name: String, age: Int? }`
- Named types: `type Id = String`; a declared persona can be named as a type

### Capability shapes

- A `capability` or `fn` carries `String`, `Int`, `Float`, `Bool` and `Array<T>`
  of those, each optional with `?` — the vocabulary a tool schema can express

### Not types

`Map`, `Set`, `Tuple`, `Option` and `Result` are reserved words, not types.
Literal types do not parse, function types are refused (`E_PARSE_003`), and a `type` with type parameters
does not resolve them. See the [Language Reference](reference/LANGUAGE.md#type-system).

---

## Merge Strategies

### Primary

- Lead persona decides, others advise

### Consensus

- Synthesize all perspectives

### Majority

- Weighted voting

### Debate

- Visible deliberation

### Compare

- Side-by-side comparison

### Chain

- Sequential transformation

---

## Testing Infrastructure ✅

### Test Suite

Counts and coverage are not quoted here: a number without its date and the
command that produced it cannot be checked, and these drifted (this page said
5,720 tests while the suite had grown past 8,000). Measure them on your
checkout:

```bash
npx vitest run                  # the whole suite
npx vitest run --coverage       # coverage, with the enforced thresholds
```

### Module Coverage

Each module has its own test directory; run one with `npx vitest run tests/<dir>`:

- LSP (`tests/lsp`)
- Observability (`tests/observability`)
- Registry (`tests/registry`)
- AI providers (`tests/providers`, `tests/runtime/providers`)
- CLI (`tests/cli`)
- HTTP registry server (`tests/http`)
- MCP (`tests/mcp`)
- Code generation (`tests/codegen`)
- Parser and compiler (`tests/parser`, `tests/semantic`)

### Testing Tools

- ✅ Vitest with V8 coverage
- ✅ Parallel test execution
- ✅ Coverage reporting (HTML, LCOV, JSON)
- ✅ Codecov integration
- ✅ CI/CD automation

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

## Roadmap

### ✅ v1.0 — Core (Q2 2025) - COMPLETE

- EBNF Grammar specification
- Lexer implementation
- Parser implementation
- Type checker
- Runtime engine
- CLI tool

### ✅ v2.0 — Ecosystem (Q4 2025) - IN PROGRESS

- Package manager (pclpkg)
- Language Server Protocol
- VS Code extension
- Build system

### 🔄 v3.0 — Scale (Q2 2026) - IN PROGRESS

- Multi-provider support ✅
- MCP integration ✅
- Distributed execution
- Enterprise security

### 📅 v4.0 — Maturity (Q4 2026)

- AI-native features
- Visual programming
- Marketplace

---

## Production Readiness

**Current Status:** 🟡 APPROACHING PRODUCTION READY

- **Production Score:** 78/100 (+33 from Jan 2023)
- **Timeline to Production:** 4-8 weeks
- **Safe for:** Development, prototyping, internal tools, beta testing

**Production-Ready Modules:**

- ✅ LSP (Language Server)
- ✅ Observability
- ✅ AI Providers
- ✅ Registry
- ✅ CLI Tools

---

## Learn More

- **[Getting Started](guides/GETTING-STARTED-CURRENT.md)** - Start here
- **[Core Concepts](CORE_CONCEPTS.md)** - Understand the fundamentals
- **Type System _(not written)_** - Type safety in PCL
- **Commands Reference _(not written)_** - CLI command guide
- **[Provider Guide](PROVIDERS.md)** - AI provider integration
- **[Skills Guide](skills/SKILLS_INTEGRATION_GUIDE.md)** - Build and use skills
- **[MCP Integration](MCP_INTEGRATION_GUIDE.md)** - Expose personas as services

---

**Last Updated:** 2026-02-02
**Version:** 26.2.2
