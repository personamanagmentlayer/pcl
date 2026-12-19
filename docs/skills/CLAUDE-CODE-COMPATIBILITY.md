# Claude Code Skill Compatibility

PCL Skills interoperate with Claude Code's SKILL.md format: `name`, `description`, `instructions`/the Markdown body, `examples` and `allowed-tools`/`tools` round-trip and are applied on both sides. Several SKILL.md fields — `context: fork`, `model`, `agent`, `user-invocable` — have no PCL equivalent: PCL carries them through import/export without loss, but does not act on them (see the [Compatibility Matrix](#compatibility-matrix)).

---

## Overview

- **PCL Format**: `.skill.pcl` files for programmatic skill definitions
- **Claude Code Format**: `SKILL.md` files for markdown-based skills
- **Interoperability**: PCL can import/export Claude Code skills, and vice versa

---

## Format Mapping

A `.pcl` skill declares its identifier, `description`, `instructions`,
`items`, `category`, `tools`, `dependencies`, `examples`, `constraints { }`
and `verify { }` — and nothing else: any other property is refused
([E_SEMANTIC_140](../reference/ERROR-CODES.md#e_semantic_140-unknown-skill-property)).
`version`, `author`, `license`, `compatibility`, `model`, `context`, `agent`
and `user-invocable` are SKILL.md frontmatter with no `.pcl` spelling: they
live in the SKILL.md, and `pcl skill export --format pcl` names each one it
leaves out rather than dropping it in silence.

### PCL Skill → Claude Code SKILL.md

| PCL member     | Claude Code Field | Mapping                                    |
| -------------- | ----------------- | ------------------------------------------ |
| identifier     | `name`            | `python_expert` is written `python-expert` |
| `description`  | `description`     | Direct 1:1                                 |
| `instructions` | Markdown body     | Converted to markdown                      |
| `examples`     | Markdown examples | Formatted as code blocks                   |
| `tools`        | `allowed-tools`   | Direct array mapping                       |
| `category`     | PCL comment       | Kept in the trailing PCL comment           |
| `dependencies` | PCL comment       | Kept in the trailing PCL comment           |

### Claude Code SKILL.md → PCL Skill

| Claude Code Field                                                   | PCL member     | Mapping                                     |
| ------------------------------------------------------------------- | -------------- | ------------------------------------------- |
| `name`                                                              | identifier     | `python-expert` is declared `python_expert` |
| `description`                                                       | `description`  | Direct 1:1                                  |
| `allowed-tools`                                                     | `tools`        | Direct array mapping                        |
| Markdown body                                                       | `instructions` | Triple-quoted string                        |
| Code examples                                                       | `examples`     | Extracted and structured                    |
| `model`, `context`, `agent`, `user-invocable`, `version`, `license` | —              | No `.pcl` spelling: kept in the SKILL.md    |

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
````

### Import SKILL.md files

`pcl skill import` copies SKILL.md files under an output directory
(`<output>/<name>/SKILL.md`); a directory is searched at every depth. It
writes nothing else, and there is no dry run.

```bash
# Import one skill
pcl skill import ~/.claude/skills/python-expert/SKILL.md -o skills/

# Import every Claude Code skill
pcl skill import ~/.claude/skills/ -o skills/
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
4. Benefit from PCL's type system and compiler

### Use Case 3: Hybrid Approach

1. Maintain skills in both formats
2. Use PCL for programmatic composition
3. Use SKILL.md for Claude Code integration
4. Re-export after a PCL-side change with `pcl skill export` (there is no
   `pcl skill sync` — the two files do not watch each other)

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

For detailed API reference, see reference.md _(not written)_.
For more examples, see [examples.md](../providers/examples.md).
```

Both approaches maintain the same directory structure:

```
complex-skill/
├── SKILL.md or complex-skill.skill.pcl
├── reference.md
├── examples.md
└── scripts/helper.py
```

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

| Feature                  | PCL           | Claude Code | Interop                 |
| ------------------------ | ------------- | ----------- | ----------------------- |
| Name/Description         | ✅            | ✅          | ✅ 100%                 |
| Instructions (Markdown)  | ✅            | ✅          | ✅ 100%                 |
| Examples                 | ✅ Structured | ✅ Freeform | ✅ Convertible          |
| Tool Restrictions        | ✅            | ✅          | ✅ 100%                 |
| Model Selection          | ❌            | ✅ Native   | ⚠️ Carried, not applied |
| Dependencies             | ✅            | ⚠️ Comments | ⚠️ Lossy                |
| Type System              | ✅            | ❌          | ⚠️ PCL-only             |
| Versioning               | ✅            | ⚠️ Comments | ⚠️ Lossy                |
| Programmatic Composition | ✅            | ❌          | ⚠️ PCL-only             |
| Forked Context           | ❌            | ✅ Native   | ⚠️ Carried, not applied |
| User Invocable           | ❌            | ✅ Native   | ⚠️ Carried, not applied |

**Legend:**

- ✅ Full support
- ⚠️ Partial support / Lossy conversion
- ❌ Not supported

`model`, `context`, `agent` and `user-invocable` round-trip through `pcl
skill import`/`export` without loss (same bytes in, same bytes out), but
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

- Type safety and validation
- Skill composition and dependencies
- Programmatic generation
- Version management
- Testing and CI/CD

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

Leverage PCL's unique features:

- Skill dependencies and composition
- Type-checked configurations
- Automated testing
- Skill inheritance and mixins

---

## Migration Path

### Phase 1: Import Existing Claude Code Skills

```bash
# Import all your Claude Code skills
pcl skill import ~/.claude/skills/ -o ./pcl-skills/

# Review and test
pcl skill validate ./pcl-skills/
```

### Phase 2: Enhance with PCL Features

```pcl
// ⛔ Illustrative. `extends:` on a skill, an `@scope/name` reference and a
// `config: { }` block are not in the grammar — a skill reads `category`,
// `instructions`, `items`, `examples`, `tools`, `dependencies`, plus
// `constraints { }` and `verify { }`. A SKILL.md is named with
// `skill PythonExpert from "python-expert"` once installed in the project,
// and composed with `requires(PythonExpert)` (ADR-053) — see Phase 2b.
skill EnhancedPython {
  extends: @claude-code/python-expert

  dependencies: [
    "@pcl/skills/code-review",
    "@pcl/skills/testing"
  ]

  // Additional PCL-specific config
  config: {
    strict_mode: true
    auto_format: true
  }
}
```

### Phase 2b: Compose an installed skill, with checks PCL adds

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

`pcl skill publish <file> [--backend <name>]` and `pcl skill search [query]
[--backend <name>]` work against a registry backend you configure
yourself — `pcl registry init` with a `json-file`, `sqlite`, `postgres` or
`mongodb` backend (see [Registry usage](../guides/REGISTRY-USAGE.md)).
There is no hosted PCL registry: `registry.pcl.dev` does not exist — it is a
placeholder hostname the codebase itself flags as one no client here
contacts (`src/build/dependency-resolver.ts`). `pcl skill install <ref>`
resolves a bare name against the standard library, a path against the
filesystem, or `@org/package/skill[@version]` against *your configured*
backend — never against a public namespace PCL does not run.

---

## Summary

- **Core fields round-trip and are applied on both sides**: name,
  description, instructions/Markdown body, examples, tool restrictions.
- **Some SKILL.md fields are carried, not applied**: `context: fork`,
  `model`, `agent`, `user-invocable` — see the
  [Compatibility Matrix](#compatibility-matrix).
- **PCL-only features** (type system, programmatic composition, skill
  dependencies, versioning) have no SKILL.md equivalent and are lost on
  export to that format.

**Recommendation**: develop in PCL for the features above that only PCL
has, export to SKILL.md when a skill needs to run unmodified in Claude
Code.
