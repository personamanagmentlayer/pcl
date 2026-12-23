# PCL Documentation

**PCL (Persona Control Language)** is a declarative language for governed AI
persona orchestration. A `.pcl` file declares personas, the teams and workflows
that combine them, and the limits they work within; a compiler checks it in
strict phases; a TypeScript runtime executes it, mediating every model call a
provider adapter makes and enforcing what the file declared.

A `.pcl` file never contains code. PCL accepts a construct only when its
worst-case cost and its observable effect can be decided at compile time — so
every loop carries a bound, every failure policy is a declaration, and a file
that arrives from a registry is data, not something to execute
([The language boundary](reference/LANGUAGE.md#the-language-boundary)).

This page is the way in. Read the first section in order; use the rest by task.
[INDEX.md](INDEX.md) lists every page, generated from the files that exist.

---

## 1. Start here

1. **[Quick Start](QUICK_START.md)** — a file checked, evaluated offline, run
   against a provider and from TypeScript, in about five minutes.
2. **[Installation](INSTALLATION.md)** — npm or source, shell completions,
   credentials, an editor.
3. **[Getting Started: Writing Personas](guides/GETTING-STARTED.md)** — what
   goes into a persona, building on another one, what you can produce from a
   file, reading errors.
4. **[Core Concepts](CORE_CONCEPTS.md)** — personas, teams, workflows, skills,
   constraints, routing, state and failure handling, and how they fit.

Runnable examples, each with the command that tries it, are listed in
[examples/README.md](../examples/README.md).

## 2. Reference

| Page                                            | What it is                                                                        |
| ----------------------------------------------- | --------------------------------------------------------------------------------- |
| [Language Reference](reference/LANGUAGE.md)     | Every construct: grammar, semantics, diagnostics, effect on each target           |
| [Syntax quick reference](reference/SYNTAX.md)   | The common shapes on one page                                                     |
| [Error Codes](reference/ERROR-CODES.md)         | Every diagnostic, with an example and its fix                                     |
| [Commands](reference/COMMANDS.md)               | The command language for a live runtime: `pcl repl`, `pcl cmd`, `Runtime.execute` |
| [Persona formats](reference/PERSONA-FORMATS.md) | A persona written in YAML, JSON or Markdown instead of `.pcl`                     |

## 3. Guides, by task

**Govern what a persona may do**

- [Governed Execution](guides/GOVERNED-EXECUTION.md) — a host running workflows: gates, verifiers, retry, escalation, transactions
- [Access control](guides/ACCESS-CONTROL.md) — rules on the resources a capability call touches
- [The sealed audit log](guides/AUDIT-LOG.md) — one content-free entry per governed effect
- [Composition and inheritance](guides/COMPOSITION.md) — sharing governed parts with `requires(...)` and `extends`
- [Governance Model](GOVERNANCE_MODEL.md) — every control, what enforces it, and what is not built

**Compose skills**

- [Skills Integration Guide](skills/SKILLS_INTEGRATION_GUIDE.md) — start here: declaring, describing and referencing skills, and how a name is resolved
- [Persona Building Guide](PERSONA_BUILDING_GUIDE.md) — choosing skills from the standard library for a persona
- [Skill Authoring Guide](skills/SKILL-AUTHORING-GUIDE.md) · [Publishing a skill](skills/SKILL-PUBLISHING.md) · [Skills CLI](skills/CLI-USAGE.md) ([quick reference](quickref/SKILLS-CLI-QUICK-REF.md))
- [Agent Skills compatibility](skills/AGENT-SKILLS-COMPATIBILITY.md) · [Claude Code compatibility](skills/CLAUDE-CODE-COMPATIBILITY.md) — what is applied and what is carried

**Run and serve personas**

- [Providers Guide](providers/README.md) — the ten provider types, choosing one in a file, credentials ([quick reference](providers/quick-reference.md) · [troubleshooting](providers/troubleshooting.md) · [migration](providers/migration.md))
- [MCP Integration Guide](MCP_INTEGRATION_GUIDE.md) — `pcl serve mcp` for an MCP client ([protocol reference](mcp/README.md))
- [Running personas over HTTP](guides/EXECUTE-ROUTE.md) — `POST /api/v1/execute`
- [Connecting PCL to other software](AI_PLATFORM_INTEGRATION.md) — the three ways in, and what is not provided
- [Multi-Language Integration](guides/MULTI-LANGUAGE.md) — using PCL from Python, Go, Rust or any language
- [The Python SDK](guides/PYTHON-SDK.md) — the one engine as a subprocess of a Python program; built from source, not on PyPI yet
- [Memory & Context](MEMORY_CONTEXT.md) — what a persona sees, keeps and shares
- [Prompts in files, and grounded answers](guides/PROJECT-TEXT-AND-RETRIEVAL.md)
- [Hot reload and persona swapping](guides/HOT-RELOAD.md)

**Registry and projects**

- [Registry Usage Guide](guides/REGISTRY-USAGE.md) ([quick reference](quickref/REGISTRY-QUICK-REF.md))
- [Build System & Package Manager](BUILD-SYSTEM.md) ([quick reference](quickref/BUILD-QUICK-REF.md))

**Observe**

- [Observability Guide](OBSERVABILITY.md) — metrics, tracing, SLOs, health probes
- [Event System Guide](guides/EVENT-SYSTEM.md) — subscribing to the runtime's events

**Edit**

- [Editor Support](guides/EDITORS.md) — VS Code, Neovim, Emacs, JetBrains and tree-sitter, all driven by `pcl-lsp`

**Migrate**

- [Bounded feedback loops and verified constraints](guides/MIGRATION-BOUNDED-FEEDBACK-LOOPS.md)
- [Re-signing for AST version 2](guides/SIGNATURE-MIGRATION.md)
- Every other breaking change carries its migration in the [CHANGELOG](../CHANGELOG.md).

## 4. The library API

For a TypeScript host that embeds PCL (`@pcl/sdk`):

- [Parser](api/PARSER.md) · [Semantic Analyzer](api/SEMANTIC.md) · [Code Generator](api/CODEGEN.md)
- [Events](api/EVENTS.md) — the `RuntimeEvent` union
- [Registry](api/REGISTRY-SYSTEM.md)
- [Skill runtime](skills/SKILL_RUNTIME.md) — `@pcl/sdk/skills`

`parse()` and `analyze()` return `ok: true` even when they produced
diagnostics: always inspect `value.errors`.

## 5. Understanding PCL

- [Features](FEATURES.md) — what PCL does today, area by area, with links to each specification
- [How PCL Works](HOW_PCL_WORKS.md) — the compiler and the runtime inside
- [Standards compliance](STANDARDS-COMPLIANCE.md) — what is implemented of common engineering practice (RFC 7807, OpenTelemetry, SLOs), with no certification

PCL holds no certification and claims conformance to no standard or regulation;
see [Standards and compliance](FEATURES.md#standards-and-compliance).

## 6. Working on PCL itself

- [CONTRIBUTING.md](../CONTRIBUTING.md) and [Project Structure](PROJECT-STRUCTURE.md)
- [Grammar Update Guide](guides/GRAMMAR-UPDATES.md) — adding a language feature across the grammar, the parser and the tooling
- [Testing Architecture](guides/TESTING-ARCHITECTURE.md) — `scripts/` versus `tests/`
- [VS Code Setup for Contributors](guides/VSCODE-SETUP.md)

---

Documentation is licensed under [CC BY 4.0](../LICENSE-DOCS); code under
[Apache 2.0](../LICENSE).
