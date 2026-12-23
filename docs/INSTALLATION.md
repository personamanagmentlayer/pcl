# PCL Installation Guide

How to install PCL, set up your shell and editor, and build it from source.
To write and run a first file once it is installed, follow the
[Quick Start](QUICK_START.md).

---

## Requirements

- **Node.js** `^22.13.0 || >=24.0.0` — the `engines` field of `package.json`.
  Odd-numbered releases and older majors are not supported.
- **npm**, as shipped with that Node.
- Windows, macOS or Linux.

---

## From source

The package (`@pcl/sdk`, carrying the library and two commands, `pcl` and
`pcl-lsp`) is **not published on npm yet** — `npm install @pcl/sdk` fails with
a 404 today. Install by cloning the repository and building it.

```bash
git clone https://github.com/personamanagmentlayer/pcl.git
cd pcl
npm install
npm run build
node dist/cli/index.js --version
```

`npm link` puts `pcl` on your `PATH` from this checkout.

## From npm (once published)

The repository's release workflow (`.github/workflows/release.yml`) is set up
to publish each `v*.*.*` tag to npm. Once a version lands on the registry,
installing it will look like this:

```bash
npm install @pcl/sdk       # in a project
npx pcl --version
```

```bash
npm install -g @pcl/sdk    # or globally
pcl --version
```

`npm view @pcl/sdk version` tells you whether the registry holds one yet.

---

## Post-installation setup

### 1. Shell completions

```bash
# Bash — add to ~/.bashrc
source <(pcl completion --shell bash)

# Zsh — add to ~/.zshrc
source <(pcl completion --shell zsh)

# Fish
pcl completion --shell fish > ~/.config/fish/completions/pcl.fish
```

```powershell
# PowerShell — add to $PROFILE
pcl completion --shell powershell | Out-String | Invoke-Expression
```

The completions are derived from the same option table the CLI parses, so an
option they offer is one the command takes.

### 2. Provider credentials

PCL reads credentials only from the environment, never from an argument or a
file:

```bash
export ANTHROPIC_API_KEY="..."
export OPENAI_API_KEY="..."
```

Without `--provider`, `pcl run` and `pcl serve mcp` detect `anthropic` or
`openai` from whichever of these two keys is set. The other eight provider
types each need `--provider <type>` and read their own variables — see the
[Providers Guide](providers/README.md). There is no `PCL_DEFAULT_PROVIDER`,
`PCL_DEFAULT_MODEL`, `PCL_REGISTRY_BACKEND` or `PCL_REGISTRY_PATH` variable.

### 3. A registry (optional)

Nothing needs a registry to check, generate or run a file. To store and
publish artifacts:

```bash
pcl registry init --backend json-file
```

`pcl registry init --backend <type> [--scope global|local]` writes
`~/.pcl/config.json`, or `./.pcl/config.json` with `--scope local`. The
backends and their options are in the
[Registry Usage Guide](guides/REGISTRY-USAGE.md).

### 4. An editor

Every editor gets diagnostics, completion and hover from the same language
server, `pcl-lsp`:

```bash
pcl-lsp --stdio
```

The VS Code extension is built from `extensions/vscode-extension` and installed
from its VSIX; Neovim, Emacs, JetBrains and tree-sitter configurations are in
`extensions/`. The [Editor Support](guides/EDITORS.md) guide gives the setup for
each, and says which of them have been verified.

---

## Verify

```bash
pcl --version
pcl check examples/personas/simple-assistant.pcl
pcl repl examples/personas/simple-assistant.pcl
```

`examples/personas/simple-assistant.pcl` is compiled by the test suite, so it
checks against this version.

---

## Working on PCL itself

```bash
npm install          # also installs the git hooks (husky, via `prepare`)
npm run build        # the package, into dist/
npm test             # the whole suite
```

| Command                 | What it does                                               |
| ----------------------- | ---------------------------------------------------------- |
| `npm run build`         | Build every entry point into `dist/`                       |
| `npm run build:watch`   | Rebuild the library and the CLI on change                  |
| `npm test`              | Run the suite once                                         |
| `npm run test:watch`    | Re-run on change                                           |
| `npm run test:coverage` | Coverage, with the enforced thresholds                     |
| `npm run test:http`     | The HTTP suite (separate configuration)                    |
| `npm run typecheck`     | `tsc` on the source, the public API and the tests          |
| `npm run lint`          | ESLint on `src`                                            |
| `npm run format`        | Prettier on `src`                                          |
| `npm run check <file>`  | `pcl check` from the TypeScript source, without a build    |
| `npm run repl`          | `pcl repl` from the TypeScript source                      |
| `npm run docs:verify`   | Check that `docs/INDEX.md` matches the files under `docs/` |

[CONTRIBUTING.md](../CONTRIBUTING.md) describes the workflow, and
[Project Structure](PROJECT-STRUCTURE.md) the repository's layout.

---

## Troubleshooting

**`command not found: pcl`** — use `npx pcl` in a project, install globally, or
run `npm link` in a source checkout. `node dist/cli/index.js` always works
after `npm run build`.

**`Cannot find module …` after pulling** — rebuild: `npm install && npm run
build`.

**An `EBADENGINE` warning from npm, or a failure at startup** — the Node
version is outside `^22.13.0 || >=24.0.0`; npm only warns, it does not stop the
install.

**TypeScript errors while building** — run `npm run typecheck` to see them in
full.

---

## Updating and removing

```bash
npm update -g @pcl/sdk         # a global npm install
git pull && npm install && npm run build   # a source checkout
npm uninstall -g @pcl/sdk
```

Registry data and configuration live in `~/.pcl/` (or `./.pcl/` for a local
scope); delete that directory to remove them. Remove the completion lines from
your shell profile.

---

## Next steps

- [Quick Start](QUICK_START.md) — a file checked, evaluated offline and run
- [Core Concepts](CORE_CONCEPTS.md) — personas, teams, workflows, skills
- [Command reference](reference/COMMANDS.md) — driving a live runtime
