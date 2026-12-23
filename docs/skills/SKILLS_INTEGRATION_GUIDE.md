# Skills Integration Guide

**Last verified against the compiler:** 2026-12-20

How a persona gets a skill: where the skill comes from, how it is named, what
PCL does with its text, and what it refuses. This is the one narrative page on
skills; the other skills pages are references for one task each (see
[The skills pages](#the-skills-pages)). Every `pcl` block on this page compiles.

## Table of Contents

1. [What a skill is in PCL](#what-a-skill-is-in-pcl)
2. [Quick Start](#quick-start)
3. [Naming a skill: three spellings](#naming-a-skill-three-spellings)
4. [Where a name is looked up](#where-a-name-is-looked-up)
5. [Skills from a registry](#skills-from-a-registry)
6. [Composition Patterns](#composition-patterns)
7. [On-demand skills](#on-demand-skills)
8. [Risk and Governance](#risk-and-governance)
9. [Tool Permissions](#tool-permissions)
10. [Prompt Size](#prompt-size)
11. [Troubleshooting](#troubleshooting)
12. [The skills pages](#the-skills-pages)

## What a skill is in PCL

A skill is text a persona is given to read, plus the tools that text expects.
PCL knows two sources of it:

- **a `SKILL.md`** — the Claude Code / Agent Skills format: a YAML frontmatter
  (`name`, `description`, `allowed-tools`, …) and a Markdown body. The standard
  library ships **203** of them in 15 categories (counted under `stdlib/`,
  2026-12-20), and `pcl skill install` puts more in your project;
- **a `skill` declaration** in a `.pcl` file — a contract fragment with
  `instructions`, `constraints { }` and `verify { }`, so what a skill shares
  can be checked and not only described
  ([Skill Declaration](../reference/LANGUAGE.md#skill-declaration)).

Whatever the source, composition does the same thing: the skill's text goes
into the persona's system prompt, attributed (`From the … skill: …`), and the
skill's tools are held to the persona's tool policy — never added to it. From a
SKILL.md, nothing else is applied: `model`, `context`, `agent`,
`dependencies`, `conflicts` and the files beside it (`references/`,
`LICENSE.txt`) are reported as not applied
([E_SEMANTIC_168](../reference/ERROR-CODES.md#e_semantic_168-skill-source-not-applied),
a warning), and a SKILL.md declaring `hooks` is refused
([E_SEMANTIC_167](../reference/ERROR-CODES.md#e_semantic_167-skill-source-invalid)):
PCL never runs anything a skill carries.

### Skill Categories

```text
ai/            7    data/       17    domains/      58    professional/  5    security/   17
api/           5    design/      7    frameworks/   18    qa/            7    tools/      12
cloud/         4    devops/     16    languages/    23    scientific/    3    workflows/   4
```

Each lives at `stdlib/<category>/<name>/SKILL.md`, and every name is unique
across categories, so a persona names it without the category.

## Quick Start

### 1. Find the skills

```bash
ls stdlib/languages/
ls stdlib/frameworks/

# The catalog: one entry per skill, with its name, path, tags and allowed-tools
jq '.skills[] | {name, path}' stdlib/catalog/skill-index.json
```

### 2. Write a persona that composes three of them

`my-first-developer.pcl`, inside a project (a folder with a `pcl.json`):

```pcl
persona MyFirstDeveloper {
  intent: "Build Django REST services on PostgreSQL"
  tone: pragmatic

  skills: [python-expert, django-expert, postgresql-expert]
}
```

### 3. Check it, and read the prompt it compiles to

```bash
pcl check my-first-developer.pcl            # errors stop it; warnings are listed
pcl gen my-first-developer.pcl -t prompt     # the system prompt the runtime sends
pcl repl my-first-developer.pcl              # talk to it, with a provider from the environment
```

The prompt contains each skill's text under `From the
stdlib/languages/python-expert skill: …`. `pcl check` also lists
`E_SEMANTIC_168` warnings for what each SKILL.md carries and PCL does not apply
— extra frontmatter keys, the files beside it — because only the SKILL.md text
and its `allowed-tools` are composed. Every standard library skill raises at
least one; `pcl check --strict` never escalates this particular warning (a
persona composing a skill it does not own cannot act on it), so a project
that only ever triggers it still passes `--strict`. A name nothing resolves
is an error:

```text
error[E_SEMANTIC_165]: No skill "pyhton-expert": searched .claude/skills/pyhton-expert/SKILL.md
  and the standard library; no remote registry is configured in pcl.json
  = help: Install it — pcl skill install pyhton-expert — correct the name, or configure
    a registry in pcl.json (skillSources.registry) to fetch it
```

## Naming a skill: three spellings

The brackets **reference**, the braces **describe**, and a `skill` declaration
**names** (ADR-081). All three compose the same text; they differ in what an
unreadable reference does and in how the skill is attributed.

### `skills: [ … ]` — references, composed or refused

```pcl
persona PythonWebDeveloper {
  intent: "Expert Python web developer"
  skills: [
    // Layer 1: Foundation
    python-expert,
    // Layer 2: a stdlib path, a project file, or a pinned registry skill
    "stdlib/frameworks/fastapi-expert",
  ]
}
```

Every item is a reference, and every one is composed:

| Item                                               | Read from                                                                                     |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `python-expert` (bare) or `"python-expert"`        | a name, looked up in order — see [below](#where-a-name-is-looked-up)                          |
| `"stdlib/<category>/<name>"`                       | that standard library skill                                                                   |
| `"./skills/review/SKILL.md"`, `"../x.md"`          | relative to the `.pcl` file, inside the project                                               |
| `"@org/package/name"`, `"@org/package/name@1.2.0"` | a registry skill, only under `pcl.json` `skillSources` — see [below](#skills-from-a-registry) |

A bare name is lowercase letters and digits joined by single hyphens, at most
64 characters; `PythonExpert` or `python_expert` is refused
([E_SEMANTIC_128](../reference/ERROR-CODES.md#e_semantic_128-skill-reference-refused))
with the correction. A reference that cannot be read is an **error**. A
description does not belong in the brackets: `skills: ["accessibility
reviews"]` is refused
([E_SEMANTIC_222](../reference/ERROR-CODES.md#e_semantic_222-description-in-a-skill-reference-list))
— write it in braces; the editor offers the move as a quick fix.

The reference is attributed to what was read — `stdlib/languages/python-expert`,
`.claude/skills/review/SKILL.md`, `@acme/skills/review@1.2.0` — and
`pcl cmd "/persona explain <Name>" --file <file>` (or `/persona explain <Name>`
in `pcl repl`) prints, per reference, the file it was composed from and its
SHA-256: `python-expert → applied: composed from
stdlib/languages/python-expert/SKILL.md (sha256 …)`. A registry skill is named
by its identity first, its cache file beside it: `review → applied: composed
from @acme/skills/review@1.2.0 (.pcl/skills/<sha256>.md, sha256 …)` — and the
editor's hover on the reference says the same.

### `skills { … }` — descriptions

```pcl
persona Developer {
  intent: "Build React front-ends in TypeScript"

  skills {
    "accessibility reviews"
    "design systems"
  }
}
```

A braces item is a description, written into the prompt as is (`Your expertise
includes: accessibility reviews`). A bare item in braces is never resolved,
even when `.claude/skills/<item>/` exists; when a description is exactly the
name of a skill the project resolves, `pcl check` says so
([E_SEMANTIC_229](../reference/ERROR-CODES.md#e_semantic_229-description-names-an-installed-skill),
a warning).

One exception predates the brackets and is kept so no file changes meaning: an
item **spelled like a path** — `"stdlib/languages/typescript-expert"`,
`"./skills/review/SKILL.md"` — composes the skill it names. A path in braces
that cannot be read does not stop the build: the item stays a label and
`pcl check` reports
[E_SEMANTIC_201](../reference/ERROR-CODES.md#e_semantic_201-skill-path-unresolved)
(a warning). Prefer the brackets for a skill: there, a misspelled path is an
error instead of a silent label.

Both blocks can sit in one persona: describe in braces, reference in brackets.

### `skill X from "…"` — a skill you name

```pcl
skill PythonExpert from "stdlib/languages/python-expert"
skill Pytest from "stdlib/qa/qa-expert"

persona Reviewer requires(PythonExpert, Pytest) {
  intent: "Review Python pull requests and their tests"
}
```

`from` takes exactly the forms of a bracket reference, decided by the same
function, and an unreadable one is an error
([E_SEMANTIC_165](../reference/ERROR-CODES.md#e_semantic_165-skill-source-unresolved)).
The skill is named once, so `requires(PythonExpert)` attributes its text as
`From the PythonExpert skill: …`. Use this form when the skill needs a name —
to be required by several personas, to be made [on demand](#on-demand-skills),
or to be paired with a `skill` of checks (`verify { }`), since a skill read
from a SKILL.md has no body in the file.

A bracket reference is exactly this, written for you: the loader desugars
`skills: [python-expert]` into `skill <provenance> from "python-expert"` plus
`requires(<provenance>)`. Everything `requires` is held to applies — the tool
policy, the prompt bound, inheritance.

### One skill, once per persona

The same skill — the same file and SHA-256 — composed twice into one persona is
refused
([E_SEMANTIC_227](../reference/ERROR-CODES.md#e_semantic_227-skill-composed-twice)):
`requires(A, A)`, a reference and a `requires` of the same SKILL.md, a repeated
reference, a child recomposing what its parent composes.

## Where a name is looked up

A name — bare or quoted in brackets, or in `skill X from "name"` — has one
meaning in a project. The loader looks, in order:

1. **the project**: `<root>/.claude/skills/<name>/SKILL.md` — where
   `pcl skill install` writes. When the install pin `.pcl-install.json` sits
   beside it, the SHA-256 of the text (BOM removed, CRLF turned into LF) must
   equal the pin
   ([E_SEMANTIC_225](../reference/ERROR-CODES.md#e_semantic_225-skill-pin-mismatch)):
   an installed skill edited behind your back is refused. Reinstall it
   (`pcl skill install <name> --force`), or delete the pin if you changed it on
   purpose;
2. **the standard library**: `stdlib/<category>/<name>`. When the project
   has the same name, the project wins and `pcl check` says so
   ([E_SEMANTIC_224](../reference/ERROR-CODES.md#e_semantic_224-project-skill-shadows-the-standard-library),
   a warning), unless its pin records that very stdlib text;
3. **a registry skill**, only when `pcl.json` configures one, read from the
   cache `pcl-lock.json` pins. A name found locally **and** pinned is
   ambiguous
   ([E_SEMANTIC_223](../reference/ERROR-CODES.md#e_semantic_223-skill-name-ambiguous)).

Without a registry in `pcl.json`, there is no third step: no network, no lock
read. Loading a program reads nothing outside the project and the PCL
installation; an absolute path and a URL are refused, and so is a path or a
link that leaves the project
([E_SEMANTIC_166](../reference/ERROR-CODES.md#e_semantic_166-skill-source-outside-the-project)).

A `stdlib/…` skill is the one shipped with the PCL that runs the program:
upgrading PCL can change the text a persona composes. To freeze one, install it
into the project (`pcl skill install python-expert`): the copy and its pin are
then what the persona composes.

`pcl skill list` and `pcl skill info` search more places than this (your home
`~/.claude/skills/`, `./skills/`, …) to show you what exists; that discovery
order is theirs, not the loader's.

## Skills from a registry

A skill published to a registry (`pcl skill publish`, see
[Publishing a skill](SKILL-PUBLISHING.md)) reaches a persona two ways:

- **install it**, then reference it by name: `pcl skill install
@acme/skills/review@1.2.0` writes `.claude/skills/review/SKILL.md` and its
  pin, and prints the reference to write (`skills: [review]`);
- **opt the project into the registry**, and reference it directly:

```json
{
  "skillSources": {
    "registry": {
      "backend": "acme",
      "scope": "@acme/skills",
      "orgs": ["@acme", "@partner"]
    }
  }
}
```

`backend` names a backend of your **global** configuration
(`~/.pcl/config.json`) — a project cannot redefine it
([E_SEMANTIC_228](../reference/ERROR-CODES.md#e_semantic_228-skill-sources-configuration-invalid)).
`scope` is where a bare name lives (`review` is exactly
`@acme/skills/review`, never a search), and `orgs` is the closed list of
organisations an `"@org/…"` reference may name
([E_SEMANTIC_226](../reference/ERROR-CODES.md#e_semantic_226-remote-skill-refused)
otherwise).

Only a typed command fetches — `pcl check`, `gen`, `build`, `run`, `serve`,
`repl`/`cmd`, `sign`, `eval`, `install` — once, before it loads the program.
The compiler, the editor, hot reload and `compile()` never touch the network.
A first fetch is **trust on first use**: no publisher signature is required by
default; the registry's checks apply (exact slug, claimed organisation,
published, not yanked, exact version), then the loader's own content checks;
the text is cached as `.pcl/skills/<sha256>.md`, pinned in `pcl-lock.json`, and
said on stderr, prefixed `TRUST` — the moment to read what was trusted. After
that, the pin freezes it: a changed text is refused. Commit `pcl-lock.json`;
in CI, `--locked` refuses any new pin, and `--offline` fetches nothing.

To know **who** published a skill, not only that it did not change, list its
organisation's keys in `skillSources.registry.signers`:

```json
"signers": { "@acme": ["acme-release=keys/acme-release.ed25519.pub"] }
```

A skill from `@acme` then needs a signature over the very version fetched,
verifying against those keys, or it is refused
([E_SEMANTIC_230](../reference/ERROR-CODES.md#e_semantic_230-remote-skill-signature-refused));
the signature is kept as `.pcl/skills/<sha256>.sig` and checked again every
time the skill loads. Organisations not listed stay trust on first use. The
full rules — the lock entry, what a reload may do, how signatures are
checked — are in
[`skills: [ … ]` — references](../reference/LANGUAGE.md#skills----references).

Signing a persona (`pcl sign`) covers the text of every skill it composes, so
a signed persona whose skill changed no longer verifies.

## Composition Patterns

Composition is a list: every composed text is in the prompt, there is no merge
order, no priority, and no skill overrides another. A SKILL.md's
`dependencies` and `conflicts` are carried and reported, never applied: listing
a skill does not compose its dependencies, and two conflicting skills both
compose. The patterns are about choosing the list.

### 1. Layered: language, framework, data, infrastructure

```pcl
persona FullStackWebDev {
  intent: "Build and ship full-stack TypeScript web applications"

  skills: [
    // Language
    typescript-expert,
    // Frameworks
    react-expert,
    nextjs-expert,
    nodejs-expert,
    // Data
    postgresql-expert,
    redis-expert,
    // Infrastructure
    docker-expert,
    aws-expert,
  ]
}
```

### 2. Domain first

```pcl
persona HealthcareDataEngineer {
  intent: "Build data pipelines for clinical data"

  skills: [healthcare-expert, gdpr-expert, python-expert, snowflake-expert, airflow-expert]
}
```

### 3. Shared base, specialised children

A child inherits its parent's composition, and adds its own:

```pcl
persona BackendBase {
  intent: "Build backend services"
  skills: [postgresql-expert, docker-expert]
}

persona GoBackend extends BackendBase {
  intent: "Build backend services in Go"
  skills: [go-expert]
}

persona RustBackend extends BackendBase {
  intent: "Build backend services in Rust"
  skills: [rust-expert]
}
```

### 4. One persona per context

What a persona composes is decided when the file is checked, never at run time:
there is no conditional skill list, no `env.`, and a `router` chooses between
personas, not between skills. For two contexts, write two personas — the second
can `extends` the first — and let a [router](../reference/LANGUAGE.md#routers)
pick one from the request's metadata. To keep a large skill out of the prompt
until it is needed, make it [on demand](#on-demand-skills).

### 5. Say why each skill is there

```pcl
persona DocumentedDev {
  intent: "Build the e-commerce platform's web front-end and its API"

  skills: [
    // Front-end: React, typed with TypeScript
    typescript-expert,
    react-expert,
    // Back-end: Django on PostgreSQL
    python-expert,
    django-expert,
    postgresql-expert,
  ]
}
```

To choose _which_ skills a persona needs, see the
[Persona Building Guide](../PERSONA_BUILDING_GUIDE.md).

## On-demand skills

By default a skill's whole text is in the system prompt on every request. A
skill declared `on_demand` is loaded in three tiers instead (ADR-053 A3), as
Agent Skills and Claude Code do: its name, `description` and file list are in
the prompt; its instructions are served when the model calls `load_skill`, and
one listed file when it calls `load_skill_file`.

```pcl
skill GitHistory from "stdlib/tools/git-expert" on_demand

persona Reader requires(GitHistory) {
  intent: "Answer questions about the repository's history"
  max_capability_rounds: 4
}
```

`on_demand` belongs to a named skill, so the skill is declared with `from` and
composed with `requires(...)`; a bracket reference is always immediate. Each
load is a capability round, bounded and audited, and the bytes a persona's
on-demand skills can serve are bounded at compile time. What is guaranteed and
what is not — files read and confined at load, never at run time — is in
[On-demand skills](../reference/LANGUAGE.md#on-demand-skills).

## Risk and Governance

A skill gives a persona knowledge; it grants nothing and governs nothing. What
governs a persona is declared on the persona.

### Risk level

```pcl
persona LowRiskDev {
  intent: "Answer Python questions"
  risk: low
  skills: [python-expert]
}

persona HighRiskOps {
  intent: "Plan Kubernetes and AWS infrastructure changes"
  risk: high because "its plans change production infrastructure"
  skills: [kubernetes-expert, aws-expert]
}
```

The level **requires** controls, and `pcl check` refuses what is missing
([Risk](../reference/LANGUAGE.md#risk)): from `high` up, a reason
(`because "…"`) and an `approval { }` for every capability that writes to a
governed resource; at `critical`, a `lock` and a `verify { }` contract as well.
The runtime adds what only the host can supply: an audit log from `high` up,
and a verified signature at `critical`. A level is declared, never inferred
from the skills a persona composes. See the
[Governance Model](../GOVERNANCE_MODEL.md).

### Compliance frameworks

Composing a skill such as `gdpr-expert` gives a persona domain knowledge about
a framework. It does not make anything compliant. **PCL makes no system
compliant; it provides mechanisms whose evidence is verifiable** — access
rules, the lock, contracts, declared capabilities and gates, each listed with
its limits under
[Standards and compliance](../FEATURES.md#standards-and-compliance).

## Tool Permissions

### What `allowed-tools` does

A skill's frontmatter lists the tools it uses:

```yaml
---
name: python-expert
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(python:*, pip:*, pytest:*)
---
```

Composed into a persona, those become the skill's **tools**, and they are
**never added** to what the persona may use. Instead, the persona's own tool
policy is checked against them: a skill declaring a tool the policy denies, or
leaves outside its allowlist, is refused
([E_SEMANTIC_184](../reference/ERROR-CODES.md#e_semantic_184-fragment-tool-outside-policy)).
Composition never widens a policy. A persona with no tool policy composes any
skill.

Each entry is **one literal id**. `Bash(python:*, pip:*)` is a single id, never
a pattern: PCL does not interpret it as a shell-command matcher, and it runs
nothing a skill names.

### A persona's tool policy

```pcl
persona ClinicalAnalyst {
  intent: "Analyse clinical data documentation"

  tools: {
    allowlist: [
      { id: "Read", purpose: "read the documents under review" },
      { id: "Write", purpose: "write the analysis" },
      { id: "Edit", purpose: "revise the analysis" }
    ]
  }

  skills: [healthcare-expert]
}
```

`healthcare-expert` declares `Read`, `Write` and `Edit`: all three are allowed,
so it composes. A read-only policy is refused instead:

```text
persona ReadOnlyOps {
  intent: "Inspect the cluster"
  tools: { allowlist: [{ id: "Read", purpose: "inspect" }] }
  skills: [kubernetes-expert]
}

⛔ E_SEMANTIC_184: Persona "ReadOnlyOps" cannot compose
   "stdlib/devops/kubernetes-expert": the fragment declares tool "Write",
   which the persona's tool policy does not allow
```

To keep the persona read-only, compose a skill whose tools fit, or write your
own (`skill … { instructions: "…" tools: ["Read"] }`). A denylist names what
is refused: `tools: { denylist: [{ id: "Write", reason: "no writes" }] }`.

### What the policy decides

For a declared `capability`, the policy decides what runs: one outside the
allowlist is never offered to the model. For any other tool a model claims to
have used, PCL cannot observe it: the persona is told to announce each tool use,
and an answer announcing a tool outside the policy is refused — which proves
the answer announced no forbidden tool, never that none was used. See
[What a tool policy decides](../reference/LANGUAGE.md#what-a-tool-policy-decides).

## Prompt Size

An immediate skill's whole text is in the system prompt, on every request. A
stdlib skill is about 4 to 41 KB of text. A persona's prompt text is bounded at
524,288 characters (`E_SEMANTIC_144` beyond it), but long before that bound
every skill costs tokens on every request. Compose the few a persona needs —
three skills that cover its work beat twenty that cover everything — and make a
large, occasionally needed one [on demand](#on-demand-skills).

To shrink a skill you write, merge overlapping ones and split one that mixes
concerns; `pcl skill compile` prints its token count and `pcl skill optimize
--dry-run` what the optimizer would save (see the
[Skill Authoring Guide](SKILL-AUTHORING-GUIDE.md#token-optimization)).

## Troubleshooting

### `E_SEMANTIC_165`: a reference nothing resolves

The message lists what was searched and why it stopped — not installed, no
registry configured in `pcl.json`, not pinned yet, offline. Correct the name
(`ls stdlib/<category>/`), install the skill, or configure a registry. The same
code refuses a form that is never read: an absolute path or a URL.

### `E_SEMANTIC_201`: a skill path in braces that was not read

```text
⚠ E_SEMANTIC_201: "stdlib/languages/pyhton-expert" reads like a path to a skill,
  and it was not read: No standard library skill at
  stdlib/languages/pyhton-expert/SKILL.md in this PCL installation. It stays
  an expertise label — its words reach the prompt, and the skill's text does not
```

A warning, not an error: the file compiles, without the skill. Correct the
path, or move it into `skills: [ … ]`, where the same mistake is an error.

### `E_SEMANTIC_222`: a description in the brackets

`skills: ["Python expertise"]` was once the braces written inline; it is not
any more. Move it to `skills { "Python expertise" }`.

### `E_SEMANTIC_225`: an installed skill that no longer matches its pin

Reinstall it (`pcl skill install <name> --force`), or delete
`.pcl-install.json` if you edited the copy on purpose.

### `E_SEMANTIC_227`: one skill composed twice

Remove one of the two compositions the message points at.

### `E_SEMANTIC_184`: a skill's tool outside the persona's policy

Allow the tool in the persona's `tools: { allowlist: [...] }` if the persona
should have it, or remove the skill. See [Tool Permissions](#tool-permissions).

### `E_SEMANTIC_168`: something in the SKILL.md is not applied

A warning naming what PCL carries and does not apply — most often extra
frontmatter keys and the files beside the SKILL.md (`references/`,
`LICENSE.txt`), which are not loaded. Put the text a persona needs into the
SKILL.md itself, or declare the skill `on_demand` to serve those files.
`pcl check --strict` never escalates it to a failure.

### `E_SEMANTIC_167`: a SKILL.md that cannot be composed

No frontmatter, no `name` or `description`, an empty body, a `name` that is not
the folder's, `hooks` (which PCL never runs), or more than 256 KiB. Validate it
with `pcl skill validate <path>`.

## The skills pages

| Page                                                                                                                 | For                                                                    |
| -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| this page                                                                                                            | getting a skill into a persona, and what PCL does with it              |
| [Persona Building Guide](../PERSONA_BUILDING_GUIDE.md)                                                               | choosing which skills a persona needs                                  |
| [Skill Authoring Guide](SKILL-AUTHORING-GUIDE.md)                                                                    | writing a SKILL.md                                                     |
| [Publishing a skill](SKILL-PUBLISHING.md)                                                                            | `pcl skill publish` and `search` against a registry you configure      |
| [Skills CLI](CLI-USAGE.md) · [quick reference](../quickref/SKILLS-CLI-QUICK-REF.md)                                  | `pcl skill import`, `export`, `convert`, `validate`, `list`, `info`, … |
| [Claude Code](CLAUDE-CODE-COMPATIBILITY.md) · [Agent Skills](AGENT-SKILLS-COMPATIBILITY.md)                          | how each format maps to PCL, field by field: applied, carried, refused |
| [The skills library API](SKILL_RUNTIME.md)                                                                           | `@pcl/sdk/skills`, for a host that loads SKILL.md documents itself     |
| [Skill Block](../reference/LANGUAGE.md#skill-block), [Skill Declaration](../reference/LANGUAGE.md#skill-declaration) | the language reference                                                 |
