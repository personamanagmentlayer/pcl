# Agent demo: a bounded autonomous agent

`agent.pcl` is the worked answer to "how do I design an autonomous agent with
PCL, with limits I've bounded?" It is a coding agent that may read anywhere
under a project, write only under its `out/` folder, never touch `.git`, and
run at most 10 rounds of tool calls per `send()` — enforced by the runtime on
every single capability call, independently of how many times a host calls
`send()` on it, and independently of what the model says.

## The files

| File                        | What it is                                                                                                                                    |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent.pcl`                 | the persona: capabilities, tool policy, `access { }`, `approval { }`, round bound                                                             |
| `pcl.json`                  | the project manifest the capability loader reads to find `capabilities/`                                                                      |
| `sandbox-paths.ts`          | shared by the two scripts below: rewrites `agent.pcl`'s `/srv/project...` literals to a real sandbox directory (see "Prove the frame", below) |
| `capabilities/ReadFile.ts`  | real handler, loaded and run by both scripts below: reads a file already confined by `access { }`                                             |
| `capabilities/WriteFile.ts` | real handler, loaded and run by both scripts below: writes a file, reached only after approval                                                |
| `capabilities/RunTests.ts`  | stub handler (a real project would shell out to its test runner)                                                                              |
| `prove-the-frame.ts`        | executes the persona against a **scripted** model — proves PCL's own enforcement, no API key, no network                                      |
| `live-call.ts`              | executes the persona against a **real Anthropic model** — needs an API key, costs money, asks for a real approval on your terminal            |

Both scripts load `capabilities/ReadFile.ts`, `WriteFile.ts` and `RunTests.ts`
the same way `pcl run` / `pcl repl` / `pcl serve mcp` do — through this
project's own capability loader (`openProjectCapabilities`, ADR-026 D4) — so
what a scenario proves is the frame actually holding around these files, not
around a hand-rolled stand-in that merely looks like them.

## Check and compile it

```bash
npx pcl check examples/agent-demo/agent.pcl
npx pcl gen examples/agent-demo/agent.pcl --target prompt --persona CodingAgent
```

`check` does **not** confirm that `ReadFile`, `WriteFile` and `RunTests` each
have a matching file in `capabilities/` — that is checked only at **load**
(`pcl run`, `pcl repl`, `pcl serve mcp`), which refuses to load `CodingAgent`
if any of the three has no handler, project or host. `check`'s only
capability-related diagnostic today is narrower: an **ambiguous** `fn`-style
declaration — the same name implemented more than once in the project
(`E_SEMANTIC_062`) — not a plain `capability { }` block,
like the three above, that has no file behind it at all.

## Prove the frame, offline (no API key, no cost)

```bash
npx tsx examples/agent-demo/prove-the-frame.ts
```

This runs 5 scenarios against a `ScriptedProvider` — a deterministic stand-in
that returns pre-written tool calls instead of calling a real model. It proves
that PCL's own mechanisms hold _regardless of what a model does_:

1. a `ReadFile` outside the sandbox is refused by `access { }` — the handler
   never runs;
2. a `ReadFile` inside the allowed path reaches the handler;
3. a `WriteFile` refused at the approval gate never reaches the handler — and
   the scenario also asserts that `access { }` **allowed** this exact write
   before the approval gate is what refused it, so a failure here cannot be
   an upstream access denial wearing an approval's name;
4. a `WriteFile` approved reaches the handler;
5. `max_capability_rounds: 10` is enforced at **exactly** 10, both ways: 11
   rounds of tool calls reach the handler exactly 10 times before the 11th
   fails closed naming the bound, and a script that asks for exactly 10
   rounds then answers completes without ever hitting it. Counting the calls
   and proving both directions is what tells "the bound is 10" apart from "a
   bound exists" — asserting only that an 11-round script eventually throws
   would still pass with `max_capability_rounds: 1`.

It builds and tears down its own sandbox (`.sandbox/`) next to this file, so
nothing is left behind on disk and nothing requires network access.

**Where the sandbox's path actually comes from.** `agent.pcl` declares its
`access { }` roots as `/srv/project`, `/srv/project/out` and
`/srv/project/.git` — fixed, absolute, POSIX literals (`platform: posix`
requires one starting with `/`). `fs.realpath-inside-root`, the resolver
`WriteFile`'s rule names, keeps that literal **exactly as written**
(`src/access/policy.ts`) and hands it straight to `fs.realpath()`: it must
name a real directory, or the resolver throws and every write is refused. A
literal `/srv/project` that nobody here created would make scenarios 3 and 4
pass only if some unrelated directory happens to already sit at whatever
`/srv/project` resolves to on the machine running this — which is not a
guarantee this demo may lean on. So before parsing, both scripts rewrite
those three literals (`sandbox-paths.ts`, `rewriteSandboxRoots`) to the real,
freshly created sandbox directory each run builds for itself and tears down
afterwards — **the only departure from a literal reading of `agent.pcl`**
either script makes.

## Run it against a real model

```bash
ANTHROPIC_API_KEY=sk-ant-... PCL_AUDIT_SALT=$(openssl rand -hex 16) npx tsx examples/agent-demo/live-call.ts
```

This makes a real, billed call to the Anthropic API through the project's own
SDK provider (the same one `pcl run` uses) and asks the model to fix a
deliberately buggy `add()` function. Requirements, each checked and refused
closed if missing:

- `ANTHROPIC_API_KEY` — your Anthropic key. Never pass it on the command line
  in a shared shell history; export it in your own session instead.
- `PCL_AUDIT_SALT` — at least 16 random bytes, used to pseudonymise _you_ as
  the approver (an HMAC digest, never your OS username) — the same rule
  `pcl run` enforces.
- a real, interactive terminal — the script refuses to run under a pipe or in
  CI, because there would be no human able to answer the approval prompt.

When the model asks to call `WriteFile`, the script pauses and prints:

```
⏸  Confirmation needed — you drive this run, 600s to decide
   CodingAgent wants to invoke capability WriteFile
   would run: {"capability":"WriteFile","arguments":{"path":"/.../out/index.ts","text":"..."}}
   Approve? [y/N]
```

(`path` is the sandbox's real `out/index.ts`, rewritten the same way
described above — not the literal `/srv/project/out/index.ts` written in
`agent.pcl`.)

Nothing is written until you answer `y`. This is `approval { capability
WriteFile requester }` from `agent.pcl`: the decider is whoever drives this
run, not a role lookup — so it is answered right here, by you.

It builds and tears down its own sandbox (`.sandbox-live/`) the same way
`prove-the-frame.ts` does.

## What this does and does not demonstrate

- **Does**: that the frame (`access { }`, `approval { }`,
  `max_capability_rounds`) is enforced by PCL's runtime, not by the model's
  behaviour or good intentions — true whether the model is scripted or real.
- **Does not**: decide for you how many times to call `send()` in a row, or
  what the agent should do next after one answer. That loop — "keep going
  until the tests pass", "ask the user before the next step" — is the host's
  to write, in whatever language it is written in (directly, or through
  `pcl serve http` / `pcl serve mcp`). PCL's guarantee does not depend on who
  writes that loop or how many times it runs.
- No audit log is wired into `live-call.ts` (`pcl run --audit <dir>` would add
  one): decisions here reach only the event stream printed to the console, not
  a sealed log.

## Further reading

- [Language reference](../../docs/reference/LANGUAGE.md)
- [Error codes](../../docs/reference/ERROR-CODES.md)
- [CLI commands](../../docs/reference/COMMANDS.md)
