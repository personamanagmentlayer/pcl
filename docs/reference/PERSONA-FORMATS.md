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
| `access`        | map — see below               | `access { }`       |
| `approval`      | map — see below               | `approval { }`     |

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

### Access

`access { }` (ADR-015) is written key for key as the grammar writes it: one
mapping per kind — `resource` keyed by its namespace — with its settings as
written and its rules as a **list**. A rule carries `effect`, an optional
`mode`, one key per predicate in the order written, then `resolve_with` and
`as`. A range is the string `"low..high"`; `private_networks: true` is the
predicate with no operand; `subject` is always a list.

```yaml
access:
  path:
    platform: posix
    rules:
      - effect: allow
        mode: read
        under: /srv/project
        as: project_read
      - effect: deny
        under: /srv/project/.git
  url:
    rules:
      - effect: allow
        host: .acme.com
        scheme: [https]
        port: [443, '8000..8080']
      - effect: deny
        private_networks: true
        resolve_with: net.resolves-public
  resource:
    ticket:
      rules:
        - effect: allow
          prefix: PROJ-
  topic:
    vocabulary: [billing, invoices]
    rules: []
  subject:
    - verified_by: scope.in-domain
      stage: on_request
```

A document is held to the analyzer exactly as a file is: a write rule without a
resolver is `E_SEMANTIC_070` from YAML as from `.pcl`.

### Approval

`approval { }` (ADR-031, ADR-038) is written as the grammar writes it: an
optional `default_within`, an optional decider for the block, and the
entries as a **list**, one mapping per entry keyed by what it gates
(`capability`, `rule`, `handover`), with an optional `within` and decider. A
decider is one of `role: <name>`, `agent: <Persona>` or `requester: true` —
at most one per mapping, the entry's replacing the block's.

```yaml
approval:
  default_within: 15m
  role: release-manager
  entries:
    - { capability: Deploy, within: 5m }
    - { capability: Notify, agent: SafetyReviewer }
    - { capability: Search, requester: true }
    - { handover: gaining }
```

Written then read back, the block is unchanged. Two deciders in one mapping,
`requester: false` or a decider that is not a string is refused with its
position; what the entries name — a granted capability, a declared persona,
a persona that only decides — is the analyzer's, as for a `.pcl` file
([language reference](LANGUAGE.md#approval)).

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

A program document also carries the program's **workflows**, under
`workflows:`, exactly as `pcl gen --target json|yaml` writes them, and they are
read back: every member (`input`, `output`, `steps`, `timeout`, `retry`,
`fallback`, `when`, `gates`, `onFailure`, `request`, and `properties` — the
workflow's `version: "1.0.0"`, `metadata: { … }` and other literal-valued
properties) and every step type
(`sequence`, `parallel`, `choice`, `persona`, `merge`, `conditional`, `loop`,
`gate`, `route`, `feedback`, `async-pipe`, `accumulate`, `compose`), each a
mapping with a `type` and that type's own keys:

```yaml
personas:
  A: { intent: 'draft' }
  B: { intent: 'review' }
workflows:
  Review:
    timeout: '30s'
    request: { topic: 'billing' }
    steps:
      type: sequence
      steps:
        - {
            type: parallel,
            branches: [{ type: persona, ref: A }, { type: persona, ref: B }],
          }
        - { type: merge, mode: compare }
```

Conditions (`when`, an `if`, a `loop until`) and types are written as PCL text
and read by the PCL parser, one construct at a time: text that tries to be
anything more than one condition or one type is refused. An unknown key, a
step type no writer emits, a number written as a string, or `custom(Name)` as a
step merge mode is refused with its position — never carried or repaired. A
missing bound (`maxIterations: null`) stays missing, so the analyzer refuses it
as it refuses `A <-> B` in a `.pcl`. Writing a program, reading it back and
writing it again gives the same document.

A workflow property with no document spelling — a type annotation
(`limit: Int = 3`) or a value that is an expression (`size: 1 + 2`) — is not
written, and `pcl gen` names it on stderr for the JSON and YAML targets
(`warning: workflow W declares property limit, which YAML has no spelling
for`), as it does for a persona.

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

A `fn` is not lost: it is a capability, so the export carries it as one — its
name in the persona's `capabilities` list and its shape under the top-level
`capabilities` — and it re-imports as the `capability` it declares (the
implementation, a file in the project, is not part of any document).

Members with **no document spelling** — a property the document schema has no
key for — are reported rather than dropped quietly:

```
$ pcl gen persona.pcl -t yaml
warning: persona Assistant declares property favourite_colour, which YAML has no spelling for
         The export omits it; re-importing gives a different persona. Keep this one in .pcl.
```

The warning goes to **stderr**, so it never lands inside a redirected export,
and it is printed for the two document targets only — JSON and YAML are
_inputs_ as well as outputs, so a loss there is a persona that comes back
different. The prompt, Markdown and TypeScript targets are one-way renderings
and lose a great deal by design.

A persona declared inside another used to be the example here. It is no longer
PCL: it is refused at parse (`E_SEMANTIC_126`, ADR-039), and the writers refuse
an AST carrying one rather than export the outer persona without it.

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
