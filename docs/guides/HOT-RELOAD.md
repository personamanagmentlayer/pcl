# Hot reload and persona swapping

Edit a persona file, save it, and keep the conversation. A swap replaces what the
declaration states and keeps what it does not.

```bash
pcl repl team.pcl --watch
```

```
pcl> /persona +Auditor
± activated Auditor
pcl> ... a few exchanges ...
                                    # you edit team.pcl and save
± Auditor reloaded: intent; kept depth; 6 message(s) kept
```

---

## What a swap keeps, and what it replaces

|                                                                                                                                               | Where it comes from                   |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| short-term memory, context, facts                                                                                                             | **kept** — no declaration states them |
| statistics (messages, tokens, activations)                                                                                                    | **kept**                              |
| whether the persona is active                                                                                                                 | **kept**                              |
| `intent`, `tone`, `depth`, `verbosity`, `output_format`, `tier`, `temperature`, `max_tokens`, `prompt_cache`, `skills`, `constraints`, `tags` | the **new declaration**               |
| `verify`, `on_violation`, `on_stream`, the ARAL policy                                                                                        | the **new declaration**, always       |

**The contract always comes from the new file.** A swap can add one, change one
or remove one. It is never carried over: a persona nobody can ungovern is
indistinguishable from one nobody can govern.

---

## Session settings: kept, or overridden, but always said

This is the one rule worth reading twice.

You set something by command — `/persona depth=exhaustive`. Then the file
changes. What happens depends on **whether the new file changed that same
property**:

| The new declaration…                  | Your `depth=exhaustive`       |
| ------------------------------------- | ----------------------------- |
| says the same about `depth` as before | is **kept**                   |
| now says something else about `depth` | is **overridden** by the file |

So editing a property is how you take it back from the session; editing anything
else leaves your settings alone. Without this rule a reload either undoes every
command you typed — on every single save, under a watcher — or makes editing the
file do nothing.

Both outcomes are reported, in the REPL line and in the event:

```
± Auditor reloaded: intent, tone; the file overrode tone; kept depth; 6 message(s) kept
```

Six settings are session-settable, and they are the six a command can reach:
`tone`, `depth`, `verbosity`, `output`, `lang`, `context`. Everything else in a
persona comes from the file.

---

## What is refused

A save is refused — and **nothing changes** — when:

|                                                          |                               |
| -------------------------------------------------------- | ----------------------------- |
| the file does not parse                                  | the old personas keep running |
| the file does not pass `pcl check`                       | same                          |
| a declaration binds a verifier the host never registered | same                          |
| any one declaration in the file fails                    | **none** of them is swapped   |

The last row matters: every declaration in the file swaps, or none does. A file
whose third persona is broken would otherwise leave two new personas and one old
one — a state the file never described.

The REPL says so, and says the old version is still in place:

```
✗ not reloaded (check): Team "Pair" declares quorum 3/3, which 1 member(s) cannot satisfy
```

Reformatting is **not** a change. The digest that decides whether to swap excludes
source positions, so moving a declaration down the file swaps nothing.

Hot reload **replaces**; it does not introduce. A persona the runtime never loaded
is ignored — adding one is a load (`.load` in the REPL, or
`/persona module import`).

---

## From code

```typescript
import { createRuntime } from '@pcl/sdk/runtime';
import { createHotReloader } from '@pcl/sdk/loader';

const reloader = createHotReloader({
  runtime,
  file: 'personas/team.pcl',
  onSwap: (swap) => {
    console.log(swap.persona, swap.changed, swap.preserved, swap.overridden);
  },
  onRefused: (reason) => {
    console.error(`${reason.stage}: ${reason.message}`);
  },
});

await reloader.reload(); // force one now
reloader.stop();
```

Or swap one declaration directly, without a file:

```typescript
const result = runtime.replacePersona(declaration);
if (result.ok) console.log(result.value.messagesKept);

// Would it work? Changes nothing either way.
runtime.canReplacePersona(declaration);
```

`persona:swapped` carries the whole story, so a host never has to diff two
states:

```typescript
runtime.on((event) => {
  if (event.type !== 'persona:swapped') return;
  event.from; // digest of the previous declaration, spans excluded
  event.to; // digest of the new one
  event.changed; // declared settings the file changed
  event.preserved; // session settings kept
  event.overridden; // session settings the file took back
  event.teams; // teams rebuilt because they contain this persona
  event.children; // personas rebuilt because they inherit from this one
  event.messagesKept;
  event.active;
});
```

---

## Runs and teams

**A run's cast is fixed when it starts.** A swap applies to runs started
afterwards; a workflow already in progress keeps the personas it began with. A
run whose participants change under it is not reproducible, and reproducibility
is what the workflow engine is built on.

An invocation already in flight is not aborted either. Its answer belongs to the
declaration that was in force when it started — including that declaration's
contract.

**Teams are rebuilt immediately.** A team holds a copy of each member's state, so
one containing a swapped persona would go on describing a declaration that no
longer exists. Every team containing it is rebuilt, and the swap names them.

**So are the children.** `extends` is resolved when a persona is built, and a
child keeps no reference to its parent afterwards. Swapping a parent therefore
rebuilds every persona that inherits from it — transitively, spawned copies
included — each through the same state-preserving path, so a child keeps its
memory and loses only what its parent's declaration now says differently.

Where the change is reported depends on who declares the child:

- **the same file** — the child is swapped in its own right, and its own
  `persona:swapped` says what inheriting the new parent changed (`changed`
  names it, while `from` and `to` are equal: the persona changed, its text did
  not);
- **elsewhere** — the child is named in the parent's `event.children`.

A save that would leave a child of a governed persona ungoverned is **refused,
and nothing changes**. Adding a contract to a parent is the case to know:

```
✗ not reloaded (check): Persona 'Child' does not bind contract 'secrets', which
  its parent 'Base' binds
```

A contract is never inherited (`E_SEMANTIC_033`), so each child has to bind it
too — in the same save, which works because the whole file is read and checked
before any declaration is swapped. The runtime re-checks this when it swaps, for
an AST that never went through `pcl check` (a host building one, a document
loader, a test), and `canReplacePersonas` answers the question in advance for a
batch and its descendants together.

---

## Not a command

There is no `/persona reload`. A session that could point a watcher at a path
would be a session that reads an arbitrary file, which the command language
refuses. The path comes from the host — `--watch`, or a call from your own code.

---

## See also

- `docs/reference/COMMANDS.md` — driving a live runtime
- `docs/guides/GOVERNED-EXECUTION.md` — contracts, gates and verifiers
- `docs/reference/PERSONA-FORMATS.md` — the four formats a persona is written in
