# PCL command reference

A **command** is an operation on a live runtime: it activates a persona,
reshapes a team, runs a workflow, reads state. It is not part of a `.pcl` file
— a file _declares_, a command _acts_, and putting the second inside the first
would make loading a file an action. A command written in a file is refused at
analysis with `E_SEMANTIC_026`.

Every command returns a result that says **what changed**:

| Mark | Meaning                                                    |
| ---- | ---------------------------------------------------------- |
| `±`  | the command changed the runtime                            |
| `=`  | the command was valid and the runtime is exactly as it was |
| `✗`  | the command was refused, with a reason and a suggestion    |

A command that changed nothing says so. That distinction is the point: silence
is how a session drifts from what its operator believes it did.

---

## The three ways to run one

```
  parseCommand(text) ──▶ CommandStatement ──▶ Runtime.execute ──▶ CommandResult
        ▲                                                │
        │                                                ▼
   pcl repl / pcl <cmd> / a host                    command:* events
```

```bash
pcl repl team.pcl                      # interactive session
pcl cmd "/persona status" --file team.pcl   # one command, then exit
pcl "/persona +Auditor" --file team.pcl     # the same, written as the command
```

```typescript
import { parseCommand } from '@pcl/sdk';

const command = parseCommand('/persona +Auditor');
if (command.ok) {
  const result = await runtime.execute(command.value);
  console.log(result.summary, result.changed);
}
```

`pcl repl` and `pcl cmd` are thin wrappers over `Runtime.execute` and have no
behaviour of their own. `pcl cmd` exits `0` when the command succeeded, `1`
when it was refused, and `2` when the line did not parse or the program did not
check — so a script branches on the exit code instead of grepping the output.

**The host decides what reaches `Runtime.execute`.** PCL never reads a command
out of a model's output, and nothing wires a provider response to it.

### Prefixes

`/persona +Auditor`, `@persona +Auditor` and `+Auditor` are the same command.
The prefix exists because a chat host strips it; PCL does not require it.

---

## Activation

| Command                         | What it does                                         |
| ------------------------------- | ---------------------------------------------------- |
| `+ID` `+ID +ID`                 | activate one or several personas (all or nothing)    |
| `-ID`                           | deactivate                                           |
| `activate ID` / `deactivate ID` | the same, spelled out                                |
| `clear`                         | deactivate every active persona                      |
| `reset`                         | unload everything                                    |
| `isolate ID`                    | focus mode: this persona active, every other one not |
| `spawn NxID`                    | N instances of one persona, each with its own memory |
| `spawn 1xID`                    | back to a single instance                            |

`+A -B` in one line is refused: the order of a chat line is not a contract, so
two commands say it plainly.

`spawn 3xAuditor` means **three participants**: the declared instance plus
`Auditor#2` and `Auditor#3`, addressable by those names. Each carries its own
memory, context, facts and statistics. The count is bounded to 10 — every
instance costs a full invocation on every message the team sends.

---

## Cognitive settings

Applied to **every active persona**. With none active, the command changes
nothing and says so.

| Command          | Values                                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------------------------- |
| `depth=1..5`     | or `shallow`, `standard`, `detailed`, `thorough`, `exhaustive`                                                        |
| `verbosity=1..5` | or `minimal`, `concise`, `normal`, `detailed`, `verbose`                                                              |
| `tone=WORD`      | formal, professional, friendly, creative, critical, balanced, concise, direct, casual, socratic, academic, analytical |
| `output=FORMAT`  | prose, markdown, json, yaml, code, table, RFC, PRD, ADR, C4, mermaid, plantuml, openapi, executive, minimal           |
| `lang=TAG`       | a BCP-47 tag: `fr`, `pt-BR`, `ja`                                                                                     |
| `context=SIZE`   | minimal (2 messages), compact (10), standard (100), full (1000)                                                       |

`lang` writes an instruction naming the language, so a tag that names no
language is refused rather than pasted into a prompt. `context` bounds
`memory.shortTerm` and applies **immediately**, not at the next message.

The window counts **messages of every kind**, not exchanges: a persona records
the incoming message, each capability request it made, each result or refusal it
got back, and the accepted answer. One exchange with two capability rounds is
six messages, so `compact` (10) holds fewer turns of a tool-using assistant than
of a plain one. A rejected answer is never recorded — a contract that refuses an
answer would otherwise see it handed back to the model on the next message.

Neither has a file spelling: a session sets them, and a declaration cannot be
silently overridden by one.

---

## Team configuration and composition

| Command                 | What it does                                                                                              |
| ----------------------- | --------------------------------------------------------------------------------------------------------- |
| `primary=ID`            | the member the team defers to under `merge: primary`                                                      |
| `merge=MODE`            | primary, consensus, majority, dissent, compare, append, debate, chain, vote, weighted, roundrobin, random |
| `weights A=2,B=1`       | influence weighting for `merge: weighted`                                                                 |
| `quorum=N/M`            | members that must answer                                                                                  |
| `conflict=A>B>C`        | resolution order, used as the tie-break by every merge that picks one answer                              |
| `topic=X`               | what a `debate` merge is about                                                                            |
| `delegate subject=ID`   | a message whose `metadata.topic` matches is answered by that member alone                                 |
| `compose [NAME =] A,B`  | form or reshape a team                                                                                    |
| `chain [NAME =] A>B>C`  | members in order, each reading the previous answer                                                        |
| `parallel [NAME =] A,B` | members concurrently, answers appended                                                                    |

`merge=parallel` is **not** accepted: `parallel` is an execution shape, not a
way of combining answers. The command sets the members and `merge: append`,
which is the merge that keeps every one of them.

A delegate must already be a member. Routing work outside the team would be an
escalation wearing the word "delegate".

With no team loaded, these refuse; with several loaded, they refuse as
ambiguous and name the teams — a guess that mutates is worse than a refusal.

---

## Team

| Command                                                          | What it does                        |
| ---------------------------------------------------------------- | ----------------------------------- |
| `team list`                                                      | loaded teams, members, merge mode   |
| `team show N`                                                    | one team in full                    |
| `team load N`                                                    | activate every member               |
| `team unload N` / `team delete N`                                | forget the team                     |
| `team create N [A, B] merge=M primary=P quorum=N/M conflict=A>B` | declare one from a command          |
| `team edit N merge=M`                                            | change what is given, keep the rest |

`create` and `edit` build the same AST node the file grammar produces, so a
team means the same thing whether it was declared or composed.

---

## Workflow

| Command                       | What it does                                         |
| ----------------------------- | ---------------------------------------------------- |
| `workflow list`               | declared workflows and the runs in progress          |
| `workflow show N` / `graph N` | the pipeline, drawn from the tree the executor walks |
| `workflow run N with "input"` | run it, awaited, and report the output               |
| `workflow pause [run]`        | hold at the next **step boundary**                   |
| `workflow resume [run]`       | let it continue                                      |
| `workflow cancel [run]`       | cancel, paused or not                                |
| `workflow status [run]`       | status, step, and whether it is held                 |
| `workflow delete N`           | forget a declaration                                 |
| `workflow export N`           | the declaration as JSON                              |
| `workflow import "path"`      | load the workflows a PCL file declares               |
| `workflow save N = A -> B`    | the same pipeline, written as a save                 |
| `workflow A -> B [as N]`      | an inline pipeline — run once, or saved under `N`    |

A pause holds the run **between** steps, never inside one: stopping
mid-invocation would leave a provider call in flight with nothing waiting for
it, and its cost paid for an answer nobody reads.

An inline pipeline is read by the real parser, not by a second dialect of `->`.

---

## State

| Command                                      | What it does                                      |
| -------------------------------------------- | ------------------------------------------------- |
| `status`                                     | personas, active, teams, workflows, spawned       |
| `snapshot save\|load\|list\|delete N`        | in-session snapshots                              |
| `session save\|load\|list\|delete N`         | a named snapshot with the moment it was taken     |
| `export "path"` / `import "path"`            | write or read a snapshot file                     |
| `convert P to yaml\|json\|markdown`          | re-emit a persona in another format               |
| `pack [name]`                                | describe the loaded program as a package manifest |
| `template persona\|team\|workflow\|verified` | a starting point that compiles as written         |

**A snapshot never restores a contract.** `verify`, `on_violation` and
`on_stream` come from the file; a snapshot that could put back a different
`verify` block would let a session edit a file. Memory, statistics and
cognitive settings are restored; teams are not (their configuration comes from
their declaration), and a workflow run is not resumable from a record of where
it was.

`export` and `import` accept a path **inside the working directory** only.

---

## Event

| Command           | What it does                                     |
| ----------------- | ------------------------------------------------ |
| `event on NAME`   | start counting occurrences of a runtime event    |
| `event off NAME`  | stop                                             |
| `event list`      | what is watched, how many seen, what was emitted |
| `event emit NAME` | place a marker in the stream (`session:marker`)  |

**A command cannot supply a handler.** Running code that arrived as text is
what ADR-001 refuses; `event on` records, a host subscribes with `Runtime.on`.
A command cannot emit a runtime event either: a forged `workflow:completed` in
an audit record would be worse than no record.

---

## Observability

| Command           | What it does                                                     |
| ----------------- | ---------------------------------------------------------------- |
| `trace on\|off`   | record the last 500 events, **content-free**                     |
| `trace`           | show what was recorded                                           |
| `audit on\|off`   | record decisions and failures, debug noise excluded              |
| `history [N]`     | commands typed, with whether each changed anything               |
| `metrics [reset]` | counters from the runtime's own state                            |
| `profile`         | heap, RSS, event-loop lag, handles, uptime                       |
| `explain P`       | a persona's configuration, and which constraints are **checked** |
| `diff A B`        | what differs between two personas                                |

`explain` separates verified constraints from prose. A sentence no verifier
decides instructs the model; it does not stop it, and the command says which
is which.

---

## Registry

Needs a registry configured by the host (`RuntimeConfig.registry`).

| Command                           | What it does                                          |
| --------------------------------- | ----------------------------------------------------- |
| `registry list`                   | artifacts                                             |
| `registry show N`                 | one artifact, by slug, id or name                     |
| `registry search "q"`             | full-text search                                      |
| `registry add "file.pcl"`         | check a file and store it as an artifact              |
| `registry remove N`               | delete                                                |
| `registry publish N`              | publish a version                                     |
| `registry install N` / `update N` | check an artifact and load it into the runtime        |
| `registry sync`                   | clear the cache; the next read comes from the backend |

`registry auth` and `registry remote` **refuse**: every backend PCL ships is
local (file, SQLite, PostgreSQL). A remote registry — a protocol, a credential
store, a rotation policy — does not exist, and a command that pretended to
authenticate against one would store a token for nothing to use.

---

## Module

| Command                        | What it does                                                 |
| ------------------------------ | ------------------------------------------------------------ |
| `module list`                  | what is loaded, by namespace                                 |
| `module import "path" [as NS]` | check and load a file, optionally namespaced                 |
| `module export N`              | a declaration                                                |
| `module create N`              | a module skeleton                                            |
| `module deps [N]`              | the program's dependency graph, and what resolves to nothing |
| `module namespace [N\|none]`   | the prefix later imports use                                 |
| `module alias A=B`             | a short name for a loaded persona                            |

An alias may not shadow a loaded persona: `+Auditor` must not mean something
other than `Auditor`.

`module deps` reports the **program** graph (teams → members, workflows → the
personas and teams they name). Package dependencies are a different graph,
resolved over the network by `pcl install`; this command makes no network call.

---

## Test

| Command                           | What it does                                       |
| --------------------------------- | -------------------------------------------------- |
| `test run "suite.json"`           | run an evaluation suite                            |
| `test report`                     | the last run, case by case                         |
| `test coverage`                   | which **loaded personas** the last suite exercised |
| `test benchmark "suite.json"`     | five runs, with the spread                         |
| `test create N`                   | a suite that loads as written                      |
| `test mock P`                     | answer a persona from a script instead of a model  |
| `test assert EXPR`                | a PCL expression, used as a check                  |
| `test watch "suite.json"` / `off` | re-run on every save                               |

`test mock` replaces the **provider**, never the contract: a mocked persona
still runs its `verify` block, so mocking cannot slip past a control.

A benchmark measures PCL — parsing, analysis, orchestration, verification —
because the provider is scripted. It is not a measure of a model.

---

## Query (PQL)

```
SELECT * FROM personas WHERE verified == true ORDER BY tokens DESC LIMIT 10
```

| Table        | Rows                                                                                                                                                                          |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `personas`   | name, active, intent, tone, depth, verbosity, output, language, context, tier, model, verified, contracts, constraints, skills, tags, messages, tokens, activations, provider |
| `teams`      | name, members, memberNames, primary, merge, quorum, topic, requests, conflicts                                                                                                |
| `workflows`  | name, declarations, running                                                                                                                                                   |
| `skills`     | name, personas, personaNames                                                                                                                                                  |
| `registries` | name, kind, entries, ids                                                                                                                                                      |

Operators: `==`, `!=`, `<`, `<=`, `>`, `>=`, `in [..]`, `matches` (substring,
case-insensitive — deliberately **not** a regular expression, because a pattern
from a command line is an unbounded amount of backtracking). Conditions chain
with `AND` and `OR`.

| Command                  | What it does                          |
| ------------------------ | ------------------------------------- |
| `query save N SELECT …`  | keep a query                          |
| `query run N`            | run a saved one                       |
| `query list`             | saved queries                         |
| `query explain SELECT …` | what it would read, before reading it |

There is no join, no sub-query and no expression evaluation, and **no query
returns more than 500 rows** whatever its `LIMIT` says. Rows carry counts, not
conversations: no prompt, no response, no memory content.

---

## Debug

| Command                       | What it does                                                 |
| ----------------------------- | ------------------------------------------------------------ |
| `debug enable\|disable`       | debugging mode; `disable` clears watches and breakpoints     |
| `debug inspect X`             | a persona, a team or a workflow                              |
| `debug stack`                 | the runs in progress, the step each is on, and what holds it |
| `debug watch EXPR`            | remember an expression and report its value                  |
| `debug unwatch N`             | drop it                                                      |
| `debug eval EXPR`             | evaluate a **PCL** expression against runtime state          |
| `debug breakpoint S`          | hold every run before the step named `S`                     |
| `debug breakpoint list`       | what is armed                                                |
| `debug breakpoint remove [S]` | disarm one, or all of them                                   |
| `debug step`                  | let every held run advance **exactly one step**              |

`debug eval` reads a PCL expression through the same strict evaluator workflow
conditions use — the one that refuses what it does not support rather than
returning `false`. No JavaScript is parsed, no function is constructed, and the
expression can read only what the runtime exposes:

```
personas.count, personas.active, personas.names, personas.tokens,
personas.messages, personas.verified
teams.count, teams.names, teams.requests
workflows.count, workflows.names, workflows.running
session.commands, session.tracing, session.auditing, session.snapshots,
session.watching
```

### What a breakpoint is, and is not

A breakpoint holds a run **before a step** — a persona, a team or a gate as the
workflow names it. It is not a source-level debugger: it cannot stop _inside_ a
step, because stopping inside means suspending a provider call already in
flight and paying for an answer nobody waits for. That is the same reason
`workflow pause` holds at boundaries.

A breakpoint on a step name no loaded workflow contains is **refused**, with the
names that exist: a breakpoint that silently never fires is indistinguishable
from a debugger that does not work.

The session reads:

```
/persona debug breakpoint Critic      # arm
/persona workflow run Review with "…" # runs, then holds before Critic
/persona debug stack                  # held by breakpoint, at which step
/persona debug eval personas.tokens   # inspect
/persona debug step                   # one step, then hold again
/persona workflow resume              # run on to the end, or the next breakpoint
```

`resume` clears single-stepping — it means "run on". `workflow cancel` releases
a held run rather than deadlocking it.

---

## Security

| Command              | What it does                                          |
| -------------------- | ----------------------------------------------------- |
| `security audit`     | which personas are governed, and which only look it   |
| `security scan [P]`  | credential patterns in what would be sent to a model  |
| `security allowlist` | the verifiers the host registered, and who binds them |

`security scan` reports by rule and location only. Printing the match would be
this command leaking the secret it was asked to find.

Two pairs refuse, and each names why:

- `security allowlist add` / `remove` — the verifier allowlist is the **host's**
  statement of what may run. A session that could extend it could grant itself
  a capability. This one refuses permanently: it is a boundary, not a gap.
- `security sign` / `verify` — signing a persona is its own decision: what is
  signed, by whom, verified when. A signature that means nothing is worse than
  none. Planned as its own phase.

`security encrypt` and `decrypt` were **removed** on 2026-09-30 rather than left
refusing. A persona carries no secret material — secrets come from the host,
never from the file, and `security scan` exists to catch any that slip in — so
encrypting one protects nothing the file system does not already protect. The
rule is implement _or_ delete; a sub-command that refuses forever is one nobody
decided about.

---

## What a command may never do

| Rule                                           | Why                                                                                                                                |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Change `verify`, `on_violation` or `on_stream` | A contract is declared in a file and altered by editing that file. A session that could edit one could quietly ungovern a persona. |
| Extend the verifier allowlist                  | That is the host's statement of what may run; extending it is capability escalation.                                               |
| Run code                                       | No handler, no `eval` of JavaScript, no shell. `debug eval` is a PCL expression.                                                   |
| Read or write outside the working directory    | A command's text may come from a chat message.                                                                                     |
| Emit a runtime event                           | A forged event in an audit record is worse than no record.                                                                         |
| Return an unbounded amount                     | Every buffer, watch list and query result has a stated ceiling.                                                                    |

---

## Session bounds

| Buffer                       | Ceiling |
| ---------------------------- | ------- |
| trace entries                | 500     |
| audit records                | 500     |
| command history              | 200     |
| watched events / expressions | 50      |
| breakpoints                  | 50      |
| aliases                      | 100     |
| saved queries                | 100     |
| query result rows            | 500     |
| spawned instances            | 10      |

Each drops its oldest entry rather than growing: a session left open for a week
must not be how the process runs out of memory.

---

## See also

- `docs/reference/LANGUAGE.md` — the declarative language
- `docs/reference/ERROR-CODES.md` — diagnostics, including `E_SEMANTIC_026`
- `docs/guides/GOVERNED-EXECUTION.md` — gates, verifiers and contracts
