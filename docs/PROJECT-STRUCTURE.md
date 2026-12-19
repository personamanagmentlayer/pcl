# PCL Project Structure

This document describes the organization of the PCL project directory.

## Root Directory (Professional & Clean)

The root directory contains only essential project files:

```
pcl/
├── README.md              # Main project documentation
├── CHANGELOG.md           # Version history
├── CONTRIBUTING.md        # Contribution guidelines
├── QUICKSTART.md          # Quick start guide
├── LICENSE                # Apache 2.0 license
├── LICENSE-DOCS           # Documentation license
├── NOTICE                 # Copyright notices
├── package.json           # NPM package configuration
├── package-lock.json      # Dependency lock file
├── tsconfig.json          # TypeScript configuration
├── vitest.config.ts       # Test configuration
└── .editorconfig          # Editor configuration
```

## Documentation (`docs/`)

All project documentation is organized in the `docs/` directory:

```
docs/
├── api/                   # API documentation
│   ├── PARSER.md
│   ├── SEMANTIC.md
│   ├── CODEGEN.md
│   └── REGISTRY-SYSTEM.md
├── guides/                # User guides
│   ├── GETTING-STARTED.md
│   ├── VSCODE-SETUP.md
│   ├── QUICK-START-LOCAL.md
│   └── JSON-FILE-BACKEND.md
├── reference/             # Language reference
│   ├── LANGUAGE.md
│   └── ERROR-CODES.md
├── registry/              # Registry-specific documentation
│   ├── DATABASE-FREE-REGISTRY.md
│   └── REGISTRY-CHEATSHEET.md
└── examples/              # Example personas, skills and scripts
    ├── personas/
    └── skills/
```

Dated session and status reports (e.g. a registry test-results log) do not
live under `docs/` — per this project's own placement policy they go to
`.roadmap/status/`, gitignored, since `docs/` is user-facing only.

## Source Code (`src/`)

```
src/
├── grammar/               # Language grammar (EBNF)
├── types/                 # Core type definitions
├── ast/                   # AST node types
├── lexer/                 # Tokenizer
├── parser/                # Parser implementation
├── semantic/              # Semantic analysis
├── runtime/               # Execution engine
├── registry/              # Registry system
│   ├── backends/
│   │   ├── memory.ts
│   │   ├── json-file.ts   # Database-free backend
│   │   ├── sqlite.ts
│   │   ├── postgresql.ts
│   │   └── mongodb.ts
│   ├── manager.ts
│   ├── access.ts          # Object-level RBAC (ADR-059)
│   └── interfaces.ts
├── codegen/                # Code generators — all 5 targets, one file
├── providers/              # Deprecated provider layer (see PROVIDERS.md)
├── observability/          # Telemetry, metrics, tracing, SLOs, audit recorder
├── http/                   # Registry + execution HTTP server
├── mcp/                    # MCP stdio server
├── security/                # Signing, verification, capability policy
├── loader/                  # Document (JSON/YAML) and `.pcl` loading
├── compose/                  # Effective-persona resolution shared by analyzer/runtime/codegen
└── cli/                    # Command-line interface
    └── commands/
        └── registry/      # Registry CLI commands
```

There is no `src/compiler/` (codegen lives in `src/codegen/`) and no
`src/stdlib/` — the standard library of 203 persona skills is a top-level
`stdlib/` directory of `.pcl`/Markdown skill files, not TypeScript source.

## Examples (`docs/examples/`)

```
docs/examples/
├── personas/              # Example personas (compiled by the test suite)
├── skills/                # Example skill fragments
│   └── python-expert/
└── registry-demo.ts        # Registry API usage, runnable with tsx
```

There is no `docs/examples/tutorials/` directory.

## Tests (`tests/`)

```
tests/
├── parser/ lexer/ semantic/ codegen/ ast/   # compiler pipeline, by phase
├── runtime/ workflow/ compose/              # execution
├── registry/ http/ mcp/ cli/                # hosts and tooling
├── security/ access/ audit/ capabilities/   # governance and signing
├── observability/                           # telemetry, metrics, SLOs
├── examples/                                # examples-compile.test.ts (every shipped .pcl example)
├── fixtures/ helpers/ setup/                 # shared test support
└── integration/                             # cross-module integration tests
```

Tests are organized by module/phase, not by a generic `unit/`/`integration/`
split — a test for the parser lives under `tests/parser/`, matching
`src/parser/`.

## Configuration & Governance

```
.github/                   # GitHub configuration
├── workflows/             # CI/CD workflows
└── copilot-instructions.md

.vscode/                   # VS Code workspace
├── settings.json
└── extensions.json

.roadmap/                  # Internal project management (gitignored, not public)
├── STATE-OF-PCL.md        # Single source of truth for project state
├── ROADMAP.md
├── decisions/             # ADRs
├── security/
├── sessions/
└── status/
```

There is no top-level `GOVERNANCE/`, `SPEC/`, `CORE/` or `REF/` directory —
governance, specification and core-concept material lives in `docs/` (user
facing) or `.roadmap/decisions/` (internal ADRs), per this project's own
file-placement policy (`.claude/CLAUDE.md`).

## Build Output (`dist/`)

Generated by the build process (not in version control):

```
dist/
├── cli/
│   └── index.js
├── index.js
└── chunk-*.js
```

## Quick Access Links

### For Users

- [README](../README.md) - Start here
- [Quick Start](quickref/QUICKSTART.md) - Get running in 5 minutes
- [Database-Free Registry](registry/DATABASE-FREE-REGISTRY.md) - No database needed!
- [Registry Cheatsheet](registry/REGISTRY-CHEATSHEET.md) - Quick command reference

### For Developers

- [Contributing Guide](../CONTRIBUTING.md)
- [VS Code Setup](guides/VSCODE-SETUP.md)
- [API Documentation](api/)

### For Contributors

- Roadmap, status reports, security audits and ADRs live in `.roadmap/`
  (gitignored, internal — not published in this public repository).

---

_Last Updated: 2026-12-18_
