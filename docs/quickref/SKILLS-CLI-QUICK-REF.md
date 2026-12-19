# PCL Skills CLI - Quick Reference

## Commands

```bash
# Import skills
pcl skill import <source> [-o <output>] [-v]

# Export skills
pcl skill export <source> [-o <output>] [--format claude-code|agentskills|pcl]

# Validate skills
pcl skill validate <source> [--spec <spec>] [-v]

# List all skills
pcl skill list [-v]

# Show skill info
pcl skill info <name|path> [-v]

# Write a new skill from a template
pcl skill create <name> [--template <type>] [--description <text>]
                        [--category <name>] [--complexity <level>]
                        [--tools <list>] [--author <name>] [-o <file>]

# Write a new skill interactively
pcl skill wizard

# Lint a skill for quality
pcl skill lint <file> [--strict]

# Compile a skill and print its hash and metadata
pcl skill compile <file> [-o <file>] [--format <json|yaml|table|list|pretty>] [-v]

# Rewrite a skill to spend fewer tokens
pcl skill optimize <file> [-o <file>] [--aggressive] [--dry-run]

# Check a skill's examples and declared dependencies
pcl skill test <file> [--example <n>] [--composition] [--benchmark] [--directory <dir>] [-v]

# Install a skill from the standard library, the registry or a path
pcl skill install <ref> [--directory <dir>] [--backend <name>] [--force]

# Publish a skill to the registry
pcl skill publish <file> [--public] [--tags <list>] [--author <name>]
                         [--license <id>] [--backend <name>]

# Search the registry for published skills
pcl skill search [query] [--category <name>] [--complexity <level>]
                 [--tools <list>] [--tags <list>] [--limit <n>] [--offset <n>]
                 [--format <json|yaml|table|list|pretty>] [--backend <name>]
```

## What these commands do and do not do

- `pcl skill test` **checks** a skill: it inspects each example block's shape and
  looks for the declared dependencies on disk. It does **not** execute the
  examples — PCL runs nothing a skill document carries — so its verdicts read
  `Complete` / `Incomplete`, never `Pass`.
- `pcl skill publish` takes the version from the document's own `version:`
  field. A skill without one is refused rather than published under an invented
  version, so `pcl skill create` writes `version: 0.1.0` into every template.
- `pcl skill install` resolves a bare name against the standard library,
  `./path/to/SKILL.md` against the filesystem, and `@org/package/skill[@version]`
  against the registry. A flat name published by `pcl skill publish` is findable
  with `pcl skill search` but is not yet installable by reference. It writes
  `.claude/skills/<name>/SKILL.md` — the layout Claude Code reads — and prints
  the declaration that composes it: `skill CodeReview from "code-review"`, then
  `persona P requires(CodeReview) { … }` (ADR-053). A skill whose name is not
  an Agent Skills name is refused rather than written outside that directory.
- Every registry command refuses with `no registry to talk to` and points at
  `pcl registry init` when the named backend is not configured. None of them
  reports success without having written or read anything.

## Common Tasks

### Import from Claude Code

```bash
pcl skill import ~/.claude/skills/ -o ./skills/
```

### Validate Skills

```bash
# Agent Skills spec (default)
pcl skill validate ./skills/

# Claude Code spec
pcl skill validate ./skills/ --spec claude-code
```

### List Available Skills

```bash
pcl skill list --verbose
```

### Show Skill Details

```bash
pcl skill info python-expert
```

## Options

- `-o, --output <dir>` - Output directory/file
- `--spec <spec>` - Specification: `agentskills` (default) or `claude-code`
- `--format <fmt>` - compile, search: `json`, `yaml`, `table`, `list` or `pretty`;
  export: `claude-code` (default), `agentskills` or `pcl`

A directory given to `import` or `validate` is searched for SKILL.md files
at every depth.

- `-v, --verbose` - Show detailed output

## Auto-Discovery Locations

Searched in this order. The first location holding a given skill name wins, so
a personal or project skill shadows the standard library copy; `--verbose`
prints the winning `Location:` and every `Shadows:` path it hid.

1. `~/.claude/skills/` - Personal Claude Code skills
2. `./.claude/skills/` - Project Claude Code skills
3. `./examples/skills/` - PCL example skills
4. `./skills/` - PCL project skills
5. The standard library shipped with this installation - `<category>/<name>/SKILL.md`

A skill directory is found up to two levels below a search root, and a bare
`*.md` at the root of one counts as a legacy flat skill only if it carries YAML
frontmatter.

## Validation Rules

### Agent Skills Name Pattern

```
✅ python-expert
✅ code-review
✅ data-analysis-pro

❌ Python Expert   (spaces)
❌ python_expert   (underscores)
❌ PythonExpert    (capitals)
```

**Pattern**: `^[a-z][a-z0-9-]*$` (lowercase, numbers, hyphens only)

## Exit Codes

- `0` - Success
- `1` - Error or validation failed

## Examples

```bash
# Import all Claude Code skills
pcl skill import ~/.claude/skills/ -o ./skills/

# Validate all skills
pcl skill validate ./skills/ --spec agentskills

# Export for sharing
pcl skill export ./skills/my-skill/SKILL.md -o ~/shared/

# List with details
pcl skill list --verbose

# Show full info
pcl skill info my-skill --verbose
```

## Documentation

Full guide: [docs/skills/CLI-USAGE.md](../skills/CLI-USAGE.md)
