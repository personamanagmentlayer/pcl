# PCL Quick Start

**A working PCL file, checked and executed, in about five minutes.**

Every command and every snippet on this page was run against this version of
PCL. Where a step needs a provider key, it says so.

---

## What PCL is

PCL (Persona Control Language) is a declarative configuration language for AI
personas and the workflows that orchestrate them. A `.pcl` file says _what_ the
personas are and _how_ the work flows between them; the compiler validates it
and the runtime executes it against a provider.

It is not a general-purpose language: there are no variables to assign, no
imperative control flow, and nothing is evaluated at runtime that was not in the
file at compile time. Computation is not forbidden, it just lives outside the
file: see [The language boundary](reference/LANGUAGE.md#the-language-boundary).

---

## Install

The package is not on npm yet: clone the repository and build it.

```bash
git clone https://github.com/personamanagmentlayer/pcl.git
cd pcl
npm install
npm run build
```

**Requirements:** Node.js `^22.13.0 || >=24.0.0`. Older majors and odd-numbered
releases are not supported.

Check the install:

```bash
node dist/cli/index.js --version
```

Then run `npm link` so `pcl` resolves on your `PATH` from this checkout — the
rest of this page uses the bare `pcl` command. For editor and shell setup,
see [Installation](INSTALLATION.md).

---

## 1. Write a file

`assistant.pcl`:

```pcl
persona Helper {
  intent: "Answer a question in one short paragraph"
  tone: direct
  skills {
    "general knowledge"
    "problem solving"
  }
}

persona Critic {
  intent: "Point out what the answer got wrong or left out"
  tone: challenging
}

workflow Answer {
  steps: Helper -> Critic
  timeout: 2m
}
```

Three things to notice:

- `skills { ... }` is a block, not a list assignment.
- `->` is the pipeline operator: the output of `Helper` is the input of `Critic`.
- `2m` carries its unit. A duration without one is a compile error, because a
  bare number would silently mean something.

---

## 2. Check it

```bash
pcl check assistant.pcl
```

```
✓ Check passed: assistant.pcl
```

`check` runs the lexer, the parser and semantic analysis. Errors carry a code, a
span and a suggested fix:

```
error[E_SEMANTIC_022]: 'break' has no meaning in a workflow: PCL workflows are
declarative and have no imperative loop control
 --> assistant.pcl:6:26
  |
6 |   steps: loop (Helper -> break) times 3
  |                          ^^^^^
  |
  = help: State the exit condition instead: 'loop Body until <condition>' …
```

Every code is listed in [reference/ERROR-CODES.md](./reference/ERROR-CODES.md).

---

## 3. Run it without a provider

The evaluation harness runs a workflow against scripted responses: deterministic,
offline, no API key, no cost. It is the fastest way to see a workflow execute and
the right place to keep regression cases.

```bash
pcl eval examples/eval/suite.json
```

```
✓ checks pass on the first attempt — completed, 4 invocation(s), 264 tokens (48 cached), $0.000727
✓ a failing test is diagnosed and fixed within the escalation bound — completed, 5 invocation(s), 428 tokens (48 cached), $0.00163
✓ persistent test failures stop the workflow — failed, 3 invocation(s), 563 tokens (0 cached), $0.002935
✓ an empty request is skipped without any model call — skipped, 0 invocation(s), 0 tokens (0 cached), $0
4/4 passed — 12 invocations, 1255 tokens, cost $0.005292
```

`pcl eval` exits non-zero if any case fails, and `--json` prints the full report.
Output recorded on 2026-12-20; the token and cost figures come from the
suite's scripted responses, so they change when the suite does.

---

## 4. Run it against a real provider

```bash
export ANTHROPIC_API_KEY=...            # or OPENAI_API_KEY
pcl run assistant.pcl --input "How do I learn TypeScript?"
```

There is no key flag: credentials are read only from the environment, never
from an argument or a file. Left unset, `--provider` is detected as
`anthropic` or `openai` from whichever of `ANTHROPIC_API_KEY` /
`OPENAI_API_KEY` is set — those are the only two types ever auto-detected.
Naming any other type (`gemini`, `mistral`, `deepseek`, `groq`, `cohere`,
`azure`, `bedrock`, `ollama`) requires `--provider`, and each reads its own
environment variables — see
[COMMANDS.md](reference/COMMANDS.md) for the full list.

Useful flags:

| Flag                                      | What it does                                                                                                                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--workflow <name>`                       | Required when the file declares more than one workflow                                                                                                                                |
| `--input-file <path>`                     | Read the input from a file instead of the command line                                                                                                                                |
| `--provider <type>`                       | One of 10 types (ADR-051); defaults to `anthropic`/`openai`, whichever key is set                                                                                                     |
| `--tier <tier>=<model>`                   | Map a persona tier to a model, repeatable                                                                                                                                             |
| `--verifiers <id>=builtin[:args]\|<path>` | A verifier `gate(...)`/`verify { }` binds by id, repeatable: a builtin (`output.no-secrets`, `output.tool-allowlist`) with no file, or a JSON file of `process`/`container` verifiers |
| `--json`                                  | Machine-readable result                                                                                                                                                               |

Exit codes: `0` done, `1` the workflow failed, `2` usage or configuration, `130`
cancelled.

---

## 5. Run it from TypeScript

Loading a file is three explicit steps — parse, analyse, load — so a failure at
each stage is yours to handle rather than hidden inside a helper:

```typescript
import { readFile } from 'node:fs/promises';
import { parse } from '@pcl/sdk/parser';
import { analyze } from '@pcl/sdk/semantic';
import { createRuntime } from '@pcl/sdk/runtime';

const source = await readFile('./assistant.pcl', 'utf8');

const parsed = parse(source);
if (!parsed.ok || parsed.value.errors.length > 0) {
  throw new Error('assistant.pcl does not parse');
}

const analysis = analyze(parsed.value.program);
if (!analysis.ok || analysis.value.errors.length > 0) {
  throw new Error('assistant.pcl does not type check');
}

const runtime = createRuntime();
runtime.setDefaultProvider(provider); // any AIProvider
runtime.load(parsed.value.program);

const result = await runtime.runWorkflow(
  'Answer',
  'How do I learn TypeScript?'
);

console.log(result.ok ? result.value : result.error.message);
```

> **`parse` and `analyze` return `ok: true` even when the file is invalid.**
> The diagnostics are in `value.errors`; `ok: false` means the call itself could
> not run. Checking `result.ok` alone silently accepts a broken file.

To talk to one persona instead of running a workflow, activate it first:

```typescript
runtime.activate('Helper');
const answer = await runtime.send('Helper', 'One sentence, please.');
```

For a provider you can run in tests, use the scripted one:

```typescript
import { ScriptedProvider } from '@pcl/sdk/eval';

runtime.setDefaultProvider(
  new ScriptedProvider({
    script: {
      Helper: [{ content: 'Read the handbook, then write one small program.' }],
      Critic: [{ content: 'It does not say which handbook.' }],
    },
  })
);
```

Same responses on every run, no network, no cost — the basis of `pcl eval`.

---

## 6. Explore it in the REPL

```bash
pcl repl assistant.pcl
```

A line starting with `/` is a command on the live runtime; anything else is PCL
source, checked and loaded into the session:

```
PCL session. 2 persona(s) loaded. ".help" for help, ".exit" to leave.
pcl> /persona explain Helper
= Helper — Answer a question in one short paragraph
  active:      false
  tone/depth:  direct / standard, verbosity normal
  output:      prose
  context:     standard, 0 message(s) held
  model:       (provider default)
  verified:    (nothing — this persona has no contract)
  on violation: fail
  sees:        its own exchanges
pcl> persona Quick { intent: "Answer briefly" }
✓ loaded
pcl> let x = "a"
✗ 'let' declares a reassignable variable, and PCL holds no state: a declaration reads a name fixed at compile time, never one that changes
```

The last line is the [language boundary](reference/LANGUAGE.md#the-language-boundary)
at work: a session holds declarations, not variables. `/persona help` lists the
command families; the [command reference](reference/COMMANDS.md) documents
them. Transcript recorded on 2026-12-20 against the build of this checkout.

---

## Core concepts

### Persona

A persona is the unit of behaviour: intent, tone, skills, constraints, and the
model class it wants.

```pcl
persona Reviewer {
  intent: "Review a patch for correctness and security"
  tone: rigorous
  tier: deep
  constraints {
    "quote the line you are objecting to"
  }
}
```

`tier` is `fast`, `balanced` or `deep` — a class, not a model name. The host maps
tiers to models (`--tier deep=claude-opus-5`), so a file is not tied to one
provider's catalogue.

### Team

A team answers as a group, and `merge` says how the answers become one.

```pcl
team Desk {
  members: [Writer, Editor]
  merge: consensus
}
```

### Workflow

A workflow composes personas and teams:

```pcl
workflow Release {
  gates { tests: "typescript.test" }

  retry: { count: 2, delay: 1s, backoff: exponential }
  on_failure: escalate(Debugger, 2)
  timeout: 30m
  when: !isEmpty(input)

  steps: Developer -> gate(tests) -> Reviewer
}
```

| Operator     | Meaning                                                       |
| ------------ | ------------------------------------------------------------- |
| `A -> B`     | Sequence: `B` receives `A`'s output                           |
| `A \|\| B`   | Parallel: both run on the same input                          |
| `A \| B`     | Choice: the first branch to finish without error wins         |
| `A ~> B`     | Async pipe: `B` runs in the background                        |
| `A <->(N) B` | Feedback loop, at most `N` rounds — the bound is mandatory    |
| `A >>> B`    | Accumulate: every step runs on the same input, results listed |
| `A :: B`     | Compose two workflows, personas or teams                      |
| `loop A ...` | `times N`, `while c`, `until c`, `for x in xs`                |
| `gate(name)` | An objective check that must pass                             |

Every iterative construct carries a bound, so the worst case number of model
calls is known before the run starts. `A <-> B` without `(N)` is E_SEMANTIC_011.
Parenthesise a composition between two bare names — `A :: (B)` — since `A :: B`
reads as a qualified name.

A `gate` is verified by code, not by a model: a process or a container runs the
check and the run stops if it fails. See
[guides/GOVERNED-EXECUTION.md](./guides/GOVERNED-EXECUTION.md).

---

## CLI reference

| Command                                            | What it does                                                                         |
| -------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `pcl check <file>`                                 | Lex, parse and analyse; `--strict` fails on warnings                                 |
| `pcl fmt <file>`                                   | Format to the standard style                                                         |
| `pcl stamp <file> [--persona <name>] [--date <d>]` | Write a persona's `meta { modified }` — today in UTC, or `--date`                    |
| `pcl parse <file>`                                 | Print the AST                                                                        |
| `pcl lex <file>`                                   | Print the tokens                                                                     |
| `pcl gen <file>`                                   | Generate `--target prompt`, `typescript`, `javascript`, `json`, `yaml` or `markdown` |
| `pcl gen <file> --target prompt --persona <name>`  | The compiled prompt of one persona, alone                                            |
| `pcl run <file>`                                   | Execute a workflow with a provider from the environment                              |
| `pcl eval <suite.json>`                            | Run an offline evaluation suite                                                      |
| `pcl repl`                                         | Interactive session                                                                  |
| `pcl init`                                         | Start a project (`pcl.json`)                                                         |
| `pcl build`                                        | Build the project per `pcl.json`                                                     |

`--target prompt` emits **every** persona the file declares, each under a
`──────── persona <name> ────────` header, with the note on stderr so a
redirected prompt stays clean. `--persona <name>` emits that one persona
verbatim — no header, nothing added — which is the form to pipe into a provider.
The prompt resolves `extends` and `requires(...)`: what it prints includes the
inherited properties and the required fragments' instructions and verified
constraints. It is the system prompt the runtime sends, byte for byte (ADR-045):
the same function builds both, and there is no prompt style to choose
(`--prompt-style` exits 2). A persona with identity parameters prints one
section per variant under a `# Variant Name[param=Member] #` box; the text below
each box is exact.

`pcl help` lists the registry and skill commands too.

---

## Troubleshooting

**`Duration '30' has no unit`** — write `30s`, `30m`, `500ms`. A bare number is
refused because the runtime options of the same name count milliseconds while
the language used to assume seconds.

**`Unknown gate 'x'` (E_SEMANTIC_016)** — every `gate(x)` needs an entry in the
workflow's `gates { }` block, and the verifier it names must be registered on the
runtime before the run starts.

**`No model selected for provider`** — the persona asked for a tier nothing maps
to. Pass `--tier deep=<model>`, or give the adapter a `defaultModel`.

**A workflow that never ends** — it cannot: `loop` and `<->` are bounded at
compile time, and an unbounded one is E_SEMANTIC_011.

---

## Where to go next

- [Getting Started: Writing Personas](./guides/GETTING-STARTED.md) — the next step: what goes into a persona, building on one, reading errors
- [Core Concepts](./CORE_CONCEPTS.md) — teams, workflows, skills, routing, state
- [guides/GOVERNED-EXECUTION.md](./guides/GOVERNED-EXECUTION.md) — gates, verifiers, retry, escalation, transactions
- [guides/EVENT-SYSTEM.md](./guides/EVENT-SYSTEM.md) — observing a run
- [reference/LANGUAGE.md](./reference/LANGUAGE.md) — the full language
- [reference/ERROR-CODES.md](./reference/ERROR-CODES.md) — every diagnostic
- [Providers Guide](./providers/README.md) — the 10 supported providers and their environment variables
- [guides/EDITORS.md](./guides/EDITORS.md) — editor support for every editor, through `pcl-lsp`
- [`examples/`](../examples/README.md) — every `.pcl` file there is checked by
  `tests/examples/examples-compile.test.ts`, whose list of exceptions is
  empty, so each compiles against this version.

Issues and questions: <https://github.com/personamanagmentlayer/pcl/issues>.
