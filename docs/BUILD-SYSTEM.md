# PCL Build System & Package Manager

A PCL **project** is a directory with a `pcl.json`. Three commands work on it:

- `pcl init` creates one;
- `pcl build` compiles its files to one or more targets, into its output folder;
- `pcl install` installs the artifacts it depends on from a registry into
  `pcl_modules/`, and records them in `pcl-lock.json`.

Packages come from the registry you configure — recording and publishing them
is [the registry guide](guides/REGISTRY-USAGE.md). A one-page summary of the
commands is [the build quick reference](quickref/BUILD-QUICK-REF.md).

The commands, outputs and refusals on this page were re-run on 2026-12-20
against the `dist/` build of this branch, in throwaway projects.

What the build does:

- six targets — `prompt`, `json`, `yaml`, `typescript`, `markdown`, `python`
  — with one prompt file per persona (or per variant);
- files chosen by glob (`include` / `exclude`), every persona format, not only
  `.pcl`;
- `--watch` to rebuild on every change;
- dependencies and dev dependencies with semver ranges, resolved transitively
  against published versions, pinned by SHA-256 in a lock file.

`pcl gen` compiles a single file without a project; it also has a `javascript`
target, which `pcl build` does not.

---

## Quick Start

### Initialize a New Project

```bash
# Create a new PCL project
pcl init

# Or specify a name
pcl init my-persona-library

# Overwrite an existing pcl.json
pcl init --force
```

This creates:

- `pcl.json` - Project manifest, with `main: "src/index.pcl"` and the targets
  `prompt` and `json`
- `src/index.pcl` - An example persona that passes `pcl check`
- `.gitignore` - Ignores `dist/`, `pcl_modules/`, `node_modules/`, `.env*`,
  editor and OS files and logs

`--description`, `--author` and `--license` set those fields.

### Build Your Project

```bash
# Build with default settings (from pcl.json)
pcl build

# Build to specific target
pcl build --target prompt
pcl build --target typescript

# Verbose output
pcl build --verbose

# Custom config location
pcl build --config ./config/pcl.json
```

### Install Dependencies

```bash
# Install all dependencies from pcl.json
pcl install

# Install specific package
pcl install code-reviewer

# Save to dependencies
pcl install my-persona --save

# Save to devDependencies
pcl install test-helpers --save-dev

# Production install (skip devDependencies)
pcl install --production
```

### Draft (unpublished) artifacts (ADR-062)

`--env dev|staging|prod` (or the `PCL_ENV` variable; unset or unrecognized
means `prod`) decides whether an unpublished artifact may be installed:
`prod` and `staging` refuse a draft outright, `dev` installs it with a
warning naming it, and `--allow-unpublished` installs it anywhere with the
same warning — an explicit, visible override, never a silent default.

```bash
pcl install my-draft-persona --env dev
pcl install my-draft-persona --allow-unpublished
```

---

## Project Configuration

### pcl.json Format

The `pcl.json` file is the project manifest for PCL projects.

**Minimal Example**:

```json
{
  "name": "my-persona-library",
  "version": "1.0.0",
  "main": "src/index.pcl"
}
```

**Complete Example**:

```json
{
  "name": "my-persona-library",
  "version": "1.0.0",
  "description": "A collection of AI personas",
  "license": "MIT",
  "author": "Your Name <you@example.com>",

  "main": "src/index.pcl",
  "personas": ["CodeReviewer", "DataAnalyst"],
  "teams": ["ReviewPanel"],
  "workflows": ["ReleaseReview"],
  "skills": ["SecureCoding"],

  "dependencies": {
    "code-reviewer": "~2.1.0",
    "style-guide": "^1.0.0"
  },

  "devDependencies": {
    "test-helpers": "^1.0.0"
  },

  "peerDependencies": {
    "code-reviewer": "^2.0.0"
  },

  "build": {
    "srcDir": "src",
    "outDir": "dist",
    "targets": ["prompt", "json", "typescript"],
    "include": ["**/*.pcl"],
    "exclude": ["node_modules/**", "dist/**", "**/*.test.pcl"],
    "minify": false,
    "strict": true
  },

  "capabilities": { "dir": "capabilities" },

  "skillSources": {
    "registry": {
      "backend": "acme",
      "scope": "@acme/skills",
      "orgs": ["@acme"]
    }
  }
}
```

> **Three things this block used to claim, and none of them worked.**
>
> - `"sourcemap": true` — read by nothing. `pcl build` now **refuses** it
>   rather than accepting it and producing an identical artefact.
>   `"bundle"` is the same.
> - `"scripts"` — PCL runs nothing. There is no script runner, and there will
>   not be one by accident: a manifest that names a command to execute is the
>   construct this project refuses (the same reason `gate: "npm test"` was
>   rejected). `pcl build`, `pcl install` and `pcl registry create` now
>   **refuse** a `pcl.json` that declares `scripts`. Put the scripts in
>   `package.json`, where npm runs them.
> - `"test": "pcl test"` — there is no `pcl test` sub-command. The suite is
>   run by the project's own test runner; `pcl eval <suite.json>` is the
>   offline evaluation harness.
>
> The keys that do work: `outDir`, `srcDir`, `targets`, `include`, `exclude`,
> `minify`, `strict` and `skipTypeCheck`.

### Field Reference

#### Package Metadata

| Field         | Type          | Required | Description                     |
| ------------- | ------------- | -------- | ------------------------------- |
| `name`        | string        | ✅ Yes   | Package name (npm naming rules) |
| `version`     | string        | ✅ Yes   | Semantic version (x.y.z)        |
| `description` | string        | ❌ No    | Brief description               |
| `license`     | string        | ❌ No    | License type (e.g., "MIT")      |
| `author`      | string/object | ❌ No    | Author information              |

**Name Rules**:

- Lowercase letters, numbers, hyphens, dots, underscores
- Can be scoped: `@org/package-name`
- Follow npm package naming conventions

**Version Rules**:

- Must follow semver: `major.minor.patch`
- Can include prerelease: `1.0.0-beta.1`
- Can include build metadata: `1.0.0+build.123`

#### PCL Entry Points

| Field       | Type     | Description                                                                            |
| ----------- | -------- | -------------------------------------------------------------------------------------- |
| `main`      | string   | The main `.pcl` file, relative to the project root (`pcl init` writes `src/index.pcl`) |
| `personas`  | string[] | Names of the exported personas the package exposes                                     |
| `teams`     | string[] | Names of the exported teams the package exposes                                        |
| `workflows` | string[] | Names of the exported workflows the package exposes                                    |
| `skills`    | string[] | Names of the exported skills the package exposes                                       |

These are **declaration names**, not file paths or patterns — which files are
built is `build.srcDir` / `build.include`. What they do:

- **`pcl build`** refuses, before writing anything, a name that no built file
  declares, one declared as another kind, one declared without `export`
  (`export persona X`, `export { X }` or `pub` — a consumer imports nothing
  else), one declared in two files, and a `main` the build does not build.
- **`pcl registry create <file>`** run inside a project that declares `main`
  or any list publishes only an entry point: the file's published
  declaration must be listed under its kind, or the file must be `main`.
  A project that declares none publishes any file, as before.
- **`pcl install`** writes, in `pcl_modules/<name>/pcl.json`, the installed
  artifact's declaration under the list of its kind when its source exports
  it.

#### Dependencies

| Field              | Type   | Description                              |
| ------------------ | ------ | ---------------------------------------- |
| `dependencies`     | object | Runtime dependencies                     |
| `devDependencies`  | object | Development-only dependencies            |
| `peerDependencies` | object | Peer dependencies (version requirements) |

**Version Specifiers**:

- Exact: `"1.2.3"`
- Caret: `"^1.2.3"` (>=1.2.3 <2.0.0)
- Tilde: `"~1.2.3"` (>=1.2.3 <1.3.0)
- Range: `">=1.0.0 <2.0.0"`
- Latest: `"latest"` or `"*"`

#### Build Configuration

| Field                 | Type     | Default                                  | Description                                                         |
| --------------------- | -------- | ---------------------------------------- | ------------------------------------------------------------------- |
| `srcDir`              | string   | "src"                                    | Source directory                                                    |
| `outDir`              | string   | "dist"                                   | Output directory                                                    |
| `targets`             | string[] | ["prompt", "json"]                       | Build targets                                                       |
| `include`             | string[] | ["**/*.{pcl,yaml,yml,json,md,markdown}"] | File patterns to include — every persona format                     |
| `exclude`             | string[] | ["node_modules/**", "dist/**"]           | File patterns to exclude                                            |
| `minify`              | boolean  | false                                    | Single-line output for the `json` target (the others ignore it)     |
| `strict`              | boolean  | false                                    | A warning fails the file, as an error does                          |
| `skipTypeCheck`       | boolean  | false                                    | Build without semantic analysis; says so, and reports no diagnostic |
| `bundle`, `sourcemap` | boolean  | false                                    | Not implemented: `true` is refused; `pcl init` writes them `false`  |

**Available Targets**:

- `prompt` - Generate the system prompt the runtime sends (.prompt.txt), one file per persona or per variant
- `json` - Generate JSON representation (.json)
- `yaml` - Generate YAML representation (.yaml)
- `typescript` - Generate TypeScript types (.ts)
- `markdown` - Generate documentation (.md)
- `python` - Generate the program's types for a Python host (.py, ADR-073 D5); the file name must be a Python identifier (`E_CODEGEN_005`), and a program declaring a `fn` is refused (`E_CODEGEN_004`)

#### Capability Implementations

| Field              | Type   | Default        | Description                                                                                                 |
| ------------------ | ------ | -------------- | ----------------------------------------------------------------------------------------------------------- |
| `capabilities.dir` | string | "capabilities" | Folder holding one implementation file per `fn`, relative to the project root. Must stay inside the project |

An absolute path or one containing `..` is refused when the manifest is
validated (`validatePackage`). What goes in the folder, and how a `fn` finds its file, is described
under [Declared capabilities](reference/LANGUAGE.md#declared-capabilities).

#### Remote skills

| Field          | Type   | Description                                                                    |
| -------------- | ------ | ------------------------------------------------------------------------------ |
| `skillSources` | object | Opt-in: the registry a `skills: [ … ]` reference may be fetched from (ADR-081) |

Without it, no command touches the network for skills. With it, the commands
that load a program (`pcl build` and `pcl install` among them) fetch the remote
skills the project references once, before loading, pin each in
`pcl-lock.json`'s `skills` section and cache its text under
`.pcl/skills/<sha256>.md`. `--offline` fetches nothing; `--locked` refuses any
new or changed pin, and a missing lock. What the three keys (`backend`,
`scope`, `orgs`) mean and what is checked is in
[the skill block reference](reference/LANGUAGE.md#skill-block) and
[the skills guide](skills/SKILLS_INTEGRATION_GUIDE.md).

#### No `scripts`

A `pcl.json` that declares `scripts` is refused by `pcl build`, `pcl install`
and `pcl registry create`: PCL runs no command a manifest names. Keep scripts in
`package.json`, where npm runs them.

---

## Build Targets

### Prompt Target

Generates one file per instance, holding exactly the system prompt the runtime
sends (ADR-045): UTF-8, no added newline. A persona without identity parameters
is one instance, `<Name>.prompt.txt`; a persona with them is one per variant,
`<Name>[param=Member,...].prompt.txt`; a template (agent `slot`s) is
`<Name>.template.txt`, its family under a box naming the typed holes.

**Input** (`src/expert.pcl`):

```pcl
persona PYTHON_EXPERT {
  name: "Python Expert"
  version: "1.0.0"
  intent: "You are an expert Python developer."
  tier: deep
  temperature: 0.7
}

persona CODE_REVIEWER {
  name: "Code Reviewer"
  version: "1.0.0"
  intent: "You are a code review specialist."
}
```

**Output**:

- `dist/PYTHON_EXPERT.prompt.txt` - Prompt for Python Expert
- `dist/CODE_REVIEWER.prompt.txt` - Prompt for Code Reviewer

### JSON Target

Generates JSON representation of the entire program.

**Output** (`dist/expert.json`):

The PCL-native document, which `pcl` reads back as it wrote it
([Persona definition formats](reference/PERSONA-FORMATS.md)):

```json
{
  "$schema": "https://pcl-lang.org/schema/v1.json",
  "version": "1.0.0",
  "personas": {
    "PYTHON_EXPERT": {
      "display_name": "Python Expert",
      "version": "1.0.0",
      "intent": "You are an expert Python developer.",
      "tier": "deep",
      "temperature": 0.7
    },
    "CODE_REVIEWER": {
      "display_name": "Code Reviewer",
      "version": "1.0.0",
      "intent": "You are a code review specialist."
    }
  }
}
```

### TypeScript Target

Generates, for each persona, the `PersonaConfig` the runtime builds from the
same declaration — what it does not declare is left to the runtime's defaults —
and a class around `createPersona`.

**Output** (`dist/expert.ts`, excerpt):

```typescript
export const PYTHON_EXPERTConfig = {
  id: 'PYTHON_EXPERT',
  name: 'PYTHON_EXPERT',
  intent: 'You are an expert Python developer.',
  temperature: 0.7,
  tier: 'deep' as const,
} as const;

export class PYTHON_EXPERTPersona {
  private instance: ReturnType<typeof createPersona>;

  constructor(provider?: NonNullable<Parameters<typeof createPersona>[3]>) {
    this.instance = createPersona(
      'PYTHON_EXPERT',
      'PYTHON_EXPERT',
      PYTHON_EXPERTConfig,
      provider
    );
  }
  // activate, deactivate, process, …
}
```

### Markdown Target

Generates human-readable documentation.

**Output** (`dist/expert.md`):

```markdown
# PCL Documentation

## Contents

- [Personas](#personas)
  - [PYTHON_EXPERT](#python_expert)
  - [CODE_REVIEWER](#code_reviewer)

## Personas

### PYTHON_EXPERT

**Purpose:** You are an expert Python developer.

#### Settings

| Setting     | Value  |
| ----------- | ------ |
| Temperature | `0.7`  |
| Tier        | `deep` |

#### Published Metadata

- **name:** `"Python Expert"`
- **version:** `"1.0.0"`
```

(excerpt; `CODE_REVIEWER` follows in the same shape)

---

## Package Management

### Installing Dependencies

#### Install All Dependencies

```bash
# Install all dependencies from pcl.json
pcl install

# Skip devDependencies (production install)
pcl install --production

# Verbose output
pcl install --verbose
```

#### Install Specific Package

```bash
# Install and save to dependencies
pcl install code-reviewer --save

# Install and save to devDependencies
pcl install test-helpers --save-dev

# Install specific version
pcl install my-persona@1.2.3 --save

# Install latest version
pcl install my-persona@latest --save
```

### Version Resolution

PCL supports semantic versioning with the following operators:

| Specifier | Meaning        | Example                |
| --------- | -------------- | ---------------------- |
| `1.2.3`   | Exact version  | Install exactly 1.2.3  |
| `^1.2.3`  | Caret range    | >=1.2.3 <2.0.0         |
| `~1.2.3`  | Tilde range    | >=1.2.3 <1.3.0         |
| `>=1.0.0` | Comparison     | Greater than or equal  |
| `latest`  | Latest version | Install newest version |
| `*`       | Any version    | Install newest version |

**Examples**:

```json
{
  "dependencies": {
    "exact-version": "1.2.3",
    "caret-range": "^1.0.0",
    "tilde-range": "~2.1.0",
    "comparison": ">=1.5.0 <3.0.0",
    "latest": "latest"
  }
}
```

### Lock File

The `pcl-lock.json` file ensures reproducible builds by locking exact versions of all dependencies.

**Structure**:

```json
{
  "version": "1.0.0",
  "packageVersion": "1.0.0",
  "lockfileVersion": 1,
  "dependencies": {
    "code-reviewer": {
      "version": "2.1.4",
      "resolved": "registry:5f0c…",
      "integrity": "sha256-…",
      "dependencies": { "style-guide": "1.3.0" }
    },
    "style-guide": {
      "version": "1.3.0",
      "resolved": "registry:9a41…",
      "integrity": "sha256-…",
      "dependencies": {}
    }
  },
  "devDependencies": {
    "test-helpers": {
      "version": "2.0.1",
      "resolved": "registry:c27e…",
      "integrity": "sha256-…",
      "dependencies": {}
    }
  }
}
```

Each entry also records `url`: where it was fetched, with every credential
removed (`postgres://host:5432/db`), or `null` for a backend without a network
location (JSON file, SQLite). It is provenance for a reader; `integrity` is what
an install verifies. When the project composes remote skills
([Remote skills](#remote-skills)), the lock also has a `skills` section, one
entry per reference (`source`, `version`, `sha256`, `signer`, `url`); every
command that rewrites the lock keeps it.

The lock is flat, like `pcl_modules/`: `dependencies` holds every package the
production dependencies reach, transitively, and `devDependencies` what only
the dev dependencies reach. Each entry records the versions its own
dependencies resolved to; `integrity` is the SHA-256 of the installed source,
checked on every later install. An existing lock is binding: `pcl install`
installs its versions unless `--update` is given or the command line names the
package, and refuses a lock entry the range in `pcl.json` no longer accepts.

**When to commit**:

- ✅ **Always commit** `pcl-lock.json` to version control
- ✅ Ensures all developers use same versions
- ✅ Enables reproducible builds in CI/CD

---

## Dependency Resolution

### Resolution Algorithm

`pcl install` resolves the whole tree **before writing anything**, depth
first in declaration order, against **published** versions only:

1. Each range in `pcl.json` resolves to the highest published version that
   satisfies it (a version the lock pins, unless `--update`).
2. Each resolved version's own `dependencies` come from the manifest recorded
   with that published version, and resolve the same way.
3. A name already resolved is reused when its version satisfies the new
   range; `pcl_modules/` holds one version of each package.
4. Every package's `peerDependencies` must be satisfied by the version the
   tree installs.
5. Packages are installed dependencies first.

`pcl registry create --publish` records, with the version it publishes, the
`dependencies` and `peerDependencies` of the project's `pcl.json`; a publish
whose dependencies have no published version is refused. A version published
without a dependency manifest is installed without its
own dependencies, and `pcl install` says so by name. When the configured
registry records no dependency manifests at all, only the dependencies
`pcl.json` names are resolved (`--verbose` says so).

### Refusals

Each of these stops the install before the first file is written:

```text
Error: Circular dependency: package-a -> package-b -> package-a
Error: "shared" is required at ^2.0.0 by b, but a already needs shared@1.0.0, which that range excludes; pcl_modules holds one version of each package. …
Error: plugin needs the peer host@^2.0.0, and this project installs host@1.0.0. …
Error: No published version of "lib-b" satisfies 1.0.0. Available: 2.0.0
```

A cycle is detected by package name, whatever the ranges, the project itself
included.

---

## Advanced Usage

### Custom Configuration File

```bash
# Use custom config location
pcl build --config ./config/pcl.json
pcl install --config ./config/pcl.json
```

### Watch Mode

```bash
pcl build --watch
```

Builds once, then rebuilds on every change under the source directory until
Ctrl+C. Remote skills are fetched before the first build only: a reference a
later edit introduces that is not pinned yet is refused until a typed command
(`pcl check`, `pcl install`) pins it.

### Selective Builds

```bash
# Build only specific target
pcl build --target prompt

# Build with verbose output
pcl build --verbose
```

### Production Builds

```bash
# Install only production dependencies
pcl install --production

# Minified output: set "minify": true under "build" in pcl.json
pcl build
```

---

## Directory Structure

### Recommended Layout

```
my-persona-library/
├── pcl.json              # Project manifest
├── pcl-lock.json         # Lock file (auto-generated)
├── .gitignore            # Git ignore rules
├── README.md             # Project documentation
├── src/                  # Source files
│   ├── index.pcl         # Main entry point
│   ├── personas/         # Persona definitions
│   │   ├── expert.pcl
│   │   └── reviewer.pcl
│   ├── teams/            # Team definitions
│   │   └── dev-team.pcl
│   └── workflows/        # Workflow definitions
│       └── code-review.pcl
├── dist/                 # Build output (auto-generated)
│   ├── EXPERT.prompt.txt
│   ├── REVIEWER.prompt.txt
│   ├── index.json
│   └── index.ts
└── pcl_modules/          # Installed dependencies (auto-generated)
    ├── code-reviewer/
    │   ├── code-reviewer.pcl
    │   └── pcl.json
    └── style-guide/
```

### .gitignore

`pcl init` writes a `.gitignore` that ignores `dist/`, `*.pcl.json`,
`*.pcl.yaml`, `node_modules/`, `pcl_modules/`, coverage output, `.env` files,
`.vscode/`, `.idea/`, editor swap files, OS files and logs. Commit
`pcl-lock.json`. If the project composes remote skills, do not ignore
`.pcl/skills/` (the cache the lock pins); a `.gitignore` that must ignore the
rest of `.pcl/` writes `.pcl/*` then `!.pcl/skills/` — a plain `.pcl/` line
cannot be re-included below.

---

## Integration with Other Tools

### NPM Scripts

Add PCL commands to `package.json`:

```json
{
  "scripts": {
    "build": "pcl build",
    "build:watch": "pcl build --watch",
    "build:prompt": "pcl build --target prompt",
    "install:prod": "pcl install --production",
    "test": "vitest run"
  }
}
```

### CI/CD Integration

**GitHub Actions** (once `@pcl/sdk` is published on npm — see
[Installation](INSTALLATION.md) for today's from-source steps):

```yaml
name: Build and Test

on: [push, pull_request]

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '22'

      - name: Install PCL
        run: npm install @pcl/sdk

      - name: Install dependencies
        run: npx pcl install --production --locked

      - name: Build
        run: npx pcl build --locked

      - name: Test
        run: npm test # there is no `pcl test`
```

### Pre-commit Hooks

**Using Husky**:

```json
{
  "husky": {
    "hooks": {
      "pre-commit": "pcl build && npm test"
    }
  }
}
```

---

## Troubleshooting

### Build Errors

**Problem**: `Error: pcl.json not found`

**Solution**:

```bash
# Initialize a new project
pcl init

# Or specify config location
pcl build --config ./path/to/pcl.json
```

---

**Problem**: `Error: Invalid pcl.json`

**Solution**:

- Check JSON syntax (no trailing commas)
- Validate required fields: `name`, `version`
- Ensure `name` follows npm naming rules (lowercase, hyphens, no spaces)
- Ensure `version` follows semver format (x.y.z)

---

**Problem**: `No PCL files found in <srcDir>/ matching <pattern> — nothing was built`

This now fails the build (exit code 1), not just a warning: a CI script that
runs `pcl build` and checks the exit code would otherwise never see that
nothing was produced.

**Solution**:

- Check `build.include` patterns in `pcl.json`
- Verify PCL files exist in source directory
- Check `build.exclude` patterns aren't too broad

---

### Installation Errors

**Problem**: `Error: Package not found: my-package`

**Solution**:

- Check package name spelling
- Verify package exists in registry
- Try `pcl install my-package@latest`

---

**Problem**: `Warning: Version conflict for package`

**Solution**:

- Review dependency versions in `pcl.json`
- Use compatible version ranges (^, ~)
- Consider updating conflicting packages

---

**Problem**: `Error: Circular dependency detected`

**Solution**:

- Review dependency graph
- Refactor to break circular references
- Consider extracting shared code to separate package

---

### Lock File Issues

**Problem**: `pcl-lock.json` cannot be read

`pcl install` refuses a lock it cannot read rather than regenerating it — a
regenerated lock would drop every remote-skill pin it held. Restore it from
version control. Deleting it and running `pcl install` re-resolves every
package (and re-fetches every remote skill on first use, trusting what the
registry serves at that moment), so review the new lock's diff before
committing it.

---

**Problem**: `Installed versions don't match lock file`

**Solution**:

```bash
# Reinstall from lock file
rm -rf pcl_modules/
pcl install
```

---

## No TypeScript API

`init`, `build` and `install` are command-line tools only: the package exports
no `build` or `cli` subpath, so there is no supported way to import them. To
compile from code, use the compiler's own API (`@pcl/sdk/parser`,
`@pcl/sdk/semantic`, `@pcl/sdk/codegen` — see
[the code generator API](api/CODEGEN.md)); to read or write a registry, use
[the registry API](api/REGISTRY-SYSTEM.md).

Not built: workspaces (several packages in one project), build plugins, and
incremental builds — every build and every watch rebuild compiles every
included file.

---

## Related Documentation

- [The registry guide](guides/REGISTRY-USAGE.md) — recording and publishing what `pcl install` installs
- [Build quick reference](quickref/BUILD-QUICK-REF.md)
- [Skills CLI](skills/CLI-USAGE.md) — `pcl skill install` and the skill commands
- [PCL Language Reference](reference/LANGUAGE.md)
- [Package format source](../src/build/package-format.ts)
