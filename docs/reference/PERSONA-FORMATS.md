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
pcl build                        # picks up **/*.{pcl,yaml,yml,json,md,markdown}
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

| Key                                                                                  | Type                                                                                                                                                            | `.pcl` equivalent              |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `name`                                                                               | identifier string                                                                                                                                               | `persona Name { }`             |
| `intent`                                                                             | string                                                                                                                                                          | `intent:`                      |
| `tone`                                                                               | word                                                                                                                                                            | `tone:`                        |
| `depth`                                                                              | word                                                                                                                                                            | `depth:`                       |
| `verbosity`                                                                          | word                                                                                                                                                            | `verbosity:`                   |
| `output_format`                                                                      | word                                                                                                                                                            | `output_format:`               |
| `temperature`                                                                        | number                                                                                                                                                          | `temperature:`                 |
| `max_tokens`                                                                         | number                                                                                                                                                          | `max_tokens:`                  |
| `tier`                                                                               | `fast`/`balanced`/`deep`                                                                                                                                        | `tier:`                        |
| `prompt_cache`                                                                       | boolean                                                                                                                                                         | `prompt_cache:`                |
| `max_capability_rounds`                                                              | number                                                                                                                                                          | `max_capability_rounds:`       |
| `context`                                                                            | `minimal`/`compact`/`standard`/`full`                                                                                                                           | `context:`                     |
| `provider`                                                                           | string (a registry key)                                                                                                                                         | `provider:`                    |
| `model`                                                                              | string (a model id, ADR-048)                                                                                                                                    | `model:`                       |
| `lock`                                                                               | reason string, or `true`                                                                                                                                        | `lock:`                        |
| `autonomous`                                                                         | reason string                                                                                                                                                   | `autonomous:`                  |
| `display_name`                                                                       | string                                                                                                                                                          | `name:` (the display name)     |
| `version`, `description`, `author`, `authorEmail`, `organization`, `license`, `slug` | string                                                                                                                                                          | the same property              |
| `properties`                                                                         | map of name → PCL source                                                                                                                                        | any other property — see below |
| `skills`                                                                             | list of strings                                                                                                                                                 | `skills { }`                   |
| `tags`                                                                               | list of strings                                                                                                                                                 | `tags { }`                     |
| `constraints`                                                                        | list — see below                                                                                                                                                | `constraints { }`              |
| `verify`                                                                             | map of name → verifier id                                                                                                                                       | `verify { }`                   |
| `on_violation`                                                                       | `fail` or `{ regenerate: N }`                                                                                                                                   | `on_violation:`                |
| `on_stream`                                                                          | `auto`/`buffer`/`refuse`                                                                                                                                        | `on_stream:`                   |
| `access`                                                                             | map — see below                                                                                                                                                 | `access { }`                   |
| `approval`                                                                           | map — see below                                                                                                                                                 | `approval { }`                 |
| `extends`                                                                            | a single reference (not a list)                                                                                                                                 | `extends Parent`               |
| `implements`                                                                         | list of references                                                                                                                                              | `implements [Interface, ...]`  |
| `requires`                                                                           | list of references                                                                                                                                              | `requires(Fragment, ...)`      |
| `providers`                                                                          | map — `fallback`/`route`/`fuse` as written                                                                                                                      | `providers { }`                |
| `capabilities`                                                                       | list of capability names — `capabilities_list` instead when the persona also declares an ARAL `capabilities` manifest section (the two would otherwise collide) | `capabilities: [...]`          |
| `memory`                                                                             | map — the keys of [Memory & Context](../MEMORY_CONTEXT.md#memory--)                                                                                             | `memory { }`                   |
| `share`                                                                              | map — the keys of [Memory & Context](../MEMORY_CONTEXT.md#share--)                                                                                              | `share { }`                    |
| `meta`                                                                               | map of string → string — `author`, `authorEmail`, `organization`, `license`, `created`, `modified` (ADR-085)                                                    | `meta { }`                     |
| `cache`                                                                              | map — `{ kind: 'exact', ttl }`                                                                                                                                  | `cache: exact(ttl: ...)`       |
| `hooks`                                                                              | map of hook name → capability name                                                                                                                              | `@onActivate(capability)`      |
| `risk`                                                                               | map — level, `because`, inheritance origin                                                                                                                      | `risk: high because "…"`       |
| `constraints`                                                                        | list — see below — `constraints_block` instead when the persona also declares an ARAL `hard_constraints`/`constraints` manifest section                         | `constraints { }`              |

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

`instructions`, `outputFormat`, `maxTokens` and `maxCapabilityRounds` are
written under their canonical key (`intent`, `output_format`, `max_tokens`,
`max_capability_rounds`): one setting, one key. A document that carries the
second spelling as a key is refused (`E_PARSE_011`), and the message names the
canonical one.

`model` is read as a string; its form (`E_SEMANTIC_161`) and its exclusion with
`tier` (`E_SEMANTIC_162`) are checked by the analyzer on the document exactly as
on a `.pcl` file.

`properties:` carries what a plain value cannot — a property an interface
declares, a value with a type annotation, an enum member, a constant or a
template ([Named values](#named-values)), an expression — each as its PCL
source after the colon, read back through the PCL parser and never evaluated:

```yaml
name: Ranked
implements: [Scored]
intent: 'rank candidates'
properties:
  score: 'Int = 3'
```

The analyzer then holds it to the persona vocabulary
([E_SEMANTIC_138](ERROR-CODES.md#e_semantic_138-unknown-persona-property)): a
document cannot smuggle in a property a `.pcl` file could not declare.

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

A fourth shape carries a template constraint (ADR-042 D7):
`{ template: 'Only review ${Lang} code' }`, with `contract:` when it is bound —
see [Named values](#named-values).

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

The types those workflows (and interface properties) name travel with them:
`type` aliases under `types:`, each as its PCL text — a mapping with
`parameters` and `type` when the alias is generic — and enums under `enums:`,
each member with its value, `null` when it has none:

```yaml
types:
  Notice: '{ body: String, lang?: String }'
  Box:
    parameters: [T]
    type: '{ value: T }'
enums:
  Channel: { email: null, sms: 'text', fax: 3 }
workflows:
  Send:
    input: '{ channel: Channel, notice: Notice }'
    steps: { type: persona, ref: A }
```

Before these two sections existed, a workflow whose `input` named a type
re-imported as `E_TYPE_002 Unknown type`. A section that is not a mapping —
`types: [Notice]`, and the same for `enums`, `interfaces`, `teams`, `routers`
and `workflows` — is refused (`E_PARSE_012`), where it used to be skipped.

A workflow property with no document spelling — a type annotation
(`limit: Int = 3`) or a value that is an expression (`size: 1 + 2`) — is not
written, and `pcl gen` names it on stderr for the JSON and YAML targets
(`warning: workflow W declares property limit, which YAML has no spelling
for`), as it does for a persona.

### Modules

A program's modules travel under `modules:` (ADR-041 D10), each entry keyed by
the module's name — one identifier; `"a::b"` is refused
([E_SEMANTIC_136](ERROR-CODES.md#e_semantic_136-qualified-module-name)). An
entry carries `exports:` first — the names the module exports, which are the
members reachable by path from outside it — then the sections a document root
carries (`types`, `enums`, `constants`, `personas`, `interfaces`,
`capabilities`, `teams`, `routers`, `workflows`, `skills`), and its own nested
`modules:` last. An
empty module is still written, `Name: {}`: it is a declaration that reserves
a name.

```yaml
personas:
  Top: { intent: 'top' }
teams:
  Board: { members: [Top, Review::Critic] }
modules:
  Review:
    exports: [Critic, Inner]
    personas:
      Critic: { intent: 'Find the weak argument' }
      Helper: { intent: 'private to Review' }
    teams:
      Panel: { members: [Critic, Helper, Top] }
    modules:
      Inner: {}
```

- References are written as in the source: bare inside the module, a path
  from outside it. A capability key `Owner::name` inside an entry is relative
  to the module — the nesting says which module.
- `version` and `$schema` belong to the document root and are refused inside
  an entry; any other unknown key is refused (`E_PARSE_011`). An entry that is
  not a mapping, or a section of it that is not one, is `E_PARSE_012`; an
  `exports:` name listed twice is `E_PARSE_013`; one the module does not
  declare is `E_TYPE_002`, as `export { Ghost }` is in a `.pcl`.
- Reading a module back gives the module the loaded program has: its
  declarations, then one `export { … }` of what it exports. Writing it again
  gives the same document; `exports:` is written in the order the reader
  declares the members (types, enums, constants, capabilities, interfaces and
  skills, modules, then personas, teams, routers, workflows).

### Named values

A document carries a program **as declared** (ADR-042 D8): that a value comes
from a constant is data, and a document that no longer said so would describe
another program — edit `constants.Company` and re-import, and every intent that
read it follows. Three spellings, each read back by the parser and never
evaluated:

```yaml
constants: # the root, a module entry, a persona entry
  Company: '"Acme Corp"' # the PCL source after `const Company =`
  Rounds: 'Int = 3' # an annotation: "Type = value"
  Greeting: '`Welcome to ${Company}`'
modules:
  Brand:
    exports: [Tagline]
    constants:
      Tagline: '`${Company}, reviewed`'
personas:
  Reviewer:
    constants:
      language: '"TypeScript"'
    properties: # a value that reads a name: its source
      intent: '`Review ${language} code for ${Company}`'
      channel: 'Channel.Email' # an enum member travels as written
    constraints:
      - template: 'Only review ${Lang} code'
      - { template: 'Cite ${Policy}', contract: cites_policy }
  PythonReviewer:
    extends: Reviewer
    constants:
      language: 'override "Python"' # the marker, when the source wrote it
skills:
  Careful:
    instructions: { template: 'Follow the ${Company} style guide' }
```

- **`constants:`** — each value is PCL source, `[override] [Type =] value`,
  exactly as a `properties:` entry is: a plain string could not say whether
  `"Company"` is the text or the name. A source that is not a constant
  expression — an operator, a call — is refused by the reader
  (`E_PARSE_012`); a name that resolves to nothing is the analyzer's, as in a
  `.pcl`. At the root, `export` is not carried (ADR-037 D2); in a module,
  `exports:` lists it. Constants are written after the enums, and before the
  `properties:` of a persona entry.
- **A property that reads a constant, a path or a template** goes under
  `properties:`, as its source — `description: Company` is written there, not
  as the plain text `"Company"`, which would read back as text. An enum member
  in a property travels as written (`Channel.Email`), not as its literal.
- **`{ template: "…" }`** — a template constraint (bound with `contract:` or
  not), a skill's `instructions` or `description`: the template's body between
  its backquotes, PCL escapes included. A plain string stays text, `${`
  included.
- **Where no reference has a spelling** — a team's merge argument
  (`debate(rounds: Rounds)`), the bound of an expression constraint, a
  workflow property — the document carries the folded value: the same value,
  without the name. A workflow condition is written as PCL source, folded too.

Reading then writing a document gives the same document: constants at the
three levels, a redefinition with `override`, templates in a property, a
constraint and a skill, paths, and enum members in a property.

### Persona parameters

A persona's parameters (ADR-043) travel as declared, under `params:`; a bound
capability argument and a workflow step's arguments have their own spellings.
This is what `pcl gen --target yaml` writes for a persona with three
parameters, a descendant that fixes one, and a workflow that binds two:

```yaml
personas:
  Reviewer:
    params:
      language:
        type: Language
        default: Language.TypeScript
      rigor:
        type: Rigor # no default: a caller must name a member
      region:
        type: Region
        default: Region.Eu
    capabilities:
      - search
    properties:
      intent: '`Review ${language} code with ${rigor}`'
  PyReviewer:
    extends: Reviewer
    constants:
      language: Language.Python # fixes the inherited parameter
workflows:
  Review:
    input: '{ code: String, language: Language }'
    steps:
      type: persona
      ref: Reviewer
      args:
        language: input.language
        rigor: Rigor.Audit
capabilities:
  search:
    spelling: fn
    owner: Reviewer
    input:
      query: String
      region: '"eu" | "us" = region' # bound to the parameter region
    output:
      hits: Array<String>
```

- **`params:`** — each entry has a `type:` (an enum name) and an optional
  `default:` (a member reference, `Enum.Member`). Each entry is read back
  through the grammar, as `param name: type = default`: no type, a list, an
  unknown field, a default that is a string and a type that is not a name are
  refused by the reader (`E_PARSE_012`); a type that is not an enum is the
  analyzer's (`E_SEMANTIC_149`), as in a `.pcl`. JSON writes the same object.
- **A bound argument** — a capability `input:` field written `"<type> =
<parameter>"`. Only an argument may be bound: `= name` in `output:` is
  refused, and so is a bound optional field.
- **`args:`** — a persona step's arguments, each value an `Enum.Member` or
  `input.<field>` source, read as a step argument and checked by the analyzer
  (`E_SEMANTIC_153`).

Reading then writing gives the same document, and the program read back has
the parameters, their defaults, the fixing constant, the bound argument and the
step's arguments exactly as the grammar builds them
(`tests/loader/persona-params-documents.test.ts`).

### Template slots

A template's slots (ADR-044) travel under `slots:`, each with its shape and
bound. This is what `pcl gen --target yaml` writes:

```yaml
personas:
  Concierge:
    slots:
      customer:
        shape: Name
        max: 48
      tenant:
        shape: Identifier
        max: 16
    properties:
      intent: '`Assist the customers of ${customer} (tenant ${tenant}) with their bookings`'
```

- **`slots:`** — each entry has a `shape:` (a name) and a `max:` (a number),
  and nothing else. Each is read back through the grammar, as `slot name:
shape(max: N)`: an entry that is not a mapping, lacks one of the two fields,
  carries another (a `default:` included — a slot is filled by the host, never
  in a document) or gives a field of another type is refused by the reader
  (`E_PARSE_012`); a shape other than `Name` or `Identifier`, or a bound outside
  1…64, is the analyzer's (`E_SEMANTIC_156`), as in a `.pcl`. JSON writes the
  same object.
- **No agent.** A document holds the template, never the agents the host
  instantiates from it nor their values: those are the host's runtime data.

Reading then writing gives the same document, and the program read back has
the slots exactly as the grammar builds them
(`tests/codegen/template-targets.test.ts`).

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

Every persona property has a document spelling: a top-level key, or its PCL
source under `properties:` — a template and a constant included
([Named values](#named-values)). A property nothing reads no longer compiles
([E_SEMANTIC_138](ERROR-CODES.md#e_semantic_138-unknown-persona-property)), so
it never reaches a writer. What remains with **no document spelling** — a
workflow property whose value is an expression — is reported rather than
dropped quietly, for a module's members too:

```
$ pcl gen release.pcl -t yaml
warning: workflow Release declares property version, which YAML has no spelling for
         The export omits it; re-importing gives a different workflow. Keep this one in .pcl.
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
