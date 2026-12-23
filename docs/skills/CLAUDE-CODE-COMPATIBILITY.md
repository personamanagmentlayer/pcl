# Claude Code Skill Compatibility

PCL Skills interoperate with Claude Code's SKILL.md format: `name`, `description`, `instructions`/the Markdown body, `examples` and `allowed-tools`/`tools` round-trip and are applied on both sides. Several SKILL.md fields — `context: fork`, `model`, `agent`, `hooks`, `user-invocable` — have no PCL equivalent: PCL carries them through import/export without loss, but does not act on them (see the [Compatibility Matrix](#compatibility-matrix)).

---

## Overview

- **PCL Format**: `.skill.pcl` files for programmatic skill definitions
- **Claude Code Format**: `SKILL.md` files for markdown-based skills
- **Interoperability**: PCL can import/export Claude Code skills, and vice versa
- **Composing one into a persona** — `skills: [python-expert]` after
  `pcl skill install`, which writes the same `.claude/skills/<name>/SKILL.md`
  layout Claude Code reads — is the
  [Skills Integration Guide](SKILLS_INTEGRATION_GUIDE.md)

---

## Format Mapping

A `.pcl` skill declares its identifier, `description`, `instructions`,
`items`, `category`, `tools`, `dependencies`, `examples`, `constraints { }`,
`verify { }` and `frontmatter: { … }` — and nothing else: any other property
is refused
([E_SEMANTIC_140](../reference/ERROR-CODES.md#e_semantic_140-unknown-skill-property)).
`frontmatter: { … }` holds the SKILL.md fields no member holds — `version`,
`author`, `license`, `compatibility`, `model`, `context`, `agent`, `hooks`,
`user-invocable`, `metadata` — so a skill converts both ways without loss
([Skill frontmatter](../reference/LANGUAGE.md#skill-frontmatter)). It is
carried, never applied.

### PCL Skill → Claude Code SKILL.md

| PCL member                                                           | Claude Code Field         | Mapping                                                |
| -------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------ |
| identifier                                                           | `name`                    | `python_expert` is written `python-expert`             |
| `description`                                                        | `description`             | Direct 1:1                                             |
| `instructions`                                                       | Markdown body             | Converted to markdown                                  |
| `examples`                                                           | Markdown examples         | Formatted as code blocks                               |
| `tools`                                                              | `allowed-tools`           | Direct array mapping                                   |
| `frontmatter` `model`, `context`, `agent`, `hooks`, `user-invocable` | the same frontmatter keys | Direct 1:1                                             |
| `category`, `dependencies`, `frontmatter` `version`, `license`       | PCL comment               | Kept in the trailing `<!-- PCL Metadata … -->` comment |

### Claude Code SKILL.md → PCL Skill

| Claude Code Field                                                            | PCL member                 | Mapping                                     |
| ---------------------------------------------------------------------------- | -------------------------- | ------------------------------------------- |
| `name`                                                                       | identifier                 | `python-expert` is declared `python_expert` |
| `description`                                                                | `description`              | Direct 1:1                                  |
| `allowed-tools`                                                              | `tools`                    | Direct array mapping                        |
| Markdown body                                                                | `instructions`             | Triple-quoted string                        |
| Code examples                                                                | `examples`                 | Extracted and structured                    |
| `model`, `context`, `agent`, `hooks`, `user-invocable`, `version`, `license` | `frontmatter: { … }`       | Carried, not applied                        |
| `category`, `dependencies`                                                   | `category`, `dependencies` | Direct                                      |

---

## Example: Python Expert Skill

### PCL Format (`python-expert.skill.pcl`)

```pcl
skill python_expert {
  description: "Expert-level Python programming with PEP 8 standards. Use when writing Python code, debugging Python, or explaining Python concepts."
  category: "programming"

  instructions: """
  # Python Expertise

  When working with Python code:

  1. **Follow PEP 8**: Use Black formatter defaults (88 char lines)
  2. **Type hints**: Always include type annotations
  3. **Error handling**: Use specific exception types
  4. **Best practices**: f-strings, pathlib, dataclasses

  ## Code Quality
  - Use meaningful variable names
  - Keep functions focused (single responsibility)
  - Write docstrings for public functions
  """

  examples: [
    {
      description: "Type-hinted function with error handling"
      code: """
      from typing import List, Optional

      def process_items(
          items: List[str],
          limit: Optional[int] = None
      ) -> List[str]:
          if limit is not None and limit < 0:
              raise ValueError(f"Limit must be non-negative, got {limit}")
          return items[:limit] if limit else items
      """
    }
  ]

  tools: ["Read", "Write", "Bash(python:*)"]
}
```

The version, the author and the license have no `.pcl` spelling: they are
written in the SKILL.md below (the PCL comment at its end), never in the
skill declaration.

### Claude Code Format (`SKILL.md`)

````markdown
---
name: python-expert
description: Expert-level Python programming with PEP 8 standards. Use when writing Python code, debugging Python, or explaining Python concepts.
allowed-tools:
  - Read
  - Write
  - Bash(python:*)
---

# Python Expert

When working with Python code:

1. **Follow PEP 8**: Use Black formatter defaults (88 char lines)
2. **Type hints**: Always include type annotations
3. **Error handling**: Use specific exception types
4. **Best practices**: f-strings, pathlib, dataclasses

## Code Quality

- Use meaningful variable names
- Keep functions focused (single responsibility)
- Write docstrings for public functions

## Examples

### Type-hinted function with error handling

```python
from typing import List, Optional

def process_items(
    items: List[str],
    limit: Optional[int] = None
) -> List[str]:
    if limit is not None and limit < 0:
        raise ValueError(f"Limit must be non-negative, got {limit}")
    return items[:limit] if limit else items
```

---

<!-- PCL Metadata
version: 1.0.0
author: PCL Standard Library
license: MIT
category: programming
-->
````

---

## CLI Commands for Conversion

### Export a skill to a SKILL.md

`pcl skill export` reads one SKILL.md — or one `.pcl` file declaring one
skill — and writes it in the frontmatter Claude Code reads (the default
`--format claude-code`). It takes a file, not a directory.

```bash
# Export one skill
pcl skill export ./skills/python-expert/SKILL.md -o ~/.claude/skills/python-expert/

# Check it against the Claude Code specification
pcl skill validate ~/.claude/skills/python-expert/SKILL.md --spec claude-code
```

### Import SKILL.md files

`pcl skill import` copies SKILL.md files under an output directory
(`<output>/<name>/SKILL.md`), or one skill into a `.pcl` declaration when
`-o` names a `.pcl` file. A directory is searched in the skill layouts
(`<dir>/<name>/SKILL.md`, `<dir>/<group>/<name>/SKILL.md`); `--recursive`
searches it at every depth. `--dry-run` prints what would be written and
writes nothing.

```bash
# Import one skill, as a SKILL.md or as a PCL declaration
pcl skill import ~/.claude/skills/python-expert/SKILL.md -o skills/
pcl skill import ~/.claude/skills/python-expert/SKILL.md -o skills/python-expert.skill.pcl

# Import every Claude Code skill
pcl skill import ~/.claude/skills/ -o skills/

# Preview an import without writing
pcl skill import ~/.claude/skills/python-expert/SKILL.md --dry-run
```

---

## Bidirectional Workflow

### Use Case 1: Develop in PCL, Deploy to Claude Code

1. Write skill in PCL format (type-safe, structured)
2. Test with PCL runtime
3. Export to SKILL.md format
4. Deploy to `~/.claude/skills/`
5. Claude Code automatically discovers skill

### Use Case 2: Import Claude Code Skills to PCL

1. Download/create skills in Claude Code format
2. Import to PCL format
3. Use in PCL personas and workflows
4. Benefit from PCL's checks: tool policy, attribution, pins

### Use Case 3: Hybrid Approach

1. Maintain skills in both formats
2. Use PCL for programmatic composition
3. Use SKILL.md for Claude Code integration
4. Keep the two in step with `pcl skill sync skill.pcl SKILL.md`: the file
   edited last rewrites the other; `--check` fails CI when they differ

---

## Advanced Features

### Multi-File Skills

**PCL Approach:**

A `.pcl` skill has no `files:` member: it cannot reference or bundle other
files, and nothing in PCL reads `@import(…)` inside instructions. The files
beside it are the directory's, as they are for a SKILL.md:

```pcl
skill complex_skill {
  description: "Multi-file skill example"

  instructions: """
  # Main Instructions

  See also reference.md for detailed API docs and examples.md for more
  examples, in this skill's directory.
  """
}
```

**Claude Code Approach:**

```markdown
---
name: complex-skill
description: Multi-file skill example
---

# Main Instructions

For detailed API reference, see reference.md.
For more examples, see examples.md.
```

Both approaches maintain the same directory structure:

```
complex-skill/
├── SKILL.md or complex-skill.skill.pcl
├── reference.md
├── examples.md
└── scripts/helper.py
```

Composed as is, only the SKILL.md text reaches the prompt; the files beside it
are reported as not loaded (`E_SEMANTIC_168`). Declared `on_demand`
(`skill ComplexSkill from "complex-skill" on_demand`), the skill lists those
files and the model loads one at a time with `load_skill_file`
([On-demand skills](../reference/LANGUAGE.md#on-demand-skills)). PCL runs
none of them, `scripts/helper.py` included.

### Forked Context (Sub-Agents)

PCL has no forked context. A `context: fork` line in a SKILL.md
frontmatter is **carried**: `pcl skills` reads it, shows it, and writes it
back when the skill is exported — and nothing in PCL applies it. There is no
`fork(…)` workflow step either: a step names a persona, a team, a router
(`route(R)`) or a gate, and a call written as a step is refused at compile
time (E_SEMANTIC_063).

The closest PCL construct is a workflow step that runs a persona on the
step's input alone:

```pcl
persona CODE_ANALYST {
  intent: "Analyze code quality"
}

persona REPORT_WRITER {
  intent: "Write the quality report"
}

workflow CodeAnalysisFlow {
  steps: CODE_ANALYST -> REPORT_WRITER
}
```

**Claude Code:**

```markdown
---
name: code-analysis
description: Analyze code quality and generate reports
context: fork
agent: Explore
---
```

---

## Compatibility Matrix

| Feature                                  | PCL           | Claude Code | Interop                                    |
| ---------------------------------------- | ------------- | ----------- | ------------------------------------------ |
| Name/Description                         | ✅            | ✅          | ✅ 100%                                    |
| Instructions (Markdown)                  | ✅            | ✅          | ✅ 100%                                    |
| Examples                                 | ✅ Structured | ✅ Freeform | ✅ Convertible                             |
| Tool Restrictions                        | ✅            | ✅          | ✅ 100%                                    |
| Model Selection                          | ❌            | ✅ Native   | ⚠️ Carried, not applied                    |
| Dependencies                             | ⚠️ Carried    | ⚠️ Comments | ✅ Lossless (PCL comment) — never resolved |
| Versioning                               | ⚠️ Carried    | ⚠️ Comments | ✅ Lossless (PCL comment)                  |
| Checks (`constraints { }`, `verify { }`) | ✅            | ❌          | ⚠️ PCL-only                                |
| Programmatic Composition                 | ✅            | ❌          | ⚠️ PCL-only                                |
| Forked Context                           | ❌            | ✅ Native   | ⚠️ Carried, not applied                    |
| User Invocable                           | ❌            | ✅ Native   | ⚠️ Carried, not applied                    |
| Hooks                                    | ❌            | ✅ Native   | ⚠️ Carried, never run                      |

**Legend:**

- ✅ Full support
- ⚠️ Partial support: carried without loss, not applied, or PCL-only
- ❌ Not supported

`model`, `context`, `agent`, `hooks` and `user-invocable` round-trip through `pcl
skill import`/`export`/`convert` without loss — the same values come back
from every format, a `.pcl` skill's `frontmatter: { … }` and an Agent Skills
`metadata` map included — but
nothing in PCL reads them to change behavior — composing a skill onto a
persona never changes that persona's model, and `user-invocable` has no
effect on whether `pcl skill info`/`list` shows or hides it. They are
reported as not applied ([E_SEMANTIC_168](../reference/ERROR-CODES.md#e_semantic_168-skill-source-not-applied)),
verified 2026-12-18. "Tool Restrictions" is different: `allowed-tools` maps
to the fragment's `tools` field, which composition actually binds to the
persona's tool policy (see [Format Mapping](#format-mapping) above).

---

## Best Practices

### 1. Start with PCL for Complex Skills

Use PCL when you need:

- Checks beside the instructions (`constraints { }`, `verify { }`)
- Composition held to a persona's tool policy, with attribution
- Pinned text: an install pin, `pcl-lock.json`, a persona signature
- Validation and linting in CI (`pcl skill validate`, `lint`, `test`)

### 2. Export to Claude Code for Distribution

Export to SKILL.md when:

- Sharing with Claude Code users
- Publishing to skill marketplace
- Maximum compatibility needed

### 3. Keep Core Skills Compatible

For maximum portability:

- Use only fields supported by both formats
- Keep instructions under 500 lines
- Use standard markdown formatting
- Avoid PCL-specific features in core skills

### 4. Use PCL Extensions for Power Features

Leverage what only PCL does:

- Composition into a persona under its tool policy (`requires(...)`, `skills: [ … ]`)
- Preconditions on the composing persona (a comparison in a skill's `constraints { }`)
- Contracts the composing persona gains (`verify { }`)

A skill does not inherit from another skill, and `dependencies` compose
nothing: they are carried for other tools.

---

## Migration Path

### Phase 1: Import Existing Claude Code Skills

```bash
# Import all your Claude Code skills
pcl skill import ~/.claude/skills/ -o ./pcl-skills/

# Review and test
pcl skill validate ./pcl-skills/
```

### Phase 2: Compose an installed skill, with checks PCL adds

A skill does not extend another skill, and there is no `config: { }` in a
skill. What PCL adds sits beside the SKILL.md, in a skill of its own:

```pcl
// `pcl skill install python-expert` wrote .claude/skills/python-expert/SKILL.md
skill PythonExpert from "python-expert"

// The checks live in a PCL skill of their own: a skill read from a SKILL.md
// has no body in the file.
skill PythonChecks {
  constraints { "Never print a credential" -> secrets }
  verify { secrets: "output.no-secrets" }
}

persona PythonDev requires(PythonExpert, PythonChecks) {
  intent: "Write and review Python services"
}
```

### Phase 3: Export Back to Claude Code

```bash
# Export enhanced skill (compatible subset)
pcl skill export enhanced-python.skill.pcl --format claude-code
```

---

## Skill Registry Today

`pcl skill publish <file> --package @org/package [--backend <name>]` (the
skill is stored as `@org/package/<name>`, and only members of `@org` publish
under it — ADR-079) and `pcl skill search [query]
[--backend <name>]` work against a registry backend you configure
yourself — `pcl registry init` with a `json-file`, `sqlite`, `postgres` or
`mongodb` backend (see [Registry usage](../guides/REGISTRY-USAGE.md)).
There is no hosted PCL registry: `registry.pcl.dev` does not exist — it is a
placeholder hostname the codebase itself flags as one no client here
contacts (`src/build/dependency-resolver.ts`). `pcl skill install <ref>`
resolves a bare name against the standard library, a path against the
filesystem, or `@org/package/skill[@version]` against _your configured_
backend — never against a public namespace PCL does not run.

---

## Summary

- **Core fields round-trip and are applied on both sides**: name,
  description, instructions/Markdown body, examples, tool restrictions.
- **Some SKILL.md fields are carried, not applied**: `context: fork`,
  `model`, `agent`, `hooks` (never run: PCL runs nothing a skill document
  carries), `user-invocable` — see the
  [Compatibility Matrix](#compatibility-matrix).
- **PCL-only features** — `constraints { }`, `verify { }`, preconditions —
  have no SKILL.md equivalent and are lost on export to that format;
  `category`, `dependencies`, `version` and `license` survive in the
  trailing PCL comment.

**Recommendation**: develop in PCL for the features above that only PCL
has, export to SKILL.md when a skill needs to run unmodified in Claude
Code.
