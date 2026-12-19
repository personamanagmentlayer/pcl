# How to Use PCL - Complete Guide

## Understanding PCL Commands

### ❌ Common Mistake: `npm run dev`

**DO NOT USE `npm run dev` for interactive usage!**

The `dev` command is a **watch mode** for development (`tsx watch
src/cli/index.ts`): run with no arguments, it prints the CLI's own help
banner once `tsx` finishes compiling (10-20 seconds on a cold start), and
then **stays running**, restarting the CLI whenever a source file changes. It
is not a persistent REPL, and it does not exit on its own — stop it with
Ctrl-C.

```bash
# ❌ Wrong - prints the CLI help once, then sits in watch mode until you stop it
npm run dev
```

### ✅ Correct Ways to Use PCL

---

## Option 1: Interactive REPL (Best for Learning)

The REPL (Read-Eval-Print Loop) is an interactive shell for trying PCL code:

```bash
npm run repl
```

**What you can do in the REPL** (real transcript, `npx tsx src/cli/index.ts
repl`):

```
PCL session. 0 persona(s) loaded. ".help" for help, ".exit" to leave.
pcl> persona Helper { name: "Assistant" }
✓ loaded
pcl> persona A { name: "A" } persona B { name: "B" } persona C { name: "C" } team Reviewers { members: [A, B, C] }
✓ loaded
pcl> .exit
Goodbye.
```

Each line you type is parsed and loaded as its own complete unit: a `team`
that names members declared on an earlier line fails with "Unknown persona"
(the runtime never remembers a member across separate inputs) — declare every
member the same line as the team, or `.load` a whole file instead of typing
declarations one at a time.

`.help` lists every session command, including `.load`, `.provider <name>
<type>` (register a named provider from its environment) and the `/persona
...` command families (`/persona workflow`, `/persona observability`,
`/persona team`, and more — `.help` for the full list). This is a real
session, not a syntax-only checker: once a provider is registered and a
workflow exists, `/persona workflow run <name> with "<message>"` actually
invokes the provider and returns its answer — there is no direct "send a
message to this persona" command; a workflow (even a one-persona pipeline,
`/persona workflow <PersonaName> as <WorkflowName>`) is what runs it.

---

## Option 2: Parse PCL Files

Parse and validate PCL syntax:

```bash
# Parse a single file
npm run parse examples/personas/simple-assistant.pcl
```

There is no `npm run lex` script. To tokenize a file, call the CLI's `lex`
subcommand directly:

```bash
npx tsx src/cli/index.ts lex examples/personas/simple-assistant.pcl
```

**Output:** `parse` shows the Abstract Syntax Tree (AST); `lex` shows the
token stream.

---

## Option 3: Type Check & Validate

Validate semantics and types:

```bash
npm run check examples/personas/simple-assistant.pcl

# With strict mode
npm run check examples/personas/simple-assistant.pcl -- --strict
```

**Output:** Reports type errors, undefined references, and semantic issues.

---

## Option 4: Generate Code

Compile PCL to different target formats. `npm run gen` passes its own
arguments to npm before `--`; anything after `--` goes to `pcl gen` itself:

```bash
# Generate system prompt
npm run gen examples/personas/simple-assistant.pcl -- --target prompt

# Generate TypeScript
npm run gen examples/personas/simple-assistant.pcl -- --target typescript

# Generate JSON config
npm run gen examples/personas/simple-assistant.pcl -- --target json

# Generate Markdown documentation
npm run gen examples/personas/simple-assistant.pcl -- --target markdown

# Save to file
npm run gen examples/personas/simple-assistant.pcl -- --target typescript -o output.ts
```

**Targets:**

- `prompt` - System prompt text for LLMs
- `typescript` - TypeScript SDK code
- `json` - JSON configuration
- `markdown` - Documentation

---

## Option 5: Run PCL Files (Runtime Execution)

There is no `npm run run` script, and `pcl run` does not execute "a persona"
in general — it runs **one declared `workflow`** from a file, with a
provider built from the environment. `examples/personas/devops-sre-engineer.pcl`
declares `workflow ProductionChange { }`:

```bash
npx tsx src/cli/index.ts run examples/personas/devops-sre-engineer.pcl \
  --workflow ProductionChange --provider anthropic --input "Review the deploy plan"
```

With `ANTHROPIC_API_KEY` set, this reaches the real provider call (this file
also needs `--verifiers` for its bound contracts, and declares a capability
the CLI cannot register a handler for — see `examples/personas/README.md`).

There is no `pcl cmd`/`/persona` command that sends one message to a persona
directly, without a workflow. The closest thing in a session is to build a
one-persona pipeline and run it: `/persona workflow <PersonaName> as <Name>`,
then `/persona workflow run <Name> with "<message>"` — the REPL's `.provider`
registers the credential first (see Option 1).

**Note:** Requires environment variables for AI providers (`ANTHROPIC_API_KEY`,
`OPENAI_API_KEY`, etc.) — credentials are read only from the environment,
never from arguments.

---

## Option 6: Format PCL Files

`pcl fmt` rewrites the file **in place** by default — it is not a
stdout-by-default formatter. To see the result without touching the original,
write to a copy or use `-o`:

```bash
# Format in place (modifies the file you point it at)
npx tsx src/cli/index.ts fmt my-file.pcl

# Format and write elsewhere, leaving the original untouched
npx tsx src/cli/index.ts fmt my-file.pcl -o formatted.pcl
```

Do not run `fmt` directly on a tracked example you don't intend to change —
copy it first if you just want to see the formatter's output.

---

## Option 7: HTTP Server (Production Ready)

Start the PCL registry HTTP server (stores are in memory: users, artifacts and versions vanish when it stops):

```bash
# Start the server (binds 127.0.0.1:3000; set JWT_SECRET, or NODE_ENV=development to relax that)
pcl serve http

# Custom port
pcl serve http --port 8080
```

If `pcl` is not on your `PATH` (a fresh clone, no `npm link`), run it through
npm or tsx instead: `npm run build && npm run start -- serve http`, or
`npx tsx src/cli/index.ts serve http`.

Then use the API:

```bash
# List published artifacts (anonymous read)
curl http://localhost:3000/api/v1/artifacts

# API documentation: http://localhost:3000/docs
```

---

## Option 8: Use the Node.js SDK

Use PCL in your TypeScript/JavaScript projects. There is no generic
`PersonaInstance` or `MemoryManager` constructor to import — load a parsed
program into the runtime, `activate` the persona by name, and `send` it a
message; `process()` takes and returns a plain string on the class `pcl gen`
generates, and the runtime's `send()` on a `Response`/`Result` wrapper:

```typescript
import { parse } from '@pcl/sdk/parser';
import { createRuntime, AnthropicProvider } from '@pcl/sdk';
import { readFileSync } from 'node:fs';

const source = readFileSync('examples/personas/simple-assistant.pcl', 'utf-8');
const parsed = parse(source);
if (!parsed.ok) throw new Error('parse failed');

const runtime = createRuntime({
  providers: new Map([
    [
      'claude',
      new AnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY! }),
    ],
  ]),
});
runtime.load(parsed.value.program);

const activated = runtime.activate('SimpleAssistant');
if (!activated.ok) throw activated.error;

const response = await runtime.send('SimpleAssistant', 'What is TypeScript?');
if (!response.ok) throw response.error;
console.log(response.value.content);
```

See `examples/GETTING_STARTED.md` for the generated-code path
(`createMyAssistant(provider)`) and for memory, provider-registry, health and
cost-tracking usage.

---

## Option 9: Registry Commands

Manage PCL artifacts (personas, skills, workflows). As with `npm run gen`,
any flag passed to an `npm run start ...` command needs `--` before it, or
npm intercepts it as its own CLI option (`-o` becomes npm's `--o`, `-f`
becomes npm's `--force`, and so on) and never forwards it to `pcl`.

The registry must be initialized before any other registry command —
`--backend` is required and names one of `memory`, `json-file`, `sqlite` or
`postgres`:

```bash
# Initialize registry
npm run start registry init -- --backend json-file
```

`sqlite` and `postgres` are optional peer dependencies
(`better-sqlite3`, `pg`): `registry init --backend sqlite` connects
successfully only once you `npm install better-sqlite3` — without it, init
fails explicitly ("needs the package 'better-sqlite3' ... not installed"),
rather than silently falling back to another backend.

```bash
# Create artifact from PCL file (uses the registry's default backend)
npm run start registry create examples/personas/simple-assistant.pcl

# Search registry
npm run start registry search "assistant"

# List all artifacts
npm run start registry list

# Get artifact info — the slug drops punctuation and lowercases the name,
# so "simple-assistant.pcl" (persona SimpleAssistant) publishes as the slug
# "simpleassistant", not "simple-assistant"
npm run start registry info simpleassistant

# Publish artifact
npm run start registry publish simpleassistant
```

`registry create` reads the slug, version, author and license from a
persona's `metadata: { }` block when it has one (a flat top-level field of
the same name, e.g. a bare `name:`, wins over the block if both are present);
without a `metadata` block, those fields stay at their defaults (anonymous
author, no license).

---

## Option 10: Skill Commands

Work with reusable skill modules. Skill files move between two formats —
`SKILL.md` (Claude Code / Agent Skills) and `.pcl` — and each subcommand only
accepts the format its name describes:

```bash
# Import a SKILL.md, writing a new SKILL.md under -o (never a .pcl)
npm run start skill import ~/.claude/skills/python-expert/SKILL.md -- -o ./skills/

# Convert that SKILL.md to a .pcl file
npm run start skill export ./skills/python-expert/SKILL.md -- -f pcl -o ./skills/python-expert.pcl

# Export a .pcl skill back to SKILL.md format — the only skill subcommand
# that accepts a .pcl source
npm run start skill export ./skills/python-expert.pcl -- --format claude-code

# Validate and lint operate on SKILL.md, not .pcl — pointing them at a .pcl
# file is refused ("Unsupported skill format", "missing YAML frontmatter")
npm run start skill validate ./skills/python-expert/SKILL.md -- --spec agentskills
npm run start skill lint ./skills/python-expert/SKILL.md

# List all skills
npm run start skill list

# Get skill info
npm run start skill info python-expert

# Interactive skill wizard
npm run start skill wizard
```

---

## Option 11: Try the Memory and Context Primitives Demo

Test PCL's memory, prioritization, deduplication, threading and
knowledge-sharing primitives, composed directly (ADR-020 D7, D8):

```bash
npx tsx examples/memory-demo.ts
```

**Demonstrates:**

- Long-term memory (`MemoryStorage`) with importance tracking
- Context prioritization (`ContextPrioritizer`)
- Semantic deduplication (`SemanticDeduplicator`)
- Knowledge sharing between personas (`KnowledgeSharing`), over declared topics
- Conversation threading (`ThreadManager`)

---

## Quick Reference

| What You Want     | Command                                                     |
| ----------------- | ----------------------------------------------------------- |
| Interactive shell | `npm run repl`                                              |
| Parse a file      | `npm run parse <file>`                                      |
| Tokenize a file   | `npx tsx src/cli/index.ts lex <file>`                       |
| Validate types    | `npm run check <file>`                                      |
| Generate code     | `npm run gen <file> -- --target <type>`                     |
| Run a workflow    | `npx tsx src/cli/index.ts run <file> --workflow <name>`     |
| Format code       | `npx tsx src/cli/index.ts fmt <file>` (rewrites in place)   |
| Start HTTP server | `pcl serve http` (or `npx tsx src/cli/index.ts serve http`) |
| Memory demo       | `npx tsx examples/memory-demo.ts`                           |
| Build project     | `npm run build`                                             |
| Run tests         | `npm test`                                                  |

---

## Environment Setup

For runtime execution, set your API keys. `--provider`/`pcl run`/`pcl cmd`
read credentials from the environment only, never from CLI arguments, so a
provider's variable must be set before the command runs:

```bash
# Claude (Anthropic)
export ANTHROPIC_API_KEY="sk-ant-..."

# OpenAI (GPT)
export OPENAI_API_KEY="sk-..."

# Google (Gemini)
export GOOGLE_API_KEY="..."

# DeepSeek
export DEEPSEEK_API_KEY="..."
```

Every provider's required variables are listed by `pcl run --help` and in
`src/cli/commands/run.ts` (`PROVIDER_ENVIRONMENT`); besides the four above,
the CLI also constructs Mistral (`MISTRAL_API_KEY`), Groq (`GROQ_API_KEY`),
Cohere (`COHERE_API_KEY`), Azure OpenAI (`AZURE_OPENAI_API_KEY` +
`AZURE_OPENAI_RESOURCE` + `AZURE_OPENAI_DEPLOYMENT`), Bedrock (`AWS_REGION`,
credentials from the AWS SDK's default chain) and Ollama (no required
variable).

On Windows (PowerShell):

```powershell
$env:ANTHROPIC_API_KEY="sk-ant-..."
$env:OPENAI_API_KEY="sk-..."
```

---

## Example Workflow

### 1. Create a Persona

Create `my-coder.pcl`:

```pcl
persona MyCoder {
  name: "Coding Assistant"
  description: "Helps with programming tasks"

  provider: "claude"

  intent: """
    You are a helpful coding assistant.
    - Write clean, well-documented code
    - Explain your reasoning
    - Follow best practices
    - Use TypeScript when possible
  """

  temperature: 0.7
  max_tokens: 2000
}
```

`provider: "claude"` is a registry key the host resolves — `createRuntime({
providers })` (library) or `--provider-name claude=anthropic` (CLI) decides
which actual vendor answers to it. `model: "claude-sonnet-4.5"` pins a model
id directly instead of letting a `tier:` class be mapped; the two are
exclusive on the same persona (E_SEMANTIC_162, ADR-048).

### 2. Validate It

```bash
npm run check my-coder.pcl
```

### 3. Generate TypeScript

```bash
npm run --silent gen my-coder.pcl -- --target typescript -o my-coder.ts
```

### 4. Use It

The generated module exports `createMyCoder(provider)`, not a generic
`PersonaInstance`:

```typescript
import { createMyCoder } from './my-coder.ts';
import { AnthropicProvider } from '@pcl/sdk';

const coder = createMyCoder(
  new AnthropicProvider({ apiKey: process.env.ANTHROPIC_API_KEY! })
);
coder.activate();

const content = await coder.process('Write a function to reverse a string');
console.log(content);
```

---

## Common Issues & Solutions

### Issue: "npm run dev just sits there"

**Solution:** That is watch mode, not a REPL — it printed the CLI help once
and is now waiting for a file change. Stop it with Ctrl-C and use `npm run
repl` for interactive mode, or a specific command like `npm run parse`.

### Issue: "Module not found"

**Solution:** Build the project first: `npm run build`

### Issue: "Provider not configured" / "which the host has not registered"

**Solution:** Set your API keys as environment variables (see Environment
Setup above), and if the persona declares a provider _name_ (`provider:
"claude"`), also register that name with `--provider-name claude=anthropic`
or `.provider claude anthropic` in the REPL — an API key alone satisfies
`--provider`, not a declared name.

### Issue: "Command not found: pcl"

**Solution:** Use npm scripts (`npm run parse`) or `npx tsx
src/cli/index.ts <command>`, or install globally (unverifiable without
network access in this environment: `npm install -g @pcl/sdk`).

### Issue: "REPL doesn't execute personas"

**Solution:** It does invoke a real provider, once one is registered
(`.provider <name> <type>`, reading that type's credentials from the
environment), the persona is loaded (`.load <file>`) and activated, and a
workflow exists for it to run through — `/persona workflow <PersonaName> as
<Name>` then `/persona workflow run <Name> with "<message>"` from the
session, or `pcl run <file> --workflow <name>` to run a workflow the file
already declares, end to end.

---

## Next Steps

1. **Learn by Example**: Check `examples/` directory
2. **Read Docs**: See `docs/` for detailed guides
3. **Try Memory Features**: Run `examples/memory-demo.ts`
4. **Build Teams**: Create multi-persona workflows
5. **Explore Standard Library**: Look at `stdlib/` for pre-built personas

**Happy coding with PCL!** 🚀
