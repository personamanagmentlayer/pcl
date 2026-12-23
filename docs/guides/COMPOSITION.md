# Composition and inheritance: sharing a persona's governed parts

PCL has two ways to share, and they do different jobs:

| Clause            | What it does                                                         |
| ----------------- | -------------------------------------------------------------------- |
| `requires(A, B)`  | Composes skill fragments: **adds** instructions, constraints, checks |
| `extends A`       | Inherits one parent's **values**, which the child may override       |
| `implements I, J` | Requires a shape, and provides nothing                               |

Start with `requires(...)`: a fragment can only add, so composition can never
weaken a persona. Reach for `extends` when you want "the same persona, but …".
A `skills: [ … ]` reference is `requires(...)` written for you: the loader
turns `skills: [python-expert]` into a fragment read from that SKILL.md, composed
under every rule on this page.

A persona shares what it has in common with another by **composing a fragment**:

```pcl
skill Careful {
  instructions: "State what you verified, and how."
  items: ["review"]

  constraints {
    "Never state a number you did not check" -> honest
  }

  verify { honest: "output.no-unsourced-numbers" }
}

persona Auditor requires(Careful) {
  intent: "Audit a change"
  skills { "threat modelling" }
}
```

`Auditor` is now under the constraint `Careful` declares, bound to the verifier
`Careful` names, and its system prompt carries `Careful`'s instructions —
attributed, so a reader can go and read the fragment:

```
From the Careful skill: State what you verified, and how.
```

## Inheritance, and the one rule that makes it safe

```pcl
persona Base {
  intent: "review a patch"
  tone: formal
  constraints { "never quote a credential" -> secrets }
  verify { secrets: "output.no-secrets" }
}

persona Strict extends Base {
  intent: "review a patch under embargo"
  verify { secrets: "output.no-secrets-strict" }
}
```

`Strict` gets `tone: formal` and the inherited constraint, and overrides the
intent. What it does **not** get is `Base`'s contract.

**A contract is never inherited.** Inheritance has to answer one question: does a
child inherit the parent's `verify` block? If it does, a persona is governed by
checks written in a file it does not mention, and the reader of `persona Strict`
cannot see what constrains it. If it does not — and nothing more is said —
`extends` becomes a way to inherit the appearance of a governed persona without
its checks.

PCL takes the second answer and closes it with an obligation: **every contract
name the parent binds, the child must bind** (`E_SEMANTIC_033`). The verifier is
the child's to choose; the name is not optional. So a child of a governed persona
cannot be ungoverned, because it does not compile — and its governance is written
in its own declaration, where its reader is.

```pcl
persona Loose extends Base {
  intent: "review a patch"
}
// ⛔ E_SEMANTIC_033: 'Loose' does not bind contract 'secrets', which its parent
//    'Base' binds. Add verify { secrets: "<verifier.id>" }, or stop extending.
```

### What is inherited

| Member                                                                                                       | Rule                                                     |
| ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| `intent`, `tone`, `depth`, `verbosity`, `output_format`, `tier`, `temperature`, `max_tokens`, `prompt_cache` | the child's value wins, the parent fills the rest        |
| `skills`, `tags`, `constraints`                                                                              | union; an inherited item is attributed to the parent     |
| `requires(...)`                                                                                              | inherited — composition only adds, so this cannot weaken |
| ARAL sections                                                                                                | inherited, **narrowing only**                            |
| methods, hooks                                                                                               | union by name; the child's replaces the parent's         |
| `verify`, `on_violation`, `on_stream`                                                                        | **never inherited** — the child's own                    |

### One parent, and boundaries that only narrow

A persona has a **single** parent: multiple inheritance brings same-name member
conflicts and a resolution order nobody can predict, and PCL already has the
unordered many-sources mechanism in `requires`. A second parent is refused by the
grammar; a cycle is refused by the analyzer (`E_SEMANTIC_032`).

An inherited boundary narrows and never widens (`E_SEMANTIC_034`): denylists
union, allowlists intersect, a forbidden credential exposure stays forbidden. A
child that declares a wider tool allowlist than its parent is refused rather than
silently intersected.

### `implements`: a shape, not a parent

```pcl
interface Auditable {
  intent: String
  verify { secrets }
}

persona Reporter extends Base implements Auditable {
  intent: "summarise an incident"
  verify { secrets: "output.no-secrets" }
}
```

`implements` copies nothing. It checks the persona's **effective** shape — after
inheritance and composition — for the properties and contract names the interface
lists, and reports what is missing (`E_SEMANTIC_035`). An interface names a
contract; it never names the verifier, because choosing the check for every
implementor would be inheritance under another name.

Several interfaces are allowed: the union of two requirement sets is a
requirement set, which is not true of two parents.

## What a fragment carries

| Skill member     | Composed into                                      |
| ---------------- | -------------------------------------------------- |
| `instructions:`  | the system prompt, prefixed `From the X skill:`    |
| `items:`         | the persona's expertise list (`skills`)            |
| `constraints {}` | the persona's constraints, `from` set to the skill |
| `verify {}`      | the persona's contract bindings, attributed        |
| `tools:`         | checked against the persona's tool policy          |

`category:`, `examples:` and `dependencies:` are metadata: they are parsed,
reported by tooling, and contribute nothing to the built persona.

## The three refusals

Composition fails closed. Each refusal exists because the alternative is a
persona that looks composed and is not.

**A fragment that resolves to nothing.** `requires(Ghost)` where no `skill Ghost`
is declared is refused by the analyzer (`E_SEMANTIC_027`) and again by the
runtime, which names the fragments that are available.

**Two verifiers under one contract name.** If `Left` binds `tone` to `demo.a`
and `Right` binds `tone` to `demo.b`, `requires(Left, Right)` is refused
(`E_SEMANTIC_028`). Resolving it by declaration order would mean one of two
checks silently stopped running. Rename one contract, or require one fragment.
Two fragments naming the _same_ verifier agree, and compose to one check.

**A fragment that would widen a capability.** A fragment declaring
`tools: ["web.search"]` cannot be composed into a persona whose own tool
policy denies that tool or omits it from an allowlist. Otherwise
`requires(...)` would be a way to grant a capability the persona's own
manifest refuses. Caught by the semantic analyzer — `pcl check` refuses it,
not only `Runtime.load` — as
[E_SEMANTIC_184](../reference/ERROR-CODES.md#e_semantic_184-fragment-tool-outside-policy)
(verified 2026-12-18).

## Reading a composed persona

```
/persona explain Auditor
```

```
Auditor — Audit a change
  active:      true
  tone/depth:  formal / standard, verbosity normal
  output:      prose
  context:     standard, 0 message(s) held
  model:       (provider default)
  verified:    honest → output.no-unsourced-numbers [from the Careful skill]
  composed of: Careful
  instructions from fragments:
    · Careful: State what you verified, and how.
  on violation: fail
  sees:        its own exchanges
  constraints that are checked:
    ✓ Never state a number you did not check (honest) [from the Careful skill]
```

(Run on 2026-12-18 against `src/commands/families/observability.ts`'s
`explain` with `Careful` registered as a verifier; `active`, `tone/depth`,
`output`, `context`, `model`, `on violation` and `sees` always print,
even with nothing special to report — `explain` is not just the composed
parts, it is the whole effective configuration.)

Everything a fragment contributed is marked `[from the … skill]`, and everything
a parent contributed `[inherited from …]` — the two are different relationships: a
parent's value can be overridden, a fragment's check cannot be removed. A control
whose origin is not printed is one the persona declared itself.
(`[from the … skill]` only when the origin is a composed fragment — an
inherited-from-a-parent origin, by contrast, prints `[inherited from …]`, never
the bare `[from X]` shown by an earlier revision of this page.)

```
Strict — review a patch under embargo
  verified:      secrets → output.no-secrets-strict
  inherits from: Base
  constraints that are checked:
    ✓ never quote a credential (secrets) [inherited from Base]
```

## Fragments read from a SKILL.md

`RuntimeConfig.skills` (a host-supplied `Map` of fragments) is gone — composing
a fragment that lives outside the `.pcl` file is now declared **in the file
itself**, with `from` (ADR-053):

```pcl
skill CodeReview from "code-review"   // .claude/skills/code-review/SKILL.md

persona Reviewer requires(CodeReview) {
  intent: "Review pull requests"
}
```

The **loader** resolves it (`pcl check`, `gen`, `build`, `run`, `serve`, the
session, hot reload, `pcl eval`, the editor) — never the runtime, and never
from a URL. A name is looked up in the project's
`.claude/skills/<name>/SKILL.md`, then the standard library, then — only when
`pcl.json` configures a registry — a registry skill pinned in
`pcl-lock.json`; a relative path ending in `.md` is read beside the file. The
same fragment, unnamed, is what `skills: [code-review]` composes. A program
with no project around it (an HTTP body, a registry artifact) cannot read one,
and the reference is refused. The
[Skills Integration Guide](../skills/SKILLS_INTEGRATION_GUIDE.md) walks
through the spellings and the lookup;
[Skills from a SKILL.md](../reference/LANGUAGE.md#skills-from-a-skillmd) has
the full rules and what each SKILL.md field becomes.

## Teams: delegating a subject

Composition is about personas. The team equivalent is **delegation**: one member
answers one subject.

```pcl
team Review {
  members: [Auditor, Writer]
  merge: consensus
  delegate {
    security: Auditor
    "release-notes": Writer
  }
}
```

A message whose `metadata.topic` is `security` is answered by `Auditor` alone,
and the runtime emits `team:delegated`. Delegation is a narrowing: a delegate
must be a member, which the analyzer checks (`E_SEMANTIC_030`), so a team cannot
route work to a persona it does not contain. A subject delegated twice is
refused (`E_SEMANTIC_029`) — subjects match case-insensitively, so `security`
and `Security` are one subject.

## See also

- [Language reference — Persona and Skill declarations](../reference/LANGUAGE.md)
- [Skills Integration Guide](../skills/SKILLS_INTEGRATION_GUIDE.md) — composing SKILL.md skills by name
- [Error codes](../reference/ERROR-CODES.md)
- [Governed execution](GOVERNED-EXECUTION.md) — what a `verify` binding does
- [Hot reload](HOT-RELOAD.md) — a composed persona swapped in place
