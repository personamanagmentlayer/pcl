# Persona definition formats

A persona can be written in **`.pcl`**, **`.yaml` / `.yml`**, **`.json`** or
**`.md`**. All four produce the same persona: they are front ends onto one
grammar, not four dialects. Semantic analysis, `pcl check`, code generation and
the runtime never learn which format a persona came from.

`.pcl` is the reference grammar: where two spellings disagree, `.pcl` decides,
and a divergence in a document reader is a bug rather than a dialect.

```bash
pcl check personas/auditor.yaml
pcl check personas/auditor.md
pcl build                        # picks up **/*.{pcl,yaml,yml,json,md}
```

---

## Two schemas, discriminated

A document declaring any of **`aral_version`**, **`kind`** or **`schema`** is
read as an [ARAL manifest](#aral-manifest). Anything else is read as the
**PCL-native schema**. The discriminator is read first, and the document is
interpreted under one rule rather than key by key — a schema is never guessed.

Both may appear in one document: an ARAL manifest may carry PCL-native keys
beside its sections, which is how a manifest reaches parity with `.pcl`.

A key **neither schema knows is an error**, never ignored. A declaration nothing
reads is the defect this language exists to remove.

---

## The PCL-native schema

One key per persona member. Every key is optional except `name`, and `intent`
(which a Markdown body can supply instead).

| Key             | Type                          | `.pcl` equivalent  |
| --------------- | ----------------------------- | ------------------ |
| `name`          | identifier string             | `persona Name { }` |
| `intent`        | string                        | `intent:`          |
| `tone`          | word                          | `tone:`            |
| `depth`         | word                          | `depth:`           |
| `verbosity`     | word                          | `verbosity:`       |
| `output_format` | word                          | `output_format:`   |
| `temperature`   | number                        | `temperature:`     |
| `max_tokens`    | number                        | `max_tokens:`      |
| `tier`          | `fast`/`balanced`/`deep`      | `tier:`            |
| `prompt_cache`  | boolean                       | `prompt_cache:`    |
| `skills`        | list of strings               | `skills { }`       |
| `tags`          | list of strings               | `tags { }`         |
| `constraints`   | list — see below              | `constraints { }`  |
| `verify`        | map of name → verifier id     | `verify { }`       |
| `on_violation`  | `fail` or `{ regenerate: N }` | `on_violation:`    |
| `on_stream`     | `auto`/`buffer`/`refuse`      | `on_stream:`       |

```yaml
name: Auditor
intent: 'review a diff for leaked credentials'
tone: rigorous
tier: deep
verify:
  secrets: 'output.no-secrets'
on_violation:
  regenerate: 2
skills: ['code review']
tags: ['security']
```

A word (`tone`, `tier`, …) is written as a plain string and validated against
the same enumeration `.pcl` uses — a wrong value is an error, not a pass-through.

### Constraints

The list mixes three shapes:

```yaml
constraints:
  # 1. prose — guidance to the model, enforced by nothing
  - 'prefer short answers'

  # 2. prose bound to a contract — a control (ADR-005 D7)
  - text: 'never put a credential in the answer'
    contract: secrets

  # 3. an expression constraint — verified by the compiler
  - field: temperature
    op: '<='
    value: 1.0
```

`contract` must name an entry of the persona's `verify` block; a binding that
resolves to nothing is an error
([E_SEMANTIC_025](ERROR-CODES.md#e_semantic_025-unknown-constraint-contract)).

> **A bare string is never scanned for an arrow.** `"escalate -> the board"` is
> the sentence `escalate -> the board`, not a binding. Reading structure out of
> punctuation inside prose would manufacture a guarantee nobody wrote.

---

## ARAL manifest

The whole of `aral.persona.v1`, section by section. Because a manifest becomes
the same AST a `.pcl` persona produces, it inherits **every** ARAL validation:
closed vocabularies, required `metadata` fields, the per-key applied/carried
report, and the refusal of an applied key in an unreadable shape. See
[LANGUAGE.md](LANGUAGE.md#aral-manifest-sections) for what PCL applies and what
it carries.

```yaml
schema: 'aral.persona.v1'

metadata:
  id: 'persona://ibiface/ai-governance/architecte'
  name: 'Architecte'
  version: '1.0.0'

tools:
  allowlist:
    - id: 'web.search'
      purpose: 'Current facts verification'

policies:
  privacy_policies:
    credential_exposure: 'forbidden'

# PCL-native keys sit beside the sections
intent: 'Design secure, auditable and governable AI systems.'
verify:
  secrets: 'output.no-secrets'
```

The persona's name comes from `identity.canonical_name`, then `metadata.name`,
then `name`. It must be a valid identifier: a manifest named
`"Architecte PARACLE"` is refused rather than transliterated, because the file
should say which identifier it means.

**A persona is never named after its file.** Making the meaning of a file depend
on what it is called turns a rename into a silent behaviour change.

---

## Markdown

YAML frontmatter plus a body — the contract `SKILL.md` already uses.

```markdown
---
name: Auditor
tier: deep
verify:
  secrets: 'output.no-secrets'
---

You review diffs for leaked credentials.
State assumptions; never present an inference as a fact.
```

- The **body is the `intent`**.
- Declaring the intent in **both** the frontmatter (`intent:` or
  `identity.mission`) and the body is an **error**, not a silent merge. Two
  sources for one field reconciled quietly is how an author ships the one they
  did not mean.
- A file with **neither** is refused: a persona with no intent says nothing.
- Frontmatter is required. Without it the file names no persona.

---

## Several personas in one file

A **program document** — the shape `pcl build` emits — declares several:

```yaml
version: '1.0.0'
personas:
  Auditor:
    intent: 'review a diff'
  Writer:
    intent: 'draft the summary'
```

The key is the name; it is not repeated inside.

---

## Export is lossless

`pcl build --target json` and `--target yaml` emit **every** member a persona
declares, in the PCL-native schema above, so an export re-reads as the same
persona. Round-trip is a compiler invariant with a test behind it.

> Before ADR-006 these writers carried a fixed subset and silently dropped
> `verify`, `on_violation`, `tier`, the ARAL sections and the arrow of a bound
> constraint. That was incompleteness while YAML was output-only; it would be
> **silent data loss** now that YAML is an input — export, re-import, and a
> governed persona would come back ungoverned.

Members with **no document spelling** — methods (`fn`), hooks, nested personas
— are reported rather than dropped quietly:

```
$ pcl gen persona.pcl -t yaml
warning: persona Assistant declares fn assist, which YAML has no spelling for
         The export omits it; re-importing gives a different persona. Keep this one in .pcl.
```

The warning goes to **stderr**, so it never lands inside a redirected export,
and it is printed for the two document targets only — JSON and YAML are
_inputs_ as well as outputs, so a loss there is a persona that comes back
different. The prompt, Markdown and TypeScript targets are one-way renderings
and lose a great deal by design.

A persona using these members should stay in `.pcl`.

---

## Diagnostics

Every format reports a line, a column and a source frame, because every value in
a document carries the position it was written at.

```
error[E_PARSE_012]: "temperature" must be a number
 --> personas/auditor.yaml:3:14
  |
  3 | temperature: "hot"
  |              ^^^^^
```

Document-level failures use their own `E_PARSE_007…014` family, so a YAML
problem is never reported as a PCL syntax error — which would send you looking
at the wrong grammar.

---

## What a document may not contain

A persona file may be hostile, so the reader refuses rather than repairs:

| Refused                                         | Why                                                            |
| ----------------------------------------------- | -------------------------------------------------------------- |
| Anchors and aliases (`&a`, `*a`)                | No expansion at all, so no amplification ("billion laughs")    |
| Custom tags (`!!python/object`, `!custom`)      | The core schema only: no document can name a type to construct |
| `__proto__`, `constructor`, `prototype` as keys | Prototype pollution                                            |
| Duplicate keys                                  | A persona whose intent depends on which duplicate won          |
| Files over 2 MiB, nesting over 32 levels        | Bounded work, and a diagnostic instead of a stack overflow     |
| A top level that is not a mapping               | A persona document is a mapping                                |

JSON is additionally held to **JSON's** grammar, not YAML's — YAML is a superset,
so `{ "name": }` and trailing commas are valid YAML and would otherwise be
quietly accepted in a `.json` file.
