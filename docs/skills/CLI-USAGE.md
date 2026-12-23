# PCL Skills CLI — import, export, validate and inspect

## Overview

This page is the reference for the `pcl skill` commands that move a skill
between formats and look at it: `import`, `export`, `convert`, `sync`,
`validate`, `list`, `info`, `stats` and `report`. The other `pcl skill`
commands are documented where they are used:

| Command                                                   | Documented in                                                                                         |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `install`                                                 | [Skills Integration Guide](SKILLS_INTEGRATION_GUIDE.md) — putting a skill where a persona can name it |
| `create`, `wizard`, `lint`, `compile`, `optimize`, `test` | [Skill Authoring Guide](SKILL-AUTHORING-GUIDE.md)                                                     |
| `publish`, `search`                                       | [Publishing a skill](SKILL-PUBLISHING.md)                                                             |

Every command, with its options, is listed on one page in the
[quick reference](../quickref/SKILLS-CLI-QUICK-REF.md) and by `pcl help`.
Which SKILL.md fields round-trip, and which PCL applies, is in
[Claude Code compatibility](CLAUDE-CODE-COMPATIBILITY.md) and
[Agent Skills compatibility](AGENT-SKILLS-COMPATIBILITY.md).

---

## Installation

The skills CLI is included with PCL. After building:

```bash
npm run build
npm link  # Optional: makes 'pcl' command available globally
```

---

## Commands

### `pcl skill import`

Import skill(s) from SKILL.md format into your project.

**Syntax**:

```bash
pcl skill import <source> [options]
```

**Arguments**:

- `<source>` - Path to a SKILL.md file, a `.pcl` skill, or a directory

**Options**:

- `-o, --output <dir|file.pcl>` - Output directory (default: `./skills`), or a `.pcl` file: one skill imported into a `skill` declaration
- `--recursive` - Search a directory at every depth. Without it, a directory is searched in the skill layouts: `<dir>/<name>/SKILL.md`, `<dir>/<group>/<name>/SKILL.md` and a flat `<dir>/<name>.md`. A symbolic link to a directory is not followed, and a tree deeper than 64 levels is refused.
- `--dry-run` - Print each file the import would write (new, unchanged, or replacing an existing file) and write nothing
- `-v, --verbose` - Show detailed output

Two skills of one directory that would import to the same path are refused; a
failed skill makes the command exit 1 after the others are imported.

**Examples**:

Import a single skill:

```bash
pcl skill import ~/.claude/skills/python-expert/SKILL.md -o ./skills/
```

Import all Claude Code skills:

```bash
pcl skill import ~/.claude/skills/ -o ./skills/
```

Import every SKILL.md at any depth, checking first what would be written:

```bash
pcl skill import ~/work/skills/ -o ./skills/ --recursive --dry-run
pcl skill import ~/work/skills/ -o ./skills/ --recursive
```

Import into a PCL declaration:

```bash
pcl skill import ~/.claude/skills/python-expert/SKILL.md -o skills/python-expert.skill.pcl
```

Import with verbose output:

```bash
pcl skill import ~/.claude/skills/code-reviewer/SKILL.md -o ./skills/ --verbose
```

**Output Structure**:

```
./skills/
├── python-expert/
│   └── SKILL.md
├── code-reviewer/
│   └── SKILL.md
└── data-analyst/
    └── SKILL.md
```

**Output**:

```
Importing c:\Users\...\python-expert\SKILL.md...
✓ Imported skill: python-expert
  Output: ./skills/python-expert/SKILL.md
```

---

### `pcl skill export`

Write a skill in one of three formats: a Claude Code SKILL.md, an Agent
Skills SKILL.md, or a `.pcl` skill declaration.

**Syntax**:

```bash
pcl skill export <source> [options]
```

**Arguments**:

- `<source>` - A SKILL.md, or a `.pcl` file that declares exactly one skill
  (it must pass `pcl check`)

**Options**:

- `-o, --output <path>` - Output file, or a directory: a SKILL.md is written to
  `<dir>/<name>/SKILL.md`, a `.pcl` to `<dir>/<name>.pcl`
- `-f, --format <format>` - `claude-code` (default), `agentskills` or `pcl`
- `--validate` - Hold the written document to its format's specification and read it back before writing; on a failure nothing is written (exit 1)

Every format carries every field of the skill: read back, the document is the
skill it was written from.

| Format        | Writes                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claude-code` | SKILL.md with Claude Code's frontmatter (`allowed-tools` as a list, `model`, `context`, `agent`, `hooks`, `user-invocable`); PCL's own fields in a trailing `<!-- PCL Metadata -->` comment                                                                                                                                                                                                                                                     |
| `agentskills` | SKILL.md held to the Agent Skills specification's top-level keys: `name`, `description`, `license`, `compatibility`, `metadata` and `allowed-tools` (space-delimited). Version, category, complexity, author, dependencies, conflicts and free-form metadata go in `metadata`; Claude Code's settings too, as `claude-code.model`, `claude-code.context`, `claude-code.agent`, `claude-code.hooks` (JSON text) and `claude-code.user-invocable` |
| `pcl`         | `skill <name> { … }` with `description`, `instructions`, `category`, `tools`, `dependencies`, `examples`, and every other SKILL.md field in [`frontmatter: { … }`](../reference/LANGUAGE.md#skill-frontmatter); hyphens in the name become underscores and come back on reading, and a name the identifier cannot say is kept in `frontmatter: { name: "…" }`                                                                                   |

What a SKILL.md's own spelling would read back differently — whitespace
around the instructions, an example appended under `## Examples`, a `.pcl`
skill's `items`, `constraints { }` and `verify { }` — is recorded under
`pcl.exact` and restored on reading, unless the field was edited in the
SKILL.md since: then the edit wins.

A skill the format cannot hold is refused, never bent: a name outside the
Agent Skills rule (lowercase words joined by single hyphens, 64 characters at
most), a description over 1024 characters, a tool with a space outside its
parentheses for `agentskills`; free-form metadata that is not text, or named
like a field of its own (`version`). Exit 1.

**Examples**:

Export to current directory:

```bash
pcl skill export ./skills/python-expert/SKILL.md
```

Export to specific directory:

```bash
pcl skill export ./skills/python-expert/SKILL.md -o ~/.claude/skills/python-expert/
```

Export for Agent Skills, or as a PCL declaration:

```bash
pcl skill export ./skills/python-expert/SKILL.md --format agentskills -o ~/.agentskills/
pcl skill export ./skills/python-expert/SKILL.md --format pcl -o python-expert.pcl
```

Export with validation:

```bash
pcl skill export ./my-skill.pcl --format agentskills -o ~/.agentskills/my-skill/ --validate
```

**Output**:

```
Exporting c:\Projets\...\python-expert\SKILL.md...
✓ Exported skill: python-expert
  Format: claude-code
  Output: C:/Users/.../python-expert.md
```

---

### `pcl skill validate`

Validate skill(s) against Agent Skills or Claude Code specification.

**Syntax**:

```bash
pcl skill validate <source> [options]
```

**Arguments**:

- `<source>` - Path to a SKILL.md file, a `.pcl` skill, or a directory

**Options**:

- `--spec <spec>` - Specification: `agentskills` or `claude-code` (default: `agentskills`)
- `--recursive` - Search a directory at every depth (see `import`)
- `--strict` - Count every warning as an error: the skill fails on it (exit 1)
- `-v, --verbose` - Show warnings

**Examples**:

Validate against Agent Skills spec:

```bash
pcl skill validate ./skills/python-expert/SKILL.md --spec agentskills
```

Validate against Claude Code spec:

```bash
pcl skill validate ./skills/python-expert/SKILL.md --spec claude-code
```

Validate all skills in directory:

```bash
pcl skill validate ./skills/ --spec agentskills
pcl skill validate ./skills/ --spec claude-code --recursive
```

Fail on warnings too, before publishing:

```bash
pcl skill validate my-skill.md --strict
```

**Output (Valid)**:

```
Validating python-expert against agentskills...
✓ Valid agentskills skill

Warnings:
  - No examples provided. Examples help users understand usage.
```

**Output (Invalid)**:

```
Validating test-skill against agentskills...
✗ Validation failed

Errors:
  - Invalid skill name: "Test Skill". Must match pattern: ^[a-z][a-z0-9-]*$
  - Missing or empty instructions
```

---

### `pcl skill convert`

Convert a skill between a SKILL.md and a `.pcl` declaration, and prove the
conversion lost nothing: the file written is read back from disk and must be
the source skill, or the command fails.

```bash
pcl skill convert <source> [-o <path>] [--format <format>]
```

The target format is `--format`, or the one `-o` names by its extension
(`.pcl`; anything else a Claude Code SKILL.md), or the other side of the
source: a SKILL.md becomes a `.pcl`, a `.pcl` a SKILL.md. Without `-o` the
file is written beside the source. `-o` naming a format `--format`
contradicts, or naming the source itself, is refused.

```bash
pcl skill convert ./skills/pdf-processing/SKILL.md -o ./skills/pdf-processing/skill.pcl
pcl skill convert ./skills/pdf-processing/skill.pcl --format agentskills -o ./out/
```

---

### `pcl skill sync`

Keep a skill's two files — a `.pcl` and a SKILL.md, or two SKILL.md — the same
skill.

```bash
pcl skill sync <file> <file> [--check] [--format <format>]
```

When they differ, the file modified last is the edit, and the other is
rewritten from it in its own format (an Agent Skills SKILL.md stays one;
`--format` chooses for a SKILL.md that does not exist yet). A file that does
not exist is written from the other. Two different files modified at the
same instant are refused. `--check` writes nothing and exits 1 naming the
fields that differ — for CI.

```bash
pcl skill sync ./skills/review.pcl ./.claude/skills/review/SKILL.md
pcl skill sync ./skills/review.pcl ./.claude/skills/review/SKILL.md --check
```

---

### `pcl skill stats`

What the registry records for a published skill.

```bash
pcl skill stats <name> [--backend <name>] [-f json|yaml]
```

For each skill artefact `<name>` designates — a scoped `@org/package/skill`, or
a bare skill name, which matches that skill in every scope: head version, author, whether it is
published, downloads, views, stars, last access, and every version with its
yanked mark. A registry install by `pcl skill install @org/package/skill`
counts a download, as a download over the HTTP API does. The registry keeps no
ratings, reviews, active users or quality tiers, so none is printed. A name the
registry does not hold exits 1.

---

### `pcl skill report`

```bash
pcl skill report <@org/package/skill | name> --reason "…"
```

Files nothing. An abuse report is filed by the account reporting, through the
authenticated HTTP API (`POST /api/v1/artifacts/:id/reports`, body
`{ "reason": "…" }` and optionally `"version"`). This command opens the
registry directly, as its administrator: it checks the reason with the route's
own rule (10 to 2000 characters, on one line, no control or invisible
character), names the one artefact meant, prints the route with its id, and
exits 1. As the administrator, read what was filed with `pcl registry report
list --artifact <id>`, close it with `pcl registry report resolve <id> --note
"…"`, and withdraw a version with `pcl registry yank`.

Over HTTP, an account may report an artifact it can read and holds no write
grant on — its owner and editors yank or update it instead. One open report per
account, artifact and version (409 `REPORT_ALREADY_OPEN`); at most 20 reports
per account in any 24 hours (429 `REPORT_QUOTA_EXCEEDED`). `GET /api/v1/reports`
shows an account the reports it filed and, with `?artifactId=`, the owner and
editors of that artifact its reports without who filed them. A report changes
nothing about the artifact. The reporter is set to null 180 days after the
report is resolved, and when the account is deleted; purging the artifact
leaves its reports.

---

### `pcl skill list`

List all skills discovered in common locations.

**Syntax**:

```bash
pcl skill list [options]
```

**Options**:

- `-v, --verbose` - Show detailed information (path, tools, model)

**Search Locations**:

1. `~/.claude/skills/` - Personal Claude Code skills
2. `./.claude/skills/` - Project Claude Code skills
3. `./examples/skills/` - PCL example skills
4. `./skills/` - PCL project skills

**Examples**:

List all skills:

```bash
pcl skill list
```

List with details:

```bash
pcl skill list --verbose
```

**Output (Normal)**:

```
Discovering skills...

Found 1 skill(s):

● python-expert
  Expert-level Python programming with PEP 8 standards and modern best practices.
```

**Output (Verbose)**:

```
Discovering skills...

Found 1 skill(s):

● python-expert
  Expert-level Python programming with PEP 8 standards and modern best practices.
  Path: <project folder>\examples\skills\python-expert\SKILL.md
  Tools: Read, Write, Bash(python:*)
```

---

### `pcl skill info`

Show detailed information about a skill.

**Syntax**:

```bash
pcl skill info <name|path> [options]
```

**Arguments**:

- `<name|path>` - Skill name (e.g., `python-expert`) or path to SKILL.md

**Options**:

- `-v, --verbose` - Show full instructions (preview)

**Examples**:

Show info by name:

```bash
pcl skill info python-expert
```

Show info by path:

```bash
pcl skill info ./skills/python-expert/SKILL.md
```

Show with instructions preview:

```bash
pcl skill info python-expert --verbose
```

**Output (Normal)**:

```
python-expert

Expert-level Python programming with PEP 8 standards and modern best practices.

Metadata:
  Path: <project folder>\examples\skills\python-expert\SKILL.md

Allowed Tools:
  - Read
  - Write
  - Bash(python:*)
```

**Output (Verbose)**:

```
python-expert

Expert-level Python programming with PEP 8 standards and modern best practices.

Metadata:
  Path: <project folder>\examples\skills\python-expert\SKILL.md

Allowed Tools:
  - Read
  - Write
  - Bash(python:*)

Instructions:
# Python Expert

You are an expert Python developer with deep knowledge of Python 3.10+ features...

  ... (truncated)
```

---

## Validation Rules

### Agent Skills Specification

**Name Requirements**:

- Lowercase letters and digits joined by single hyphens
  (`^[a-z0-9]+(-[a-z0-9]+)*$`), at most 64 characters — no leading, trailing
  or doubled hyphen, no space, underscore or capital
- The same rule a persona's `skills: [ … ]` applies to a bare name, so a skill
  that validates can be referenced by its name

**Valid Names**:

```
✅ python-expert
✅ code-review
✅ data-analysis-pro
```

**Invalid Names**:

```
❌ Python Expert   (spaces)
❌ python_expert   (underscore)
❌ PythonExpert    (capital letters)
```

**Required Fields**:

- `name` - Skill identifier
- `description` - When to use this skill

**Optional Fields**:

- `allowed-tools` - Tool restrictions
- `license` - License type
- `compatibility` - Compatible platforms
- `metadata` - Additional key-value pairs

### Claude Code Specification

**Required Fields** (the same two as Agent Skills; `--spec claude-code` checks
that `name` is present, not its spelling):

- `name` - Skill identifier
- `description` - When to use this skill

**Optional Fields**:

- `allowed-tools` - Array of tool names
- `model` - Preferred model (e.g., `claude-sonnet-4`)
- `context` - Must be `fork` or omitted
- `agent` - Agent type hint
- `user-invocable` - Boolean, user can invoke directly

**Context Field**:

```yaml
# Valid
context: fork

# Invalid
context: isolated  # Must be "fork" or omitted
```

---

## Workflows

### Importing Claude Code Skills

**Scenario**: You have Claude Code skills at `~/.claude/skills/` and want to use them in PCL.

```bash
# 1. Import all Claude Code skills
pcl skill import ~/.claude/skills/ -o ./skills/

# 2. List imported skills
pcl skill list

# 3. Validate compatibility
pcl skill validate ./skills/ --spec claude-code

# 4. Check details of a specific skill
pcl skill info python-expert --verbose
```

### Creating and Sharing Skills

**Scenario**: You've created a PCL skill and want to share it.

```bash
# 1. Export to Claude Code format
pcl skill export ./my-skill/SKILL.md -o ~/.claude/skills/my-skill/

# 2. Validate against both specs
pcl skill validate ./my-skill/SKILL.md --spec agentskills
pcl skill validate ./my-skill/SKILL.md --spec claude-code

# 3. Share the SKILL.md file
# Users can import it with:
# pcl skill import path/to/my-skill/SKILL.md -o ./skills/
```

### Batch Validation

**Scenario**: You have many skills and want to ensure they all pass validation.

```bash
# Validate all skills against Agent Skills spec
pcl skill validate ./skills/ --spec agentskills --verbose

# Output shows each skill's status
✓ python-expert
✓ code-reviewer
✗ invalid-skill
    - Invalid skill name: "Invalid Skill"
    - Missing required field: description

Validation complete: 2 valid, 1 invalid
```

---

## Integration with PCL Personas

`pcl skill import` writes skill files; it does not make a persona compose
them. A persona names a skill in its `skills: [ … ]` list — a name looked up in
the project's `.claude/skills/<name>/SKILL.md` (where `pcl skill install`
writes), then the standard library — or a relative path to the file:

```pcl
persona PythonDeveloper {
  intent: "Write and review Python services"
  temperature: 0.3
  tier: deep

  // A standard library skill by name, and a SKILL.md imported into ./skills
  skills: [python-expert, "./skills/testing/SKILL.md"]
}
```

A reference that cannot be read is an error. The forms, the lookup order and
the pins are in the [Skills Integration Guide](SKILLS_INTEGRATION_GUIDE.md).

---

## Troubleshooting

### Skill Not Found

**Problem**:

```
Error: Skill not found: python-expert
Available skills:
  - code-reviewer
```

**Solution**:

- Use `pcl skill list` to see all available skills
- Check skill name matches exactly (case-sensitive)
- Verify skill is in a searched location

### Invalid Skill Name

**Problem**:

```
Validation failed
  - Invalid skill name: "Python Expert". Agent Skills names are lowercase letters and digits joined by single hyphens, at most 64 characters
```

**Solution**:

- Rename skill to use lowercase and hyphens
- Valid: `python-expert`
- Invalid: `Python Expert`, `python_expert`, `PythonExpert`

### Import Failed

**Problem**:

```
Error importing ~/.claude/skills/my-skill/SKILL.md: Invalid SKILL.md format
```

**Solution**:

- Check file has YAML frontmatter:
  ```yaml
  ---
  name: skill-name
  description: Description here
  ---
  ```
- Verify frontmatter is valid YAML
- Ensure markdown body follows frontmatter

---

## Advanced Usage

### Custom Output Directories

```bash
# Export multiple skills to different locations
pcl skill export ./skills/python-expert/SKILL.md -o ~/shared/skills/python/
pcl skill export ./skills/code-reviewer/SKILL.md -o ~/shared/skills/review/
```

### Filtering by Specification

```bash
# Only show Agent Skills compatible skills
pcl skill validate ./skills/ --spec agentskills | grep "✓"

# Only show Claude Code compatible skills
pcl skill validate ./skills/ --spec claude-code | grep "✓"
```

### Scripting

```bash
# Find all skills with errors
pcl skill validate ./skills/ --spec agentskills 2>&1 | grep "✗"

# Export all valid skills
for skill in $(pcl skill list | grep "●" | awk '{print $2}'); do
  pcl skill export ./skills/$skill/SKILL.md -o ~/exports/$skill/
done
```

---

## Examples

### Complete Workflow Example

```bash
# 1. Discover what skills are available
pcl skill list

# 2. Get details about a skill
pcl skill info python-expert

# 3. Import a skill from Claude Code
pcl skill import ~/.claude/skills/python-expert/SKILL.md -o ./skills/

# 4. Validate the imported skill
pcl skill validate ./skills/python-expert/SKILL.md --spec agentskills

# 5. Export to share with others
pcl skill export ./skills/python-expert/SKILL.md -o ~/shared/python-expert.md
```

### Batch Operations

```bash
# Import all Claude Code skills
pcl skill import ~/.claude/skills/ -o ./skills/ --verbose

# Validate all imported skills
pcl skill validate ./skills/ --spec agentskills

# List all skills with details
pcl skill list --verbose
```

---

## Best Practices

### 1. Validation Before Distribution

Always validate before sharing:

```bash
pcl skill validate my-skill/SKILL.md --spec agentskills
pcl skill validate my-skill/SKILL.md --spec claude-code
```

### 2. Use Verbose Mode for Debugging

When troubleshooting:

```bash
pcl skill import source/ -o dest/ --verbose
```

### 3. Organize Skills by Category

```
skills/
├── programming/
│   ├── python-expert/
│   ├── javascript-expert/
│   └── rust-expert/
├── devops/
│   ├── docker-expert/
│   └── kubernetes-expert/
└── data/
    ├── data-analysis/
    └── ml-engineering/
```

### 4. Version Control

Include skills in version control:

```bash
git add skills/
git commit -m "Add python-expert skill"
```

### 5. Regular Validation

Add to CI/CD:

```bash
# In .github/workflows/validate.yml
- name: Validate Skills
  run: pcl skill validate ./skills/ --spec agentskills
```

---

## API Reference

See [src/cli/commands/skills.ts](../../src/cli/commands/skills.ts) for the TypeScript API.

---

## Related Documentation

- [Skills Integration Guide](SKILLS_INTEGRATION_GUIDE.md) — composing a skill into a persona
- [Claude Code Compatibility](CLAUDE-CODE-COMPATIBILITY.md)
- [Agent Skills Compatibility](AGENT-SKILLS-COMPATIBILITY.md)
- [The skills library API](SKILL_RUNTIME.md) — `@pcl/sdk/skills`

---

**Last Updated**: 2026-12-20
