# PCL Project Structure

Where things live in this repository, for contributors. Most directories under
`src/` carry their own `README.md` describing their contract; this page is the
map between them. For the documentation itself, start at
[docs/README.md](README.md).

## Root

```
pcl/
├── README.md              # What PCL is, install, where to read next
├── CHANGELOG.md           # Every user-visible change, breaking ones with their migration
├── CONTRIBUTING.md        # How to contribute
├── SECURITY.md            # Reporting a vulnerability
├── CLAUDE.md              # AI-assisted development instructions (points to .claude/CLAUDE.md)
├── LICENSE                # Apache 2.0 (code)
├── LICENSE-DOCS           # CC BY 4.0 (documentation)
├── NOTICE                 # Attributions and trademark notice
├── package.json           # The @pcl/sdk package: entry points, bin (pcl, pcl-lsp), scripts
├── tsconfig*.json         # Source, public API and test type-checking projects
└── vitest*.config.ts      # Default, HTTP and benchmark test configurations
```

No other documentation sits at the root: user-facing pages go to `docs/`.

## Source (`src/`)

The compiler runs in strict phases — lexer, parser, semantic analysis, code
generation — and the runtime executes what the analyzer accepted.

| Directory        | What it holds                                                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `grammar/`       | The formal grammars: `pcl.ebnf` (the language) and `commands.ebnf` (the command line)                                                 |
| `lexer/`         | Tokenizer                                                                                                                             |
| `parser/`        | Recursive-descent parser producing the AST                                                                                            |
| `ast/`           | AST node types                                                                                                                        |
| `types/`         | Shared types, diagnostic codes, closed vocabularies                                                                                   |
| `semantic/`      | The analyzer: names, types, bounds, refusals                                                                                          |
| `compose/`       | The effective persona — inheritance, composition, skills — shared by analyzer, runtime and codegen                                    |
| `codegen/`       | The six generation targets                                                                                                            |
| `formatter/`     | `pcl fmt`                                                                                                                             |
| `loader/`        | Reading `.pcl`, YAML, JSON and Markdown programs, project files, skill sources                                                        |
| `runtime/`       | Execution: personas, teams, workflows, providers, budgets, sessions, events                                                           |
| `commands/`      | The command language (`pcl repl`, `pcl cmd`, `Runtime.execute`) and PQL                                                               |
| `access/`        | Compilation of `access { }` rules                                                                                                     |
| `capabilities/`  | Resolution of `fn` implementations in a project's `capabilities/` folder                                                              |
| `verifiers/`     | Built-in gate verifiers                                                                                                               |
| `transactions/`  | Git transactions around a workflow                                                                                                    |
| `audit/`         | The sealed audit log                                                                                                                  |
| `security/`      | Signing and verification                                                                                                              |
| `eval/`          | The offline evaluation harness, table fitting, experiment reports                                                                     |
| `observability/` | Metrics, tracing, SLOs, health                                                                                                        |
| `providers/`     | The deprecated provider layer; the runtime's providers are in `runtime/providers/` — see [provider migration](providers/migration.md) |
| `registry/`      | The registry: backends (memory, JSON file, SQLite, PostgreSQL, MongoDB), search, accounts, access                                     |
| `build/`         | `pcl.json`, `pcl-lock.json`, dependency resolution                                                                                    |
| `skills/`        | `SKILL.md` loading, conversion and compilation (`@pcl/sdk/skills`)                                                                    |
| `http/`          | `pcl serve http`: the registry API and the execution route                                                                            |
| `mcp/`           | `pcl serve mcp`: the MCP server (stdio) and an MCP client                                                                             |
| `engine/`        | A JSON-RPC engine server (`pcl.engine.v1`); reached only by its tests — in no build entry and no `bin`                                |
| `lsp/`           | `pcl-lsp`, the language server                                                                                                        |
| `cli/`           | The `pcl` command line                                                                                                                |
| `utils/`         | Small shared helpers                                                                                                                  |

There is no `src/compiler/` (code generation is `src/codegen/`) and no
`src/stdlib/`.

## Standard library (`stdlib/`)

203 skills as `SKILL.md` directories grouped by category (`languages/`,
`frameworks/`, `cloud/`, `security/`, …), with a generated catalog in
`stdlib/catalog/`. They are composed by name from a persona — see the
[Skills Integration Guide](skills/SKILLS_INTEGRATION_GUIDE.md).

## Editor integrations (`extensions/`)

`vscode-extension/`, `neovim/`, `emacs/`, `jetbrains/` and `tree-sitter-pcl/`,
all driven by `pcl-lsp` — see [Editor Support](guides/EDITORS.md).

## Examples (`examples/`, `docs/examples/`)

`examples/` holds runnable `.pcl` files, an offline evaluation suite
(`examples/eval/`) and TypeScript host examples; every `.pcl` file there is
compiled by `tests/examples/examples-compile.test.ts`. `docs/examples/` holds
the files the documentation pages refer to.

## Tests (`tests/`)

Tests are organized by module, matching `src/`: a test for the parser lives
under `tests/parser/`. Cross-cutting guards sit at the top of `tests/`
(`public-surface.test.ts`, `error-vocabulary.test.ts`, `package-contract.test.ts`);
`tests/docs/` compiles every PCL code block under `docs/` and checks that every
internal link resolves; `tests/grammar/` holds the language and command-line
grammar conformance suites. `tests/http/` is also run on its own with
`npm run test:http`. See [Testing Architecture](guides/TESTING-ARCHITECTURE.md).

## Configuration

- `.github/` — CI workflows (`ci.yml`, `pr.yml`, `release.yml`,
  `security.yml`), CODEOWNERS, issue templates.
- `.claude/` — project instructions and agent definitions for AI-assisted
  development.

## Build output (`dist/`)

`npm run build` writes every package entry point (`@pcl/sdk`, `/parser`,
`/semantic`, `/runtime`, …), the `pcl` CLI and `pcl-lsp` into `dist/`. It is not
versioned.
