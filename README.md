```
╔═══════════════════════════════════════════════════════════════════════════════╗
║                                                                               ║
║   ██████╗  ██████╗██╗                                                         ║
║   ██╔══██╗██╔════╝██║               A declarative language for                ║
║   ██████╔╝██║     ██║            governed AI persona orchestration            ║
║   ██╔═══╝ ██║     ██║                                                         ║
║   ██║     ╚██████╗███████╗    Make AI behavior programmable, portable,        ║
║   ╚═╝      ╚═════╝╚══════╝           and predictable.                         ║
║                                                                               ║
╚═══════════════════════════════════════════════════════════════════════════════╝
```

<p align="center">
  <img src="assets/pcl.png" alt="PCL logo" width="320" />
</p>

# PCL — Persona Control Language

[![CI](https://github.com/personamanagmentlayer/pcl/actions/workflows/ci.yml/badge.svg)](https://github.com/personamanagmentlayer/pcl/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-27.1.0-orange.svg)](CHANGELOG.md)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.3+-blue.svg)](https://www.typescriptlang.org/)
[![Security](https://img.shields.io/badge/Security-Policy-green.svg)](SECURITY.md)
[![Dependabot](https://img.shields.io/badge/Dependabot-Enabled-blue.svg)](.github/dependabot.yml)

**PCL is a declarative language for governed AI persona orchestration.** A
`.pcl` file declares AI personas — what each one is for, what it may do, the
limits it works within — and how work flows between them in teams and
workflows. A compiler checks the file before anything runs; a TypeScript
runtime executes it, mediating every model call and enforcing what the file
declared.

It is for developers and teams who put LLM personas into applications and need
to answer, before a run and after it: _what can this persona do, what can a run
cost at worst, and what evidence is there of what happened?_

---

## What makes it different

A `.pcl` file declares; it never contains code. PCL accepts a construct only
when its **worst-case cost** and its **observable effect** can be decided at
compile time. Control flow exists — `loop … times N`, `A <->(N) B`, `when:`,
`gate()`, `on_failure` — but every iteration carries a bound the compiler
reads, so the largest number of model calls a run can make is known before it
starts. Unbounded or opaque control flow (`while`, `try`/`catch`, variables,
function bodies) is refused with a diagnostic that names the declarative form
to use instead.

That boundary is what the rest rests on: a run replays offline, a signed
persona does not drift, a reader can tell from the file what a persona may do,
and a `.pcl` that arrives from a registry or in an HTTP body is data, not code.
Computation is not forbidden — it lives behind a declared signature (`fn`,
implemented by a file in your project's `capabilities/` folder, or
`capability`, implemented by the host), and PCL validates its arguments and
result on every call. See [The language boundary](docs/reference/LANGUAGE.md#the-language-boundary).

---

## Example

```pcl
persona Developer {
  intent: "Implement the requested change, with tests"
  tone: precise
  tier: balanced
}

persona Reviewer {
  intent: "Review the change for correctness"
  tone: rigorous
  constraints {
    "Quote the line you are objecting to"
  }
}

persona Security {
  intent: "Look for vulnerabilities in the change"
  tone: vigilant
  tier: deep
}

team ReviewBoard {
  members: [Reviewer, Security]
  merge: dissent
}

workflow Change {
  gates { tests: "typescript.test" }
  steps: (Developer <->(3) ReviewBoard) -> gate(tests)
  timeout: 30m
}
```

- `Developer <->(3) ReviewBoard` is a feedback loop of **at most three**
  rounds. Without the bound, the file does not compile (`E_SEMANTIC_011`).
- `merge: dissent` returns the lead answer followed by what the other member
  said against it — one of twelve declared merge modes.
- `gate(tests)` passes only on the evidence of a verifier the host registers
  — a process or a container — never on a model's opinion; a run whose
  verifier is not registered is refused before it starts.
- `tier: deep` names a class of model, not a vendor's model id: the host maps
  tiers to models, so the file is not tied to one provider.

```bash
npx pcl check change.pcl
```

---

## What PCL provides today

- **A compiler** — lexer, parser, semantic analyzer; every diagnostic has a
  code, a span and a suggested fix ([error codes](docs/reference/ERROR-CODES.md)).
  Seven generation targets: the system prompt the runtime sends (byte for
  byte), TypeScript, JavaScript, JSON, YAML, Markdown, and a file's types for
  a Python host.
- **A runtime** that loads only a program the analyzer accepted, and mediates
  ten provider types: Anthropic, OpenAI, Google Gemini, Mistral, DeepSeek,
  Groq, Cohere, Azure OpenAI, AWS Bedrock, Ollama.
- **Governance controls the runtime enforces** — tool policy and declared
  capabilities, resource access rules (`access { }`), the lock, human approval,
  risk levels, deterministic gates, detached hybrid signatures (Ed25519 and
  ML-DSA-65), and a sealed, content-free audit log.
- **Offline evaluation** — `pcl eval` replays a workflow against scripted
  responses: no key, no network, the same result every run.
- **Serving** — `pcl serve mcp <file>` serves a file to an MCP client over
  stdio; `pcl serve http` starts the registry API (and, with `--program`, an
  execution route), authorized per object and per function.
- **A registry and packages** — five backends (memory, JSON file, SQLite,
  PostgreSQL, MongoDB), full-text search, yanked versions,
  organisation-owned scoped names; `pcl init`, `build`, `install` with a
  committed lock file.
- **Skills** — 203 skills in the standard library, `SKILL.md` import and
  export without loss, and `skills: [ … ]` references resolved in the project,
  then the standard library, then — only if you configure one — a remote
  registry, each remote skill pinned by SHA-256.
- **Tooling** — `pcl repl` and a command language for a live runtime, a
  language server (`pcl-lsp`) with configurations for VS Code, Neovim, Emacs,
  JetBrains and tree-sitter ([editor support](docs/guides/EDITORS.md)), shell
  completions.

The full map, with a link to the specification of each item, is in
[Features](docs/FEATURES.md).

### What it does not do

- **No runtime outside TypeScript.** Another language reads the JSON or YAML
  documents, or calls the HTTP execution route. A Python SDK around the one
  TypeScript engine is in the repository (`sdk/python/`, `pcl gen -t python`
  for types), built from source and not published on PyPI; its design record
  (ADR-073) is still proposed. There is no Go or Rust target.
- **No remote MCP server.** stdio is the only MCP server transport.
- **No certification, no conformance claim.** See below.

---

## Install

The package is not published on npm yet: install by cloning the repository
and building it.

```bash
git clone https://github.com/personamanagmentlayer/pcl.git
cd pcl
npm install
npm run build
node dist/cli/index.js --version
```

Node.js `^22.13.0 || >=24.0.0`. `npm link` puts `pcl` on your `PATH` from this
checkout. To set up shell completions and an editor, see the
[Installation Guide](docs/INSTALLATION.md).

Then follow the **[Quick Start](docs/QUICK_START.md)**: a file checked,
evaluated offline and run against a provider in about five minutes.

---

## Documentation

| If you want to…                     | Read                                                                                                         |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| get a first file running            | [Quick Start](docs/QUICK_START.md), then [Getting Started: Writing Personas](docs/guides/GETTING-STARTED.md) |
| understand the building blocks      | [Core Concepts](docs/CORE_CONCEPTS.md)                                                                       |
| look up a construct or a diagnostic | [Language Reference](docs/reference/LANGUAGE.md), [Error Codes](docs/reference/ERROR-CODES.md)               |
| run PCL inside your application     | [Governed Execution](docs/guides/GOVERNED-EXECUTION.md)                                                      |
| compose skills                      | [Skills Integration Guide](docs/skills/SKILLS_INTEGRATION_GUIDE.md)                                          |
| know how it works inside            | [How PCL Works](docs/HOW_PCL_WORKS.md)                                                                       |

Everything else is reachable from the **[documentation home](docs/README.md)**.

---

## Standards and compliance

PCL holds no certification and claims conformance to no standard or regulation
— no ISO/IEC 27001 or 42001, no EU AI Act, no OWASP list, no NIST publication,
and no ARAL conformance profile. It provides mechanisms whose evidence an
assessor can inspect, each specified with what it does and does not do: see
[Standards and compliance](docs/FEATURES.md#standards-and-compliance).

---

## Status

The current release is `27.1.0`. PCL is under active development and changes
its language in breaking ways between releases: every breaking change is
listed, with its migration, in the [CHANGELOG](CHANGELOG.md). Test results and coverage are not quoted here,
because a number goes stale the next commit — `npm test` and
`npm run test:coverage` measure them on your checkout.

---

## Contributing, security, license

- **Contributing** — see [CONTRIBUTING.md](CONTRIBUTING.md) and
  [Project Structure](docs/PROJECT-STRUCTURE.md). Issues:
  <https://github.com/personamanagmentlayer/pcl/issues>.
- **Security** — report a vulnerability as [SECURITY.md](SECURITY.md) describes.
- **License** — code under [Apache 2.0](LICENSE); documentation under
  [CC BY 4.0](LICENSE-DOCS). See [NOTICE](NOTICE) for attributions and the
  trademark notice.
