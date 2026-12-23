# Agent Skills Specification Compatibility

PCL reads and writes every field the [Agent Skills specification](https://agentskills.io) defines, without loss, enabling PCL personas to use skills from the broader AI agent ecosystem. "Compatible" here means the file format round-trips: `name`, `description`, `allowed-tools` and the Markdown body are applied by PCL's own skill composition; `license`, `compatibility` and arbitrary `metadata` are carried through import/export unchanged but not acted on; a tool pattern such as `Bash(git:*)` is preserved as a literal string (one capability id), never interpreted as a shell-command matcher — PCL runs nothing a skill document carries.

See CLAUDE-CODE-COMPATIBILITY.md's Compatibility Matrix for the applied-vs-carried distinction in full: [./CLAUDE-CODE-COMPATIBILITY.md](./CLAUDE-CODE-COMPATIBILITY.md#compatibility-matrix).

---

## Overview

**Agent Skills** is an open specification for portable, reusable AI agent capabilities. PCL supports:

- ✅ Agent Skills SKILL.md format (YAML + Markdown)
- ✅ Directory structure (`skill-name/SKILL.md`)
- ✅ All required and optional metadata fields
- ✅ Progressive disclosure pattern
- ✅ Multi-file skills with references and scripts

---

## Specification Comparison

### PCL vs Agent Skills vs Claude Code

| Feature              | PCL                                          | Agent Skills                | Claude Code       |
| -------------------- | -------------------------------------------- | --------------------------- | ----------------- |
| **Format**           | SKILL.md or .skill.pcl                       | SKILL.md (spec)             | SKILL.md          |
| **Frontmatter**      | YAML                                         | YAML                        | YAML              |
| **Name constraints** | Strict (validate, export, `skills: [ … ]`)   | Strict (lowercase, hyphens) | Strict            |
| **Description**      | 1-1024 chars                                 | 1-1024 chars                | 1-1024 chars      |
| **Metadata**         | Arbitrary                                    | Arbitrary `metadata:` field | Limited fields    |
| **Allowed tools**    | Array                                        | Space-delimited             | Array             |
| **License**          | `frontmatter: { license }` in a `.pcl` skill | Top-level field             | In metadata       |
| **Compatibility**    | `compatibility` field                        | Top-level field (1-500)     | N/A               |
| **Versioning**       | `frontmatter: { version }` in a `.pcl` skill | In `metadata`               | In metadata       |
| **Scripts**          | ✅ `scripts/` dir                            | ✅ `scripts/` dir           | ✅ Supported      |
| **References**       | ✅ Relative links                            | ✅ `references/` dir        | ✅ Relative links |
| **Assets**           | ✅ Any files                                 | ✅ `assets/` dir            | ✅ Any files      |

### Conformance checklist

What `pcl skill validate --spec agentskills` and `pcl skill export --format
agentskills` hold a skill to, rule by rule of the specification, each with the
test that proves it (`tests/skills/agentskills-conformance.test.ts`):

| Specification rule                                                                                      | PCL                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Top-level keys are `name`, `description`, `license`, `compatibility`, `metadata`, `allowed-tools`       | the export writes no other; PCL's fields and Claude Code's `model`, `context`, `agent`, `hooks`, `user-invocable` go in `metadata`                                          |
| `name`: 1-64 characters, lowercase letters, digits, hyphens; no leading, trailing or consecutive hyphen | refused otherwise (validate and export)                                                                                                                                     |
| `name` equals the directory holding the `SKILL.md`                                                      | `validate` and `export --validate`/`convert` refuse a file not named `SKILL.md` or in a directory named otherwise; a plain `export -o <dir>` writes `<dir>/<name>/SKILL.md` |
| `description`: 1-1024 characters                                                                        | refused otherwise                                                                                                                                                           |
| `compatibility`: 1-500 characters when present                                                          | refused otherwise (an empty one too)                                                                                                                                        |
| `metadata`: string keys to string values                                                                | every value written is a string (`hooks` as JSON text)                                                                                                                      |
| `allowed-tools`: one space-separated string (experimental in the specification)                         | written as one string; a tool holding a bare space or comma outside parentheses is refused                                                                                  |

Two limits, said plainly. The name rule is checked over ASCII letters and
digits: a name a validator reading "lowercase alphanumeric" as Unicode would
accept (`café`) is refused here. And the specification's example skill used
by the tests is written from the published specification, not fetched by the
test, so it is not proven byte-identical to the page. A plain `export` without
`--validate` still writes to the path `-o` names, even one Agent Skills
would not read; `--validate` refuses it.

---

## Agent Skills Specification

### Required Fields

```yaml
---
name: skill-name # REQUIRED: 1-64 chars, lowercase, hyphens
description: What this does # REQUIRED: 1-1024 chars
---
```

### Optional Fields

```yaml
---
name: pdf-processing
description: Extract text from PDFs, fill forms, merge documents.
license: Apache-2.0
compatibility: Requires git, docker, jq, and internet access
metadata:
  author: pcl-org
  version: '1.0.0'
  category: document-processing
allowed-tools: Bash(git:*) Bash(jq:*) Read Write
---
```

### Field Constraints

| Field           | PCL Support | Notes                            |
| --------------- | ----------- | -------------------------------- |
| `name`          | ✅ Full     | Validates lowercase + hyphens    |
| `description`   | ✅ Full     | 1-1024 char limit enforced       |
| `license`       | ✅ Full     | Maps to `metadata.license`       |
| `compatibility` | ✅ Full     | Maps to `metadata.compatibility` |
| `metadata`      | ✅ Full     | Arbitrary key-value pairs        |
| `allowed-tools` | ✅ Full     | Converts space-delimited ↔ array |

---

## Directory Structure

### Agent Skills Standard

```
my-skill/
├── SKILL.md              # Required: frontmatter + instructions
├── scripts/              # Optional: executable code
│   ├── process.py
│   └── helper.sh
├── references/           # Optional: documentation
│   ├── REFERENCE.md
│   └── API.md
└── assets/               # Optional: static resources
    ├── template.json
    └── diagram.png
```

### PCL Compatible Structure

```
my-skill/
├── SKILL.md              # Agent Skills format
├── skill.pcl             # Optional: PCL native format
├── scripts/
├── references/
└── assets/
```

**PCL can load from either format:**

- `SKILL.md` → Parsed as Agent Skills format
- `skill.pcl` → Parsed as PCL native format (richer features)

---

## Format Mapping

### Agent Skills → PCL

```typescript
// Agent Skills SKILL.md
---
name: data-analysis
description: Analyze datasets with pandas, matplotlib, seaborn
license: MIT
compatibility: Requires Python 3.8+, pandas, matplotlib
metadata:
  author: data-team
  version: "2.1.0"
  category: analytics
allowed-tools: Read Write Bash(python:*)
---

# Data Analysis

Instructions here...

// PCL Internal Format
{
  name: "data-analysis",
  description: "Analyze datasets with pandas, matplotlib, seaborn",
  instructions: "# Data Analysis\n\nInstructions here...",
  tools: ["Read", "Write", "Bash(python:*)"],
  metadata: {
    license: "MIT",
    compatibility: "Requires Python 3.8+, pandas, matplotlib",
    author: "data-team",
    version: "2.1.0",
    category: "analytics"
  }
}
```

### PCL → Agent Skills

```pcl
// PCL Skill — the identifier is the name, `data_analysis` for "data-analysis"
skill data_analysis {
  description: "Analyze datasets with pandas, matplotlib, seaborn"
  category: "analytics"

  tools: ["Read", "Write", "Bash(python:*)"]

  instructions: """
  # Data Analysis

  Instructions here...
  """
}
```

A `.pcl` skill declares `description`, `instructions`, `items`, `category`,
`tools`, `dependencies`, `examples`, `constraints { }` and `verify { }`,
and carries every other SKILL.md field — `license`, `compatibility`, an
author, a version, `metadata` — in
[`frontmatter: { … }`](../reference/LANGUAGE.md#skill-frontmatter), which
`pcl skill export` writes into the SKILL.md and PCL never applies. Any other
property is refused
([E_SEMANTIC_140](../reference/ERROR-CODES.md#e_semantic_140-unknown-skill-property)).

**Exported SKILL.md (Agent Skills format):**

```markdown
---
name: data-analysis
description: Analyze datasets with pandas, matplotlib, seaborn
metadata:
  category: analytics
allowed-tools: Read Write Bash(python:*)
---

# Data Analysis

Instructions here...
```

---

## Progressive Disclosure

Agent Skills uses a **three-tier loading strategy**. PCL applies it to a
skill declared `on_demand` ([LANGUAGE.md, On-demand skills](../reference/LANGUAGE.md#on-demand-skills)):
`skill Pdf from "pdf-processing" on_demand`. Tier 1 is in the system prompt;
tier 2 is served when the model calls `load_skill`, tier 3 when it calls
`load_skill_file` with a listed path — both read and confined when the
program loads, bounded at compile time, audited when served. A skill declared
without `on_demand` is composed whole, as before. The three tiers:

### Tier 1: Metadata (~50-100 tokens)

```typescript
// Loaded at startup for all skills
{
  name: "pdf-processing",
  description: "Extract text from PDFs...",
  location: "/skills/pdf-processing"
}
```

### Tier 2: Instructions (<5000 tokens)

```markdown
# Full SKILL.md body loaded when skill is activated
```

### Tier 3: Resources (on-demand)

```markdown
See API Reference _(not written)_ for details.
Run: scripts/extract.py input.pdf
```

**PCL implementation** (no loader class to call: the tiers are a property
of the skill declaration):

| Tier | Where                                                                                                                                            |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | the one system-prompt builder (`src/runtime/system-prompt.ts`, `src/runtime/skill-loading.ts`), the same for `pcl gen --target prompt` and a run |
| 2    | the governed tool `load_skill` (`src/runtime/skill-loading.ts`), a capability like any other: tool policy, rounds, approvals, audit              |
| 3    | read and confined at load (`src/loader/skill-bundle.ts`), served by `load_skill_file` from memory                                                |

---

## Integration Patterns

An Agent Skills skill is composed into a persona in one of two ways. Both read
the SKILL.md from inside the project — `pcl skill install pdf-processing`
writes `.claude/skills/pdf-processing/SKILL.md`; a SKILL.md outside the
project, `~/.agentskills/…`, is refused (E_SEMANTIC_166): a file never reads
the machine around it. Nothing is executed: there is no shell step to write
into the prompt.

### Pattern 1: whole, in the system prompt

```pcl
persona Developer {
  intent: "Process documents and analyse the data they hold"
  skills: [pdf-processing, data-analysis]
}
```

Each skill's body is in the prompt on every request, attributed.

### Pattern 2: progressive disclosure, through governed tools

```pcl
skill PdfProcessing from "pdf-processing" on_demand

persona ApiAgent requires(PdfProcessing) {
  intent: "Process documents on request"
  max_capability_rounds: 4
}
```

Tier 1 is in the prompt; the model loads the instructions with `load_skill`
and a listed file with `load_skill_file` — capabilities PCL itself serves, held
to the persona's tool policy and bounded by its capability rounds. See
[Progressive Disclosure](#progressive-disclosure) above and the
[Skills Integration Guide](SKILLS_INTEGRATION_GUIDE.md) for the lookup order
and the pins.

---

## Name Validation

Agent Skills has **strict name requirements**, and PCL applies them as written:
1 to 64 characters, lowercase ASCII letters and digits joined by single hyphens
(`^[a-z0-9]+(-[a-z0-9]+)*$`). `pcl skill validate --spec agentskills` and
`pcl skill export --format agentskills` refuse any other name
(`agentSkillsProblems`, `src/skills/skill-loader.ts`), and a persona's
`skills: [ … ]` reads a bare name by the same rule — so a valid Agent Skills
name is one a persona can reference.

**Examples:**

✅ Valid:

- `pdf-processing`
- `data-analysis`
- `code-review`
- `git-workflow`

❌ Invalid:

- `PDF-Processing` (uppercase)
- `-pdf` (starts with hyphen)
- `pdf--processing` (consecutive hyphens)
- `pdf_processing` (underscores not allowed)

---

## Allowed Tools Format

Agent Skills uses **space-delimited** format. PCL supports both:

### Agent Skills Format

```yaml
allowed-tools: Read Write Bash(python:*) Bash(git:*)
```

### PCL Native Format

```yaml
allowed-tools:
  - Read
  - Write
  - Bash(python:*)
  - Bash(git:*)
```

**How PCL reads and writes it:** a string is split on spaces and commas outside
parentheses (`splitAllowedTools`, `src/skills/skill-loader.ts`), so
`Bash(git add:*)` stays one tool; a list is read as is. The Agent Skills
export writes one space-separated string, and refuses a tool holding a bare
space or comma outside parentheses, which that string cannot carry.

---

## CLI Integration

### Import Agent Skills

```bash
# Import from agentskills.io
pcl skill import ~/.agentskills/ -o ./skills/

# Import single skill
pcl skill import ~/.agentskills/pdf-processing/ -o ./skills/pdf-processing/

# Validate Agent Skills compliance
pcl skill validate ./skills/pdf-processing/ --spec agentskills

```

### Export to Agent Skills

```bash
# Export a skill in the Agent Skills format
pcl skill export ./skills/my-skill/SKILL.md --format agentskills -o ~/.agentskills/

# Validate exported skill
pcl skill validate ~/.agentskills/my-skill/ --spec agentskills

# Publish to the registry: one artifact, @acme/tools/my-skill
pcl skill publish ./skills/my-skill/SKILL.md --package @acme/tools
```

---

## Example: Complete Agent Skills Skill

````markdown
---
name: git-workflow
description: Manage git repositories with best practices for commits, branches, PRs. Use when working with version control, creating commits, or managing branches.
license: MIT
compatibility: Requires git CLI
metadata:
  author: pcl-org
  version: '1.2.0'
  category: development
  keywords: git,version-control,commits,branches
allowed-tools: Bash(git:*) Read Write
---

# Git Workflow

## Commit Best Practices

When creating commits:

1. **Write descriptive messages**
   - First line: imperative mood, <50 chars
   - Body: explain why, not what
   - Reference issues: `Fixes #123`

2. **Atomic commits**
   - One logical change per commit
   - All tests passing
   - Builds successfully

3. **Sign commits**
   ```bash
   git commit -S -m "feat: add user authentication"
   ```

## Branch Strategy

Follow Git Flow:

- `main` - production-ready code
- `develop` - integration branch
- `feature/*` - new features
- `hotfix/*` - urgent fixes
- `release/*` - release preparation

## Examples

### Create Feature Branch

```bash
git checkout develop
git pull origin develop
git checkout -b feature/user-auth
```

### Clean Commit

```bash
git add src/auth/
git commit -m "feat(auth): implement JWT authentication

- Add JWT token generation
- Implement token validation middleware
- Add refresh token rotation

Fixes #42"
```

## Scripts

Run the commit template installer:

```bash
bash scripts/install-commit-template.sh
```

## References

- `references/git-flow.md`
- `references/commit-messages.md`
- `references/branch-naming.md`

---

<!-- PCL Metadata
pcl_version: 1.0.0
tested_with: git 2.40+
-->
````

---

## Compatibility Matrix

| Feature                 | PCL                        | Agent Skills       | Claude Code    |
| ----------------------- | -------------------------- | ------------------ | -------------- |
| **Core Spec**           |                            |                    |                |
| YAML frontmatter        | ✅                         | ✅                 | ✅             |
| `name` field            | ✅                         | ✅ Required        | ✅ Required    |
| `description` field     | ✅                         | ✅ Required        | ✅ Required    |
| Markdown body           | ✅                         | ✅                 | ✅             |
| **Metadata**            |                            |                    |                |
| `license` field         | ✅                         | ✅ Top-level       | ⚠️ In metadata |
| `compatibility` field   | ✅                         | ✅ Top-level       | ❌             |
| Arbitrary `metadata`    | ✅                         | ✅                 | ⚠️ Limited     |
| **Tools**               |                            |                    |                |
| `allowed-tools`         | ✅ Array                   | ✅ Space-delimited | ✅ Array       |
| Tool patterns           | ⚠️ Carried as a literal id | ✅ `Bash(cmd:*)`   | ✅             |
| **Structure**           |                            |                    |                |
| `scripts/` directory    | ✅                         | ✅                 | ✅             |
| `references/` directory | ✅                         | ✅                 | ⚠️ Any files   |
| `assets/` directory     | ✅                         | ✅                 | ⚠️ Any files   |
| **Validation**          |                            |                    |                |
| Name constraints        | ✅                         | ✅ Strict          | ✅ Strict      |
| Progressive disclosure  | ✅                         | ✅                 | ✅             |

**Format compatibility: every field above round-trips through `pcl skill
import`/`export`/`convert` without loss** — written in any of the three
formats and read back, a skill is the skill it was
(`tests/skills/skill-formats.test.ts`, over a fixture holding every field and
over every SKILL.md of `stdlib/`). Claude Code's `model`, `context`,
`agent`, `hooks` and `user-invocable`, which the Agent Skills specification
has no top-level key for, travel in its extension point, the `metadata` map,
as `claude-code.*` keys. This is file-format fidelity, not runtime
behavior: a tool pattern like `Bash(git:*)` is carried as a literal
capability id (PCL never parses or matches a shell command string — see
[Tool Permission Model](../GOVERNANCE_MODEL.md#tool-permission-model)), and
PCL executes nothing from `scripts/`.

---

## Benefits of Agent Skills Support

### 1. **Ecosystem Access**

- Use skills from agentskills.io
- Share skills across AI products
- Community-contributed skills

### 2. **Standardization**

- Open specification
- Cross-platform portability
- Vendor-neutral

### 3. **Validation**

- Spec-compliant validation
- `skills-ref` CLI integration
- Automated testing

### 4. **Security**

- Explicit compatibility declarations (carried, not enforced — see the note above)
- Tool allowlisting (`allowed-tools`/`tools` is applied to the persona's tool policy)

PCL does not execute a skill's `scripts/` directory at all, sandboxed or
otherwise — `pcl skill test` inspects a skill's examples and dependencies
without running them, and nothing in `src/skills/` invokes a script. A
script in that directory is a file the capability implementation you wire
up may choose to read or run; PCL itself runs nothing a skill document
carries.

---

## Migration Guide

### From Agent Skills to PCL

**Step 1:** Import skills

```bash
pcl skill import ~/.agentskills/ -o ./skills/
```

**Step 2:** Use in personas

```pcl
// After `pcl skill install pdf-processing` and `pcl skill install data-analysis`
persona MyPersona {
  intent: "Process documents and analyse the data they hold"
  skills: [pdf-processing, data-analysis]
}
```

PCL loads a SKILL.md as it is: its text is composed into the prompt, its
`allowed-tools` held to the persona's tool policy (ADR-053, ADR-081). A
relative path — `skills: ["./skills/pdf-processing/SKILL.md"]` — is composed
the same way; a reference the loader cannot read is an error
(E_SEMANTIC_165). `"@agentskills/…"` is not a public namespace PCL resolves:
an `"@org/…"` reference names a registry you configure, under `pcl.json`
`skillSources` (see the
[Skills Integration Guide](SKILLS_INTEGRATION_GUIDE.md#skills-from-a-registry)).
To keep the skill as a PCL declaration instead:

```bash
pcl skill convert ./skills/pdf-processing/SKILL.md -o ./skills/pdf-processing/skill.pcl
```

The version, the license and the `metadata` map go in the skill's
`frontmatter: { … }`; `convert` reads the written file back and fails if
anything changed.

### From PCL to Agent Skills

**Step 1:** Validate, then export

```bash
pcl skill validate ./skills/my-skill/SKILL.md --spec agentskills --strict
pcl skill export ./my-skill.pcl --format agentskills -o ~/.agentskills/my-skill/ --validate
```

**Step 2:** Verify with skills-ref

```bash
skills-ref validate ~/.agentskills/my-skill/
```

**Step 3:** Share or publish

```bash
# Publish to registry, under an organisation you own
pcl skill publish ./skills/my-skill/SKILL.md --package @acme/tools
```

---

## Resources

### Specifications

- [Agent Skills Specification](https://agentskills.io/specification)
- [Claude Code Skills](https://code.claude.com/docs/en/skills)
- [Skills Integration Guide](./SKILLS_INTEGRATION_GUIDE.md) - composing a skill into a persona
- [Claude Code compatibility](./CLAUDE-CODE-COMPATIBILITY.md)

### Tools

- [skills-ref](https://github.com/agentskills/agentskills) - Reference implementation
- PCL CLI - `pcl skill` commands
- Agent Skills Registry - [agentskills.io](https://agentskills.io)

### Examples

- [python-expert](../examples/skills/python-expert/SKILL.md) and its `.pcl` form, [python-expert.skill.pcl](../examples/skills/python-expert.skill.pcl) - PCL example
- [Agent Skills Registry](https://agentskills.io/home) - Community skills

---

## Summary

✅ **Every Agent Skills field round-trips through PCL without loss**

- All required and optional fields read, stored and written back unchanged
- Name validation enforced (`pcl skill validate --spec agentskills`)
- Multi-file skills (`scripts/`, `references/`, `assets/`) preserved as directories — PCL does not execute `scripts/`
- Bidirectional conversion without loss (`pcl skill import`/`export`/`convert`), and two files of one skill kept in step (`pcl skill sync`)
- `allowed-tools`/`tools` is applied to the persona's tool policy; `license`, `compatibility` and `metadata` are carried, not acted on

**What PCL adds around an Agent Skills skill** (none of it changes the file):

- its `allowed-tools` checked against the composing persona's tool policy
- attribution of its text in the prompt, and a SHA-256 for each composed file in `/persona explain`
- pinning: an install pin checked at every load, and `pcl-lock.json` for a registry skill
- a persona signature (`pcl sign`) that covers the composed text
- checks a `.pcl` skill can add beside it: `constraints { }` and `verify { }`

`dependencies` are carried and reported, not resolved: composing a skill does
not compose what it depends on.

**Recommendation:** Use Agent Skills SKILL.md format for maximum portability, with optional PCL enhancements when needed.
