# PCL Build System - Quick Reference

## Commands

```bash
# Initialize project
pcl init [name] [--force] [--description <text>] [--author <name>] [--license <id>] [--verbose]

# Build project
pcl build [--target <target>] [--config <path>] [--watch] [--verbose] [--offline] [--locked]

# Install dependencies
pcl install [packages...] [--save] [--save-dev] [--production] [--update]
             [--allow-unpublished] [--env dev|staging|prod] [--verbose] [--offline] [--locked]
```

## Quick Start

```bash
# 1. Create new project
pcl init my-persona-library

# 2. Build project
pcl build

# 3. Install a dependency published in your registry
pcl install code-reviewer --save
```

Packages come from the registry you configure; recording and publishing them
is [the registry guide](../guides/REGISTRY-USAGE.md).

## pcl.json

**Minimal**:

```json
{
  "name": "my-package",
  "version": "1.0.0",
  "main": "index.pcl"
}
```

**With Build Config**:

```json
{
  "name": "my-package",
  "version": "1.0.0",
  "build": {
    "srcDir": "src",
    "outDir": "dist",
    "targets": ["prompt", "json", "typescript"]
  },
  "dependencies": {
    "code-reviewer": "^1.0.0"
  }
}
```

`skillSources` opts the project into remote skills for `skills: [ … ]`
(ADR-081) — see [the build system](../BUILD-SYSTEM.md#remote-skills). `scripts`,
and `bundle` or `sourcemap` set to `true`, are refused.

## Build Targets

- `prompt` - Text prompts (.prompt.txt)
- `json` - JSON representation (.json)
- `yaml` - YAML representation (.yaml)
- `typescript` - TypeScript types (.ts)
- `markdown` - Documentation (.md)

## Version Specifiers

- `1.2.3` - Exact version
- `^1.2.3` - >=1.2.3 <2.0.0 (caret)
- `~1.2.3` - >=1.2.3 <1.3.0 (tilde)
- `latest` - Latest version
- `*` - Any version

## Common Workflows

### New Project

```bash
pcl init my-project
pcl install code-reviewer --save
pcl build
```

### Add Dependency

```bash
pcl install my-persona --save
pcl build
```

### Production Build

```bash
pcl install --production
pcl build   # minified with "minify": true under "build" in pcl.json
```

There is no `--minify` CLI flag on `pcl build` — minification is a `pcl.json`
config key only, read as `build.minify === true` and passed to every
emitter. Verified 2026-12-20: setting it produced single-line JSON output
from `pcl build`, where the default (`false`) is pretty-printed.

## Directory Structure

```
my-project/
├── pcl.json          # Project manifest
├── pcl-lock.json     # Lock file
├── src/              # Source files
│   └── index.pcl
├── dist/             # Build output
└── pcl_modules/      # Dependencies
```

## Options

### Init Options

- `--force` - Overwrite existing pcl.json
- `--description <text>`, `--author <name>`, `--license <id>` - set the matching `pcl.json` fields
- `--verbose` - print each step of initialization in detail (`pcl init testproj --verbose`, exit 0, verified 2026-12-20)

### Build Options

- `--target <target>` / `-t` - Build target: `prompt`, `json`, `yaml`, `typescript` or `markdown` (default: `pcl.json`'s `build.targets`)
- `--config <path>` - Path to pcl.json
- `--watch` - Watch for changes
- `--verbose` / `-v` - Show detailed output

### Install Options

- `--save` - Save to dependencies
- `--save-dev` - Save to devDependencies
- `--production` - Skip devDependencies
- `--update` - re-resolve every dependency against the registry and rewrite the lock, instead of installing what it already locks (without it, an existing `pcl-lock.json` is binding, and a download whose content no longer matches its recorded integrity is refused)
- `--allow-unpublished` - install a draft (unpublished) artifact, in any environment, with a warning (ADR-062). Without it, only `--env dev` does
- `--env dev|staging|prod` - the deployment environment (ADR-062), `PCL_ENV` otherwise, `prod` by default; `dev` alone permits installing an unpublished artifact
- `--verbose` / `-v` - Show detailed output
- `--offline` / `--locked` (also on `build`) - remote skills (ADR-081): fetch nothing / refuse any new or changed pin and a missing lock

Every install is checked against `pcl-lock.json`'s recorded SHA-256
integrity for that artifact's source; a mismatch is refused, not warned.

## Troubleshooting

### pcl.json not found

```bash
pcl init
```

### Build errors

```bash
pcl build --verbose
```

### Dependency conflicts

```bash
pcl install --update
```

`--update` re-resolves against the registry and rewrites the lock, keeping its
remote-skill pins. A lock that cannot be read is refused, never regenerated:
restore it from version control.

## Full Documentation

See [docs/BUILD-SYSTEM.md](../BUILD-SYSTEM.md) for complete guide.

---

**Last Updated:** 2026-12-20 (every command and option above checked against
`src/cli/surface.ts`; `pcl init --verbose`, `pcl build` with `minify: true`
and the install options re-run for real on this date)
