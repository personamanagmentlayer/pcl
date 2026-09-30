# Composition: sharing a persona's governed parts

PCL has no inheritance. A persona shares what it has in common with another by
**composing a fragment**:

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
  skills: ["threat modelling"]
}
```

`Auditor` is now under the constraint `Careful` declares, bound to the verifier
`Careful` names, and its system prompt carries `Careful`'s instructions —
attributed, so a reader can go and read the fragment:

```
From the Careful skill: State what you verified, and how.
```

## Why not `extends`

`extends` and `implements` are refused at parse, and the error names
`requires(...)`.

Inheritance has to answer one question: does a child inherit the parent's
`verify` block? Both answers are bad. If it does, a persona is governed by
checks written in a file it does not mention, and the reader of `persona Child`
cannot see what constrains it. If it does not, `extends` becomes a way to
inherit the appearance of a governed persona without its checks — governance
that can be laundered by subclassing.

Composition asks the same question and answers it once: a fragment can **add** a
check and can never remove or replace one. See
`.roadmap/decisions/ADR-009-composition.md` for the full decision record.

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
`tools: ["web.search"]` cannot be composed into a persona whose ARAL tool policy
denies that tool or omits it from an allowlist. Otherwise `requires(...)` would
be a way to grant a capability the persona's own manifest refuses.

## Reading a composed persona

```
/persona explain Auditor
```

```
Auditor — Audit a change
  verified:    honest → output.no-unsourced-numbers [from Careful]
  composed of: Careful
  instructions from fragments:
    · Careful: State what you verified, and how.
  constraints that are checked:
    ✓ Never state a number you did not check (honest) [from Careful]
```

Everything a fragment contributed is marked `[from …]`. A control whose origin
is not printed is one the persona declared itself.

## Fragments the host supplies

A host can hand the runtime fragments it resolved elsewhere — from a registry,
or from files on disk:

```ts
const runtime = createRuntime({
  verifiers,
  skills: new Map([['Careful', fragment]]),
});
```

The runtime does no I/O to obtain a fragment, for the same reason it does not
open a verifier registry of its own: persona construction is synchronous and
deliberately free of file access. A program-declared `skill` shadows a host
fragment of the same name — never the reverse, so a registry cannot change what
a file says a persona is bound by.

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
- [Error codes](../reference/ERROR-CODES.md)
- [Governed execution](GOVERNED-EXECUTION.md) — what a `verify` binding does
- [Hot reload](HOT-RELOAD.md) — a composed persona swapped in place
