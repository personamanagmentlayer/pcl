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

### The shell command line

This page is the **session** command language: what `pcl repl` reads at its
prompt and what `pcl cmd` hands to `parseCommand`. What a shell may pass to
`pcl` itself — `pcl run`, `pcl check`, `pcl registry list`, their options and
values — is a different, smaller language with its own formal grammar:
[`src/grammar/commands.ebnf`](../../src/grammar/commands.ebnf) (ISO/IEC 14977
EBNF over arguments, not characters). `pcl <command> --help` gives the same
thing per command.

That grammar is checked against the parser (`parseArgv`, `src/cli/surface.ts`),
against every `pcl` line of this documentation and against `pcl --help`, by
`tests/grammar/commands-ebnf-conformance.test.ts`. Three rules matter for a
session line:

- An option belongs to the command it follows. One the command does not take,
  or does not know, is **refused with exit 2**, never ignored.
- In `pcl cmd …` and `pcl /persona …`, an argument that starts with one `-`
  and is not `-q` is a word of the line: `pcl cmd -Auditor --file team.pcl`
  deactivates `Auditor`. To pass a line whole, quote it:
  `pcl cmd "/persona -q"`.
- `-h` or `--help` anywhere prints help and runs nothing.

Two spellings of that command line are worth naming here, because each
avoids a collision or a silent loss:

- **`pcl registry info <id> --artifact-version <v>`** shows one version of an
  artifact. It is not `--version`: that spelling is `pcl`'s own, it stands
  alone (`pcl --version`), and after a command it is refused with a pointer
  to `--artifact-version`. The other registry query options are
  `registry list --sort name|createdAt|updatedAt|downloads|stars|views`
  `--order asc|desc`, `registry search --field name|description|tags|skills|source`
  (repeatable; without it, every field but the source), and, for a
  PostgreSQL backend, `registry init --pool-size <n>`. An option `registry
init` would not use for the chosen backend (`--db` for PostgreSQL, `--host`
  for a JSON file) is refused rather than ignored.
- **`pcl skill export <skill> --format claude-code|agentskills|pcl`** writes
  a skill in one of three formats, each with its own writer:

  | Format                  | Writes                                                                                                                                                                        | Has no spelling for                                                                                                                 |
  | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
  | `claude-code` (default) | a SKILL.md with Claude Code's frontmatter; PCL's own fields in a trailing `<!-- PCL Metadata -->` comment                                                                     | —                                                                                                                                   |
  | `agentskills`           | a SKILL.md held to the Agent Skills specification: `name`, `description`, `license`, `compatibility`, `metadata` (PCL's fields go here) and a space-delimited `allowed-tools` | `model`, `context`, `agent`, `user-invocable: false`                                                                                |
  | `pcl`                   | a `skill` declaration that `pcl check` accepts: `description`, `instructions`, `category`, `tools`, `dependencies`, `examples`                                                | version, complexity, conflicts, compatibility, author, license, `user-invocable: false`, Claude Code's settings, free-form metadata |

  What a format has no spelling for is named on stderr, never dropped in
  silence; a skill a format cannot hold at all (an invalid Agent Skills name,
  a name with no PCL identifier) is refused with exit 1. The source may be a
  SKILL.md or a `.pcl` file declaring one skill, so each format reads back
  into the others; `tests/skills/skill-formats.test.ts` holds every writer to
  a golden file and every reader to a read → write → read fixed point.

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
| `handover A -> B`               | move A's memory to B, A deactivated, B activated     |

`+A -B` in one line is refused: the order of a chat line is not a contract, so
two commands say it plainly.

A persona with identity parameters (ADR-043) runs as one instance per
variant, each named by its members — `Reviewer[language=Python,rigor=Audit]`.
A command that names it by its declared name addresses **every** variant:
`+Reviewer`, `-Reviewer` and `isolate Reviewer` activate or deactivate them
all. `spawn` is refused for it (a variant is already an instance with its own
memory). A team command — `primary=`, `weights`, `conflict=`, `delegate` —
names the member by its declared name and acts on the variant the team runs,
the one its defaults make.

`spawn 3xAuditor` means **three participants**: the declared instance plus
`Auditor#2` and `Auditor#3`, addressable by those names. Each carries its own
memory, context, facts and statistics. The count is bounded to 10 — every
instance costs a full invocation on every message the team sends.

`handover A -> B` keeps the session and changes the persona (ADR-016): A's
context and facts move to B, which keeps its own declaration — nothing
governing travels. The conversation itself does not move (decided
2026-12-07): it stays the session journal's, so an erasure of A never leaves
a copy of its words in B. The line it prints lists the rights B gains and
loses against A, and the comparisons PCL cannot decide; an escalation is
permitted and never silent. It is refused when A is locked, or when B already
holds judgements (facts/context) a transfer would discard. Statistics stay on
each persona.

**Locked personas.** A command that would change a persona the file declares
`lock` on — or a team such a persona belongs to — is refused **whole, before
it runs**, with the lock's reason: `tone=…` while it is active, `-ID`,
`clear`, `reset`, `isolate` of another persona, `spawn`, a handover away, a
snapshot or session load holding it, `import`, `test mock`, and every team
command that changes its team. A command that touches no locked persona runs
as usual; a locked persona still answers.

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
| `team handover N -> M [A=C …]`                                   | hand team N over to team M          |

`create` and `edit` build the same AST node the file grammar produces, so a
team means the same thing whether it was declared or composed.

`team handover Review -> Audit Auditor=Reviewer` maps members by name, never
by guess: a member of both teams keeps its memory, a pair written `A=C` moves
A's memory to C, a member only in `Review` is dropped and its memory discarded,
and a member only in `Audit` starts empty. Each move prints its rights delta.
Refused, with nothing changed, when a member of `Review` is locked, when a
mapping names a member that is not there or sends two onto one, or when a
member would have to discard memory it holds.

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

`explain` also lists what waits for a decision, one `approval:` line per
entry with its decider — `role("…")` as a human holding the role,
`requester` as the person driving the session, `agent(P)` as "another persona
decides: a filter, not human oversight" — and, for a persona some `agent(P)`
names, a `decides:` line saying whom it decides for and that it is pinned.
The data carries the same as `approvals` and `decidesApprovalsFor`.

For a persona with parameters (ADR-043), `explain Reviewer` shows the variant
its defaults make (or its first, when a parameter has none), and adds a
`param:` line per parameter — its enum, class (`identity`: a variant per
member; `function`: bound per call and withheld from the model), members,
default and this variant's member — a line per parameter a descendant fixed,
and a `variants:` line listing every instance. `diff` and `debug inspect`
read the same variant; `test mock` answers every variant from the script.

### Approvals and the session

No command decides an approval, and none can make an agent decider allowed:
a decision comes only from the host's approver or from the persona the file
names, never from a typed line (ADR-031 D5, ADR-038). What each entry point
provides:

| Entry point              | `role("…")`                                                                                                                                                      | `requester`                                            | `agent(P)`                                    |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------- |
| `pcl run`                | asked at the terminal, for a role you declared with `--approver-role <role>` (repeatable, self-attested)                                                         | asked at the terminal, **no `--approver-role` needed** | decided by `P`, with `--allow-agent-approval` |
| `pcl repl`, `pcl cmd`    | asked at the terminal, for a role declared with `--approver-role <role>` — in the REPL, at its own prompt, which pauses command input until the decision is made | asked at the terminal, no `--approver-role` needed     | decided by `P`, with `--allow-agent-approval` |
| a host (`createRuntime`) | its `approvals` approver                                                                                                                                         | its `approvals` approver, with `role: null`            | `allowAgentApproval: true`                    |

The terminal approver needs an interactive terminal and `PCL_AUDIT_SALT`;
without either there is none, and a program declaring an approval is refused
when it is loaded, with a note saying why. The roles are self-attested and
fixed when the session starts: nothing typed at the prompt adds one.

`--audit <dir>` (all three commands) writes the
[sealed audit log](../guides/AUDIT-LOG.md) there, created or continued: the
session's declaration — the approver's pseudonym, the roles and
`attestation: "self"` — once, before anything runs, then every decision as
`approval:decided` with its decider, role and pseudonym. A declaration that
cannot be written stops the session before anyone is asked. Without
`--audit` the session keeps no log; decisions reach the event stream only.
The details are in
[Governed execution](../guides/GOVERNED-EXECUTION.md#approvals-who-decides).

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

PQL reads the live runtime, the command session and the configured registry
with a small, **bounded** dialect of SQL. It never changes anything.

```
SELECT p.name, COUNT(*) AS teams
FROM personas p JOIN team_members m ON m.persona == p.name
WHERE p.verified == true
GROUP BY p.name HAVING teams > 1
ORDER BY teams DESC, p.name
LIMIT 10
```

A query is one line at the prompt; it is broken over several lines here for
reading. Keywords are case-insensitive, and a query may be written with or
without the `query` family word (`/persona SELECT …`, `/persona query SELECT …`).

### Statement

```
[WITH name AS (SELECT …), …]
SELECT item, …  FROM source
[[INNER | LEFT [OUTER]] JOIN source ON a.x == b.y] …
[WHERE condition]
[GROUP BY column, … ] [HAVING condition]
[ORDER BY column [ASC | DESC], …]
[LIMIT n] [OFFSET n]
```

| Part      | What it accepts                                                                                                                                        |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| item      | `*`, `alias.*`, `column`, `alias.column`, an aggregate, a window function — each optionally `AS name`                                                  |
| source    | a table or a CTE, with an optional alias: `personas p`, `personas AS p`                                                                                |
| aggregate | `COUNT(*)`, `COUNT(col)`, `SUM(col)`, `AVG(col)`, `MIN(col)`, `MAX(col)` — nulls are skipped; over no value `COUNT` is 0 and the others are null       |
| window    | `ROW_NUMBER()`, `RANK()`, `DENSE_RANK()`, or an aggregate, then `OVER ([PARTITION BY col, …] [ORDER BY col [ASC or DESC], …])`                         |
| condition | `col op literal`, `col op col`, `col [NOT] IN [..]`, `col [NOT] MATCHES "text"`, `col IS [NOT] NULL`, combined with `NOT`, `AND`, `OR` and parentheses |

An output column is named by its `AS`, else by its column name, else by its
function: `count`, `sum_tokens`, `row_number`. Two output columns with the same
name are refused — name one with `AS`. `*` over a JOIN names its columns
`alias.column`. `SUM` and `AVG` take numbers; `MIN` and `MAX` take numbers or
text.

### Conditions

Operators: `==` (or `=`), `!=` (or `<>`), `<`, `<=`, `>`, `>=`, `in [..]` (or
`in (..)`), `matches`, `IS NULL`, `IS NOT NULL`.

- **A bare word is a column, text is quoted.** `tone == "formal"` compares
  with text; `tone == formal` compares with a column named `formal`, and is
  refused because there is none. `true`, `false` and `null` are the only bare
  literals, in any case — quote them to mean the text. A list after `IN` holds
  literals only: `tone in ["formal", "friendly"]`.
- **No coercion.** A literal must have the column's type: `tokens == "3"` is
  refused, write `tokens == 3`. `<`, `>`… do not apply to booleans.
- **Strict equality.** `name == "auditor"` does not match `Auditor`. `matches`
  is the case-insensitive substring test — deliberately **not** a regular
  expression, because a pattern from a command line is an unbounded amount of
  backtracking.
- **Precedence.** `NOT` binds tighter than `AND`, which binds tighter than
  `OR`: `a AND b OR c` is `(a AND b) OR c`.
- **Missing values.** A comparison with a null value is _unknown_ and keeps no
  row — neither `language == "fr"` nor `language != "fr"` matches a persona
  with no language, and `NOT` of unknown is still unknown. Test for it with
  `IS NULL`; `== null` means the same.
- **Two columns** of the same row compare with any operator but `IN`:
  `activations > tokens`, `m.position == t.members` across a join,
  `n == top` between two aggregates in `HAVING`. Both must have the same type —
  `tokens < name` is refused (`E_TYPE_001`, naming both types) — and a missing
  value on either side makes the comparison unknown. It costs one comparison
  per row, like a literal, so it changes no bound.
- An aggregate filters groups in `HAVING`, never rows in `WHERE`. `HAVING`
  reads `GROUP BY` columns, output names and aggregates.

### Tables

| Table            | Columns                                                                                                                                                                           |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `personas`       | **name**, active, intent, tone, depth, verbosity, output, language, context, tier, model, verified, contracts, constraints, skills, tags, messages, tokens, activations, provider |
| `teams`          | **name**, members, memberNames, primary, merge, quorum, topic, requests, conflicts                                                                                                |
| `team_members`   | team, persona, position, primary, weight                                                                                                                                          |
| `workflows`      | **name**, declarations, running                                                                                                                                                   |
| `runs`           | **id**, workflow, status, paused, heldBy, step, stepName, stepStatus — the workflow runs in progress                                                                              |
| `skills`         | **name**, personas, personaNames                                                                                                                                                  |
| `persona_skills` | persona, skill, position                                                                                                                                                          |
| `persona_tags`   | persona, tag                                                                                                                                                                      |
| `registries`     | **name**, kind, entries, ids                                                                                                                                                      |
| `artifacts`      | **id**, type, name, version, author, tags, published, signed, approvals, downloads, createdAt, updatedAt — the configured registry's artefacts, never their source                |
| `trace`          | **seq**, at, type, level, message — what `trace on` recorded                                                                                                                      |
| `audit`          | **seq**, at, type, level, message — what `audit on` recorded                                                                                                                      |
| `history`        | **seq**, at, command, ok, changed — the commands of this session                                                                                                                  |

**Bold** marks the table's key: its values are unique. Rows carry counts, names
and statuses — no prompt, no response, no memory content, no artefact source.
`skills`, `tags`, `memberNames`, `personaNames` and `ids` are comma-joined for
reading; to query them, use the relation tables.

### JOIN: along declared relations only

A `JOIN` is one equality between the joined source and a source before it, and
only along a relation the schema declares:

| Child column             | Parent key       |
| ------------------------ | ---------------- |
| `team_members.team`      | `teams.name`     |
| `team_members.persona`   | `personas.name`  |
| `teams.primary`          | `personas.name`  |
| `persona_skills.persona` | `personas.name`  |
| `persona_skills.skill`   | `skills.name`    |
| `persona_tags.persona`   | `personas.name`  |
| `runs.workflow`          | `workflows.name` |

Two columns join when they stand for the same key: a child column with its
parent key, two children of the same parent (`a.skill == b.skill` across two
`persona_skills`), or a column with itself (a CTE joined back onto its table).
A CTE column keeps the relation of the column it projects. Anything else —
`personas.name == teams.name`, a computed column — is refused, and the refusal
lists the joins that exist between the two sources. `INNER` drops unmatched
rows; `LEFT` keeps them with nulls. A null key matches nothing.

### WITH: CTEs, never recursive

A CTE reads the tables and the CTEs declared **before** it. `WITH RECURSIVE` —
and a CTE that reads itself — is refused: a recursive CTE runs until a fixpoint,
so its cost cannot be known before it runs. A CTE that nothing reads is refused
too, since it would be computed for nothing, and a CTE may not take the name of
a table.

Filtering on a window goes through a CTE:

```
WITH ranked AS (SELECT team, persona,
                       ROW_NUMBER() OVER (PARTITION BY team ORDER BY persona) AS place
                FROM team_members)
SELECT team, persona FROM ranked WHERE place == 1
```

### Window functions

`ROW_NUMBER` numbers the rows of each partition in its order; `RANK` gives ties
the same rank and skips (1, 1, 3); `DENSE_RANK` does not skip (1, 1, 2). An
aggregate with `OVER` and an `ORDER BY` is a running value over the rows from
the start of the partition to the current row **and its ties**; without
`ORDER BY` it covers the whole partition. Window frames (`ROWS`, `RANGE`) are
not supported. A window function and grouping cannot share one `SELECT`:
group in a CTE, then window over it.

### Order

Without `ORDER BY`, rows come in table order: declaration order for runtime
tables, `seq` for the session logs, `id` for `artifacts`. A JOIN keeps the left
order, then the right order within a match; groups come in order of first
appearance. Every sort is stable, so ties keep that order — the same query on
the same state always answers the same rows in the same order. Text compares by
code unit, not by locale (`Zed` sorts before `alpha`). Ascending puts nulls
last, descending puts them first. `ORDER BY` names a column or an output name,
never a position.

### Bounds

| Bound                        | Value  | Above it                                                                                   |
| ---------------------------- | ------ | ------------------------------------------------------------------------------------------ |
| rows a query returns         | 500    | `LIMIT` above 500 is refused; without `LIMIT`, a result above 500 rows is refused, not cut |
| rows of any table read       | 10 000 | the query is refused                                                                       |
| rows of any step, worst case | 10 000 | the query is refused **before it is evaluated**                                            |
| CTEs per query               | 8      | refused                                                                                    |
| JOINs per `SELECT`           | 4      | refused                                                                                    |

The worst case is computed from the table sizes and the plan alone: a JOIN onto
a key (a child onto its parent) cannot add rows; a JOIN from a key onto a child
is at most the child's size; only a JOIN with no unique side — two children of
one parent — is a product, and that is where the bound refuses. `query explain`
prints every step's worst case. Page a large result with `LIMIT 500 OFFSET 500`.

### Refused, by name

Each of these is refused with the PQL spelling that does the job, never parsed
and ignored: `WITH RECURSIVE`, sub-queries (use `WITH`), `DISTINCT` (use
`GROUP BY`), `RIGHT JOIN` (swap the sides), `FULL`, `CROSS` and `NATURAL` JOIN,
`USING`, a non-equality or compound `ON`, `UNION`/`INTERSECT`/`EXCEPT`, `LIKE`
(use `matches`), `BETWEEN`, window frames, named windows, `COUNT(DISTINCT …)`,
`NULLS FIRST`/`LAST`, `ORDER BY` a position or a function (name it with `AS`),
a CTE column list, an implicit alias (write `AS`), a clause out of order.

### Commands

| Command                        | What it does                                                     |
| ------------------------------ | ---------------------------------------------------------------- |
| `SELECT …` / `WITH … SELECT …` | run a query                                                      |
| `query save N SELECT …`        | keep a query; one that does not resolve is refused when saved    |
| `query run N`                  | run a saved one                                                  |
| `query list`                   | the saved queries, in their canonical spelling                   |
| `query explain SELECT …`       | the plan and every step's worst case, before evaluating anything |
| `query explain N`              | the same, for a saved query                                      |

`query run` and `query list` take no query: one written after them is refused
rather than ignored. A session keeps at most 100 saved queries.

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

| Command              | What it does                                           |
| -------------------- | ------------------------------------------------------ |
| `security audit`     | which personas are governed, and which only look it    |
| `security scan [P]`  | credential patterns in what would be sent to a model   |
| `security allowlist` | the verifiers the host registered, and who binds them  |
| `security verify P`  | whether persona P is the one that was signed (ADR-012) |

`security scan` reports by rule and location only. Printing the match would be
this command leaking the secret it was asked to find.

Two refuse, and each names why:

- `security allowlist add` / `remove` — the verifier allowlist is the **host's**
  statement of what may run. A session that could extend it could grant itself
  a capability. This one refuses permanently: it is a boundary, not a gap.
- `security sign` — signing reads a private key, which a session deliberately
  never holds: a session that could sign could mint its own approval (ADR-012
  D8). Sign at the shell with `pcl sign <file> --signer <label> --key-ed25519
<key>`; a signature from before AST version 2 is re-signed with
  `pcl sign <file> --migrate …`
  ([migration guide](../guides/SIGNATURE-MIGRATION.md)). `security verify`
  answers here.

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
| Approve, or allow an agent to approve          | A decision comes from the host's approver or the persona the file names; a command's text may come from a chat message.            |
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
