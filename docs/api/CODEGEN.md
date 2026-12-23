# PCL Code Generator API

The code generator turns a parsed program into one of **seven** targets
(`python` added 2026-12-20, below; the other six verified against
`src/codegen/index.ts` on 2026-12-19 — `javascript` was an
alias of `typescript` until recently and is now its own dialect, emitted by
its own `generateJavaScript` function).

| Target       | `GeneratorTarget` | What it is                                                                                                                                                                                                                                                                                                                  |
| ------------ | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prompt`     | `'prompt'`        | The system prompt the runtime sends, byte for byte (see below)                                                                                                                                                                                                                                                              |
| `typescript` | `'typescript'`    | A module whose classes run through `createPersona`                                                                                                                                                                                                                                                                          |
| `javascript` | `'javascript'`    | The same module, erased to plain JS with JSDoc types — not a TypeScript alias; `tests/codegen/javascript-target.test.ts` holds it to TypeScript's own erasure, token for token                                                                                                                                              |
| `json`       | `'json'`          | The program as a JSON document, read back by the loader                                                                                                                                                                                                                                                                     |
| `yaml`       | `'yaml'`          | The program as a YAML document, read back by the loader                                                                                                                                                                                                                                                                     |
| `markdown`   | `'markdown'`      | Documentation, including teams, merge modes and debate worst cases                                                                                                                                                                                                                                                          |
| `python`     | `'python'`        | A program's **types** for a Python host (ADR-073 D5): `TypedDict` records, enums as their member names with `<Enum>Values`, one handler `Protocol` per capability (async and sync), `Capabilities`/`SyncCapabilities`, and the handles `pcl_sdk` takes. No contract, prompt or logic. Needs `{ python: { module, entry } }` |

`python` was added by ADR-073 F6. It reads the program's type surface (`src/compose/type-surface.ts`) —
the shapes the engine itself checks — and its refusals are the
`E_CODEGEN_*` codes of the [error reference](../reference/ERROR-CODES.md#code-generation-errors).

The document targets (JSON, YAML, Markdown) and what each carries are
specified in [Persona formats](../reference/PERSONA-FORMATS.md); the
constructs' effect on each target is stated per construct in the
[language reference](../reference/LANGUAGE.md).

---

## Quick start

```typescript
import {
  parse,
  generate,
  generateJSON,
  generateYAML,
  generateMarkdown,
  generateTypeScript,
  generateJavaScript,
} from '@pcl/sdk';

const parsed = parse('persona Assistant { intent: "help users" }');
if (!parsed.ok || parsed.value.errors.length > 0) {
  throw new Error('does not parse'); // result.ok alone proves nothing — value.errors is the real check
}
const program = parsed.value.program;

generateJSON(program); //       the JSON document
generateYAML(program); //       the YAML document
generateMarkdown(program); //   the documentation
generateTypeScript(program); // the TypeScript module
generateJavaScript(program); // the JavaScript module (its own dialect, not an alias)
generate(program, { target: 'prompt' }); // the system prompt, see below
```

`generate(program, { target })` dispatches to the six functions above. It is
exported from the package root, as are `generateJSON`, `generateYAML`,
`generateMarkdown`, `generateTypeScript`, `generateJavaScript`, `generatePrompt`
and `generatePromptInstances`. `collectGenerationContext` and
`framedPromptInstance` are exported from `@pcl/sdk/codegen` only.

### From the command line

```bash
pcl gen personas.pcl -t yaml -o config.yaml
pcl gen personas.pcl -t typescript -o personas.ts
pcl gen personas.pcl -t prompt --persona Assistant   # one persona's prompt, alone
pcl gen personas.pcl -t markdown -o PERSONAS.md
pcl gen personas.pcl -t python -o personas_types.py  # module personas_types
```

`-t` / `--target` takes `prompt` (the default), `typescript`, `javascript`,
`json`, `yaml`, `markdown` or `python`. `pcl gen --help` lists the options.
With `python`, the module is named after `-o` (else the source file), and a
name that is not a Python identifier is refused (`E_CODEGEN_005`).

---

## GeneratorOptions

```typescript
interface GeneratorOptions {
  target: GeneratorTarget;
  minify?: boolean; //          JSON: no indentation
  includeComments?: boolean; // default true
  includeMetadata?: boolean; // default true
  indentSize?: number; //       default 2
}
```

`generateJSON`, `generateYAML`, `generateMarkdown` and `generateTypeScript` take
`Partial<GeneratorOptions>` as their second argument and fix `target`
themselves. The prompt functions take **no options** (below).

> **Removed by ADR-045.** `GeneratorOptions.provider`, `.language`, `.maxTokens`
> and `.lineWidth`, and the `PromptProvider` type, are gone. None of them
> changed what the runtime sends; they only changed a compiled text no code
> executed.

---

## The prompt target

**The prompt target writes the system prompt the runtime sends.** Both call one
function, `buildSystemPrompt` in `src/runtime/system-prompt.ts` (ADR-045). There
is one prompt; there are no provider styles, no `--prompt-style`, and nothing a
host selects.

For `persona Assistant { intent: "help users" }` the text is exactly (no
trailing newline; `pcl gen` to a terminal adds one):

```text
You are a persona with the following intent: help users

Your communication tone should be: formal

Balance breadth and depth appropriately.

Use an appropriate level of detail.
```

The three defaults the persona did not declare (`tone: formal`, `depth:
standard`, `verbosity: normal`) are stated, because the runtime states them.
What the model never receives is not in the prompt: the persona's name,
`Inherits from`, and its tags. The Markdown target documents those.

What the text is the text _of_: the runtime that has loaded this program alone,
with no session override. Two inputs a file cannot know are not in it: a session
setting such as `/persona lang=…`, and an approval-decider designation made by a
program loaded later into the same runtime.

> **The prompt describes the PCL runtime, not any runtime.** Several sentences
> are true only when the PCL runtime executes the persona with its verifiers
> registered: "These constraints are verified automatically. An answer that
> breaks one is rejected and never reaches anyone", the tool-policy and
> credential lines ("rejected in full"), the capability bound, resource access
> and approval. Sending the compiled text to a provider directly, outside the
> runtime, keeps the words and drops the checks: the model is then told that
> something is enforced which nothing enforces. Use the compiled prompt to
> review, diff and sign off what runs, and run it through the runtime.

### API

```typescript
import {
  collectGenerationContext,
  generatePrompt,
  generatePromptInstances,
  framedPromptInstance,
  type PromptInstance,
} from '@pcl/sdk/codegen';

interface PromptInstance {
  readonly key: string; //             'Assistant', or 'Reviewer[language=Python]'
  readonly prompt: string; //          the exact text
  readonly template: string | null; // for a template: who fills the holes; else null
}

generatePromptInstances(persona, context?): PromptInstance[]
generatePrompt(persona, context?): string
framedPromptInstance(instance): string
```

`persona` is a `PersonaDeclaration`; `context` is `collectGenerationContext(program)`,
which supplies the parents and the skill fragments the persona composes. Without
it, `extends` and `requires(...)` resolve to nothing. `persona` may be taken
straight from the parsed program: the context maps it to the declaration the
runtime loads, with its `const` and template values folded (ADR-042), and
frames it with the approval duty when some `agent(…)` names it where it is
written — a module's `agent(Critic)` names `Module::Critic`, not a top-level
`Critic`.

- `generatePromptInstances` returns one entry per instance. A persona without
  identity parameters ([ADR-043](../reference/LANGUAGE.md#identity-parameters-and-variants))
  has one; with them it has one per variant, keyed `Name[param=Member,...]`. Use
  it when you need the exact text of each instance without parsing separators.
- `generatePrompt` returns the bare text when there is one plain instance.
  Otherwise it returns the instances framed with `framedPromptInstance`, joined
  by a blank line.
- `framedPromptInstance` puts an instance under a box line,
  `# Variant Reviewer[language=Python] #`, or `# Template Concierge — … #` for a
  template. The text below each box is exact; the box is not part of it.
- A template ([agent templates](../reference/LANGUAGE.md#agent-templates-slot))
  carries each slot as a typed hole `⟨customer: Name, ≤ 48 chars, ≤ 8 words⟩`
  in place of a value. The **runtime** fills it, when the host instantiates an
  agent (`runtime.instantiate(template, agent, slots)`): the value is checked
  against the slot's shape and bound, and journalled as a keyed digest
  (ADR-044). Replacing the holes by string substitution outside the runtime
  skips both — the family is for review, never a format to fill.
- A `requires(...)` fragment the program does not declare (one the host would
  register) fails closed: the call throws, naming the fragment, rather than
  returning a prompt with its sentences missing
  (`tests/codegen/compiled-prompt-is-executed.test.ts`, T5).

Passing an options object (`generatePrompt(persona, { provider: 'claude' })`)
throws a `TypeError` that names the fix: the second argument is the context, not
options.

`generate(program, { target: 'prompt' })` returns the prompt of a program with
**one** persona, and throws when there are several, naming them: a concatenation
of two system prompts is not a system prompt. Call `generatePrompt` per persona.

### Files and standard output

- `pcl gen -t prompt` with one instance writes exactly the prompt. With several
  personas it writes each under a `──────── persona X ────────` line, and several
  variants under their `#` boxes; everything between two separators is exact.
  `-o file` writes exact bytes.
- `pcl build -t prompt` writes **one file per instance** under the output
  directory: `Assistant.prompt.txt`, or `Reviewer[language=Python].prompt.txt`
  per variant, and `Concierge.template.txt` (box and family) for a template.
  Bytes are UTF-8, with no added newline. Run on 2026-12-08, a project with
  `Assistant`, a two-variant `Reviewer` and a template `Concierge` produced
  `Assistant.prompt.txt`, `Concierge.template.txt`,
  `Reviewer[language=Python].prompt.txt` and
  `Reviewer[language=TypeScript].prompt.txt`.

### A team has no system prompt

A team does not send a prompt: each member runs its own persona's. There is
no `generateTeamPrompt`. The team's members, merge mode, debate rounds,
consensus and worst case are in `generateMarkdown(program)`; a member's prompt
is `generatePromptInstances(member, context)`.

### Migration from the prompt styles (ADR-045)

| Before                                                                                                                                                                | After                                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `pcl gen -t prompt --prompt-style claude`                                                                                                                             | `pcl gen -t prompt`; `--prompt-style` exits 2 with `Unknown option --prompt-style` and the hint to drop it |
| `generatePrompt(persona, context, { provider })`                                                                                                                      | `generatePrompt(persona, context)`                                                                         |
| several variants parsed out of one string                                                                                                                             | `generatePromptInstances(persona, context)`                                                                |
| `generateTeamPrompt(team, context)`                                                                                                                                   | `generateMarkdown(program)` for the team, `generatePromptInstances` per member                             |
| `getLocalizations`, `PromptLocalizations`, `PromptLanguage`, `estimateTokenCount`, `countTokensBySection`, `optimizePromptLength`, `TokenCounterConfig`, `TokenCount` | removed, no replacement                                                                                    |

A compiled prompt you pinned in CI changes once: regenerate it. The text the
runtime sends did not change (it is pinned by
`tests/runtime/system-prompt-golden.test.ts`), so provider prompt caches and
recorded digests stay valid.

---

## The document and code targets

Each is a function of the program, with the options above. Their output is
specified elsewhere; this page does not repeat it.

```typescript
generateJSON(program, { minify: false });
generateYAML(program);
generateMarkdown(program);
generateTypeScript(program);
```

For `persona Assistant { intent: "help users" }`, run on 2026-12-08:

```json
{
  "$schema": "https://pcl-lang.org/schema/v1.json",
  "version": "1.0.0",
  "personas": {
    "Assistant": {
      "intent": "help users"
    }
  }
}
```

```yaml
# Generated by PCL Compiler
# https://pcl-lang.org

version: '1.0.0'
$schema: 'https://pcl-lang.org/schema/v1.yaml'

personas:
  Assistant:
    intent: help users
```

JSON and YAML are read back by the loader, and the round trip is a tested
invariant (`tests/codegen/document-fixed-point.test.ts`). The TypeScript target
emits `AssistantConfig` and an `AssistantPersona` class built on
`createPersona` from `@pcl/sdk/runtime`. The JavaScript target
(`generateJavaScript`) is the same module with its types erased.

### A generated persona runs on the provider you give it

The class and its factory take the provider the persona sends to, and hand it
to `createPersona` as its fourth argument:

- A persona that declares where it runs (`provider:` or `providers { }`)
  **requires** it: `createRemote()` without an argument does not compile.
- A persona that declares none takes it as an **optional** parameter:
  `createAssistant(myProvider)`, or `new AssistantPersona(myProvider)`. Without
  it, the instance still remembers, is configured and reports its state, but
  its first `process()` is refused with a `WorkflowConfigurationError` — never
  answered with a placeholder. That refusal names `createPersona()`'s fourth
  argument: this parameter is what the generated class passes there.
- A persona with identity parameters takes it after its arguments:
  `createReviewer({ rigor: 'Audit' }, myProvider)`.

```typescript
import { createAssistant } from './assistant.js'; // pcl gen … --target typescript

const assistant = createAssistant(myProvider); // your AIProvider
const answer = await assistant.process('Help me organize');
```

### A generated workflow runs in your runtime

For each `workflow W`, the TypeScript and JavaScript targets emit
`WWorkflowConfig`, a `WWorkflow` class and `createWWorkflow(runtime)`. The
workflow does not carry an executor of its own: `execute(input, options?)`
loads the program the module was compiled from into the runtime you pass, and
calls `runtime.runWorkflow('W', input, options)`, the same executor `pcl run`
uses. Steps, feedback loops, gates, `retry`/`timeout`/`fallback`/`on_failure`,
input and output checks all behave as they do under `pcl run`.

```typescript
import { createRuntime } from '@pcl/sdk/runtime';
import { createPipelineWorkflow } from './pipeline.js'; // pcl gen … --target typescript

const runtime = createRuntime();
runtime.setDefaultProvider(myProvider); // or setPersonaProvider(name, provider)

const pipeline = createPipelineWorkflow(runtime);
const answer = await pipeline.execute('the question'); // the last step's answer
pipeline.getStatus(); // { status: 'completed', currentStep: 3, totalSteps: 3, result, error }
```

What the module relies on:

- **The runtime is yours.** The constructor refuses anything that is not a
  runtime (`TypeError`). Providers, capability handlers (`fn` and
  `capability`), verifiers, the approvals decider and the audit log are
  configured on that runtime by your code, as for any host. When one is
  missing, the runtime refuses at load or at the step, and `execute` throws
  that refusal.
- **The program is loaded once per runtime.** Each runtime gets its own copy.
  Do not also load the same file into that runtime yourself: a second load is a
  reload, and a locked persona refuses it.
- **Failures throw.** A refused input, a failed step or a cancelled run (the
  `signal` in `options`) rejects the promise. The workflow is then `failed`, and
  `getStatus().error` holds the message. No result is returned in its place.
- **One run at a time per instance.** Calling `execute` while the instance is
  still running throws. Create another instance for a concurrent run.
- **`currentStep`** follows the run's own `workflow:step` events.
  **`totalSteps`** is the number of steps in the `steps:` expression as written.
  A loop can run more steps than that.
- **The embedded program is an AST of the SDK version that generated it.**
  Regenerate the module when you upgrade `@pcl/sdk`. The program is checked
  when it is generated: a value JSON cannot carry stops the generation with
  an error, and is never silently changed. File paths are removed from it.

`tests/codegen/generated-workflow-execution.test.ts` runs both dialects
against the real runtime with a scripted provider. It also type-checks the
TypeScript module against the SDK's own types.

---

## See also

- [Persona formats](../reference/PERSONA-FORMATS.md)
- [Parser API](./PARSER.md), [Semantic Analyzer API](./SEMANTIC.md)
- [Multi-language integration](../guides/MULTI-LANGUAGE.md)
- [Getting started](../guides/GETTING-STARTED.md)
