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

The targets of that command line are closed lists, the same in the grammar,
the parser and `--help`: `pcl gen -t` takes `prompt` (the default),
`typescript`, `javascript`, `json`, `yaml`, `markdown` and `python`;
`pcl build --target` takes `prompt`, `json`, `yaml`, `typescript`, `markdown`
and `python`. `python` writes the program's types for a Python host (ADR-073
D5): the module is named after `-o` (`pcl gen app.pcl -t python -o
app_types.py`), else after the source file, and a name that is not a Python
identifier is refused with `E_CODEGEN_005` — never rewritten.

Two spellings of that command line are worth naming here, because each
avoids a collision or a silent loss:

- **`pcl registry info <id> --artifact-version <v>`** shows one version of an
  artifact. It is not `--version`: that spelling is `pcl`'s own, it stands
  alone (`pcl --version`), and after a command it is refused with a pointer
  to `--artifact-version`. The other registry query options are
  `registry list --sort name|createdAt|updatedAt|downloads|stars|views`
  `--order asc|desc`, `registry search --field name|description|tags|skills|keywords|source`
  (repeatable; without it, every field but the source), and, for a
  PostgreSQL backend, `registry init --pool-size <n>`. An option `registry
init` would not use for the chosen backend (`--db` for PostgreSQL, `--host`
  for a JSON file) is refused rather than ignored.
- **`pcl registry yank <id|slug>@<version> [--reason <text>]`** withdraws a
  published version from new installs without erasing it (ADR-065);
  `--unyank` withdraws the yank, and `--reason` with `--unyank` is refused.
  The reason (at most 500 characters, no control characters) is shown to
  whoever tries to install the version. A yanked version stays readable at
  its number — `registry info` marks it `(yanked: <reason>)` — while
  `registry list` and `registry search` leave out an artifact whose current
  version is yanked unless `--include-yanked` is given. `pcl install` never
  resolves a range to a yanked version and refuses one named exactly,
  quoting the reason; a version `pcl-lock.json` already pins is still
  installed, with a warning, and `pcl install --update` moves the lock to a
  version that is not yanked.
- **`--offline` and `--locked`** (ADR-081 D8) belong to every command that
  loads a program — `check`, `gen`, `run`, `eval`, `sign`, `repl`, `cmd`,
  `build`, `install`, `serve mcp`, `serve http`. When the project's
  `pcl.json` configures `skillSources.registry`, such a command fetches the
  remote skills its `skills: [ … ]` and `skill X from "…"` references need,
  **once, before it loads the program** (and before a watch or a server
  starts: no reload fetches), pins each in `pcl-lock.json` and caches its text
  under `.pcl/skills/<sha256>.md`, saying `TRUST fetched @org/package/x@1.2.0
(sha256 …) — pinned in pcl-lock.json` on stderr — a first trust is
  prefixed and coloured apart; a pin fetched again and matching is a dim
  `fetched … — matches pcl-lock.json`. A fetch that runs out of time writes,
  pins and says nothing, even if the registry answers afterwards.
  `--offline` (or `PCL_OFFLINE=1`) fetches nothing: a reference not pinned
  yet is refused, "offline". `--locked` refuses any new or changed pin
  (a recorded signer included), and a project with no `pcl-lock.json` at all
  — the flag for CI. Who may sign a remote skill is the project's
  `skillSources.registry.signers` (per organisation, see
  [LANGUAGE.md](LANGUAGE.md)), never `--trusted-signer`, which verifies
  persona signatures only. Without `skillSources.registry` none of this
  happens: no network, no lock read.
  **`pcl install`** also materialises every remote skill the lock pins, from
  the backend `skillSources` names in your **global** configuration — never
  from the registry packages come from — and keeps the lock's `skills`
  section when it rewrites the lock (`--update` included). Every lock write
  goes through an exclusive `pcl-lock.json.lock`; a lock that cannot be read
  is refused, never regenerated over pinned skills.
- **`pcl registry search <words>`** ranks the **published, live** artifacts
  by relevance (ADR-074): every word must match, the last one may be the
  start of a word (except on MongoDB, whose text index matches whole words
  only), and the score shown is relative to the best hit on the page. The words are required — `pcl registry list` is how to browse — and
  a draft is never a search result, not even for its owner: `registry list`
  shows your drafts. With no `registry.search` engine configured, the
  backend's own full-text index answers (BM25 for memory and JSON-file,
  FTS5 for SQLite, `tsvector` for PostgreSQL, a text index for MongoDB).
  **`pcl registry reindex`** rebuilds the configured engine's index
  (Elasticsearch, OpenSearch or Meilisearch) from the registry into a new
  index and switches to it in one step — an alias switch, or a Meilisearch
  index swap; it is the remedy named by `SEARCH_INDEX_NOT_BUILT`, which a search
  returns while that index is out of step with the registry.
- **`pcl registry account list [-f <format>]`** lists the accounts the HTTP
  server authenticates against — they live in the registry backend it serves
  (ADR-065) — with no password hash. **`pcl registry account delete <id>
[--reassign-to <id>] [--force]`** erases an account and its sessions for a
  third party (the operator's side of an erasure request; `DELETE
/api/v1/auth/me` is the user's own): the artifacts it owns move to the
  `--reassign-to` account, and its editor and viewer grants are removed. An
  account that owns artifacts is refused without `--reassign-to`, and nothing
  changes. Named with an id whose account is already gone, it reassigns what
  still names that id. It asks for confirmation unless `--force` is given.
  The abuse reports the account filed stay, with their reporter set to null.
- **`pcl registry report list [--artifact <id>] [--status open|resolved]
[--limit <n>] [--offset <n>] [-f <format>]`** prints the abuse reports
  accounts filed over HTTP (`POST /api/v1/artifacts/:id/reports`), newest
  first (50 by default, 100 at most), in full — reporter, reason, who
  resolved — with the number still open on standard error. The command line
  holds the store and acts as its administrator (ADR-059 D7); no HTTP route
  shows a report in full. **`pcl registry report resolve <id> --note "…"`**
  closes an open report (the note: 1 to 2000 characters, on one line, no
  control or invisible character); resolving twice is refused. A report
  changes nothing about the artifact — withdraw a version with `pcl registry
  yank`, an artifact with `pcl registry delete`. **`pcl registry report
  forget`** sets to null now the reporter of every report resolved more than
  180 days ago; every report operation, over HTTP or here, does the same
  first. Filing, resolving and forgetting are recorded in the audit trail
  (`report.file`, `report.resolve`, `report.forget`) by ids, never by the
  reason or the note.
- **`pcl skill publish <file> --package @org/package [--public] [--signer <label> --key-ed25519 <key> [--key-ml-dsa-65 <key>]]`**
  publishes a skill as `@org/package/<name>` (`<name>` is its SKILL.md
  `name`), the reference `pcl skill install` resolves (ADR-079). `--package`
  is required: without it the publish is refused, and there is no unscoped
  publish. The first publish under an organisation nobody holds claims it for
  you; later ones need a member of it, and a refusal says which check failed.
  Publishing the same name again adds a version.
  With `--signer`, the version is signed before it is sent: a detached
  `pcl.signature.v1` signature over `@org/package/<name>@<version>` and the
  canonical SHA-256 of the published text (the same digest `pcl skill
install` pins and the loader checks at every load), using the same
  Ed25519/ML-DSA-65 mechanism as `pcl sign` for personas (ADR-012). It is
  frozen with that version and is what a project's opt-in
  `skillSources.registry.signers` policy (ADR-081) verifies at fetch and at
  every load (`E_SEMANTIC_230` otherwise, for a listed organisation). `pcl
keygen` writes a key pair; `--signer` and at least one key are both
  required to sign — a usage error otherwise, before anything reaches the
  registry.
- **`pcl skill install <name | @org/package/skill[@version] | ./path/SKILL.md> [--force]`**
  installs into `.claude/skills/<name>/`. A bare name is looked up in the
  standard library **only**, never in a registry. A registry reference is
  resolved **exactly**: the artefact whose scoped name is the reference (no
  ranked search — a decoy whose description mentions the name is never
  taken), then exactly the version asked for, or its head; a version it does
  not have, a version range, a yanked or unpublished version, or a document
  naming another skill is refused. The SKILL.md is written byte for byte as
  read, and `.pcl-install.json` beside it records its source
  (`stdlib:<category>/<name>`, `registry:@org/package/name@version`,
  `file:<path>`) and SHA-256. Installing a name already installed from
  **another** source is refused, naming both; `--force` replaces it and says
  what it replaced with what. A registry install counts a download.
- **`pcl registry org show <org> [-f <format>]`** prints the members of an
  organisation — who publishes under `@org/`. **`pcl registry org set <org>
<member>...`** replaces them; a member or an administrator may, and an
  administrator may give members to an organisation nobody claimed (one whose
  names were written before ADR-079, which receive no new version until then).
- **`pcl skill export <skill> --format claude-code|agentskills|pcl`** writes
  a skill in one of three formats, each with its own writer and reader, and
  **without loss**: a skill written in any format and read back is the skill
  it was, field by field.

  | Format                  | Writes                                                                                                                                                                                                                                                                                                                                                   |
  | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `claude-code` (default) | a SKILL.md with Claude Code's frontmatter; PCL's own fields in a trailing `<!-- PCL Metadata -->` comment                                                                                                                                                                                                                                                |
  | `agentskills`           | a SKILL.md held to the Agent Skills specification's top-level keys (`name`, `description`, `license`, `compatibility`, `metadata`, a space-delimited `allowed-tools`); PCL's fields and Claude Code's `model`, `context`, `agent`, `hooks` and `user-invocable: false` go in `metadata`, the specification's extension point, under `claude-code.*` keys |
  | `pcl`                   | a `skill` declaration `pcl check` accepts; every SKILL.md field no member holds goes in [`frontmatter: { … }`](./LANGUAGE.md#skill-frontmatter), carried and never applied                                                                                                                                                                               |

  A SKILL.md's own spelling reads a few things back differently — the body is
  read trimmed, an example not in the instructions is appended under
  `## Examples`, a `.pcl` skill's `items`, `constraints { }` and
  `verify { }` have no field. The writer records the exact value of each
  under `pcl.exact` (with a digest of what the SKILL.md reads), and the
  reader restores it — unless the field was edited in the SKILL.md since, in
  which case the edit wins. A skill a format cannot hold is refused with exit
  1, nothing written: an Agent Skills name outside the specification's rule,
  a description over 1024 characters, a tool holding a bare space for the
  space-delimited `allowed-tools`, free-form metadata that is not text or that
  is named like a field (`version`). `--validate` holds the document to its
  format's rules and reads it back before writing; a failure writes nothing.
  `tests/skills/skill-formats.test.ts` holds every writer to a golden file,
  every format and chain of formats to deep equality, and every SKILL.md of
  `stdlib/` to a lossless fixed point.

- **`pcl skill convert <source> [-o <path>] [--format <fmt>]`** converts
  between a SKILL.md and a `.pcl` declaration. The target format is
  `--format`, or the one `-o` names (`.pcl`; anything else a Claude Code
  SKILL.md), or the other side of the source. The file written is read back
  from disk and must be the source skill, or the command fails; `-o` naming a
  format `--format` contradicts, or the source itself, is refused.
- **`pcl skill sync <file> <file> [--check] [--format <fmt>]`** keeps a
  skill's two files the same skill. When they differ, the one modified last
  is the edit and rewrites the other in that file's own format (an Agent
  Skills SKILL.md stays one); a missing file is written from the other; two
  different files with the same modification time are refused. `--check`
  writes nothing and exits 1 naming the fields that differ.
- **`pcl skill stats <name> [--backend <name>] [-f json|yaml]`** prints what
  the registry records for each skill artefact `<name>` designates — a scoped
  `@org/package/skill`, or a bare skill name, which matches that skill in
  every scope: head version,
  author, whether it is published, downloads, views, stars, last access, and
  every version with its yanked mark. A registry install by `pcl skill
install @org/package/skill` counts a download. The registry keeps no
  ratings, reviews or quality tiers, so none is printed.
- **`pcl skill report <@org/package/skill | name> --reason "…"`** files
  **nothing**: an abuse report is filed by the account reporting, through the
  authenticated HTTP API, `POST /api/v1/artifacts/:id/reports` (body
  `{ "reason": "…" }`, optionally `"version"`). The command opens the
  registry directly, as its administrator, so it checks the reason with the
  route's own rule (10–2000 characters, on one line, no control,
  bidirectional-override or invisible character), names the one artefact
  meant (a bare name in two scopes is refused), prints the route with that
  artefact's id, and exits 1 — pointing an administrator at `pcl registry
report list --artifact <id>` and `pcl registry yank` instead.
- **`pcl skill import <source> [-o <dir|file.pcl>] [--recursive] [--dry-run]`**:
  a directory is searched in the skill layouts (`<dir>/<name>/SKILL.md`,
  `<dir>/<group>/<name>/SKILL.md`, a flat `<dir>/<name>.md`); `--recursive`
  searches every depth, without following a symbolic link to a directory and
  refusing a tree more than 64 levels deep. `--dry-run` prints each file it
  would write — new, unchanged, or replacing an existing one — and writes
  nothing. `-o <file>.pcl` imports one skill into a `skill` declaration. Two
  skills of a directory that would import to the same path are refused.
- **`pcl skill validate <source> [--spec <spec>] [--recursive] [--strict]`**
  validates a SKILL.md, a `.pcl` skill or a directory; `--recursive` as for
  import; `--strict` counts every warning as an error.

- **`pcl run --image <file>`** (repeatable, ADR-064) sends a PNG, JPEG or
  WebP image with the workflow input to every persona and team the workflow
  invokes — or, when the workflow declares
  [`images: [ … ]`](./LANGUAGE.md#steps-handed-a-runs-images), only to the
  steps it names — at most 20, 5 MiB each, the type read from the file's first
  bytes, never its name. Every persona and team member that would be handed
  them must have a provider that declares vision, or the run is refused
  before its first step. A checkpoint keeps the images' digests only: `--resume` must be
  given the same `--image` files, in the same order, or it is refused.
  `pcl serve mcp --max-message-bytes <n>` (default 4 MiB) bounds one MCP
  message, images included.

- **`--provider <type>`** selects the provider `pcl run` builds for a file
  with no `provider: "<name>"` declaration and no `providers { }` block, on
  `pcl run`, `pcl cmd`, `pcl repl`, `pcl serve mcp` and `pcl serve http`.
  `<type>` is one of the ten the command line constructs (ADR-051):
  `anthropic`, `openai`, `gemini`, `mistral`, `deepseek`, `groq`, `cohere`,
  `azure`, `bedrock`, `ollama`. Left unset, it is detected as `anthropic` or
  `openai` from whichever of `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` is set —
  the only two types ever auto-detected, so a `GOOGLE_API_KEY` or
  `AWS_REGION` set for an unrelated tool never silently decides which vendor
  a run is billed to. Credentials are never read from `--provider` or any
  other argument, only from the environment, each type's own variables
  (`PROVIDER_ENVIRONMENT` in `src/cli/commands/run.ts`; the canonical list is
  `.env.example`):

  | Type        | Required                                                                   | Optional                   |
  | ----------- | -------------------------------------------------------------------------- | -------------------------- |
  | `anthropic` | `ANTHROPIC_API_KEY`                                                        | —                          |
  | `openai`    | `OPENAI_API_KEY`                                                           | —                          |
  | `gemini`    | `GOOGLE_API_KEY`                                                           | —                          |
  | `mistral`   | `MISTRAL_API_KEY`                                                          | —                          |
  | `deepseek`  | `DEEPSEEK_API_KEY`                                                         | —                          |
  | `groq`      | `GROQ_API_KEY`                                                             | —                          |
  | `cohere`    | `COHERE_API_KEY`                                                           | —                          |
  | `azure`     | `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_RESOURCE`, `AZURE_OPENAI_DEPLOYMENT` | `AZURE_OPENAI_API_VERSION` |
  | `bedrock`   | `AWS_REGION`                                                               | —                          |
  | `ollama`    | —                                                                          | `OLLAMA_BASE_URL`          |

  `bedrock` requires only the region: credentials come from the AWS SDK's own
  default chain (`AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`, a profile, SSO
  or an instance role), never from a variable this command reads itself —
  and because `BedrockProvider` builds a stock AWS SDK v3
  `BedrockRuntimeClient`, that same SDK also honors `AWS_ENDPOINT_URL` (or
  `AWS_ENDPOINT_URL_BEDROCK_RUNTIME`) when set, redirecting Bedrock calls to
  another endpoint (a VPC endpoint, a local test double) with no PCL code
  involved. A missing required variable refuses the run naming it, never the
  provider's error text.

- **`--provider-name <name>=<type>`** registers a provider a file names —
  `provider: "claude"`, or a name in a `providers { }` block — on the same
  five commands as `--provider`. It is repeatable, `<type>` is the same list
  of ten, its environment is read exactly as above, and it refuses what the
  REPL's `.provider` refuses: a type whose required variables are not set, a
  name given twice. Without it, a file naming its provider is refused at
  load: `pcl run team.pcl --provider-name claude=anthropic`.
- **`--verifiers <id>=builtin[:<args>]|<path>`** registers a verifier a
  `gate(...)` step or a persona's `verify { }` block binds, on `pcl run`, `pcl
cmd`, `pcl repl` (and its `.verifier <id> builtin[:<args>]`), `pcl serve
mcp` and `pcl serve http`. It is repeatable and the entries merge into one
  registry; `<id>=builtin` registers one of PCL's reference verifiers
  (`output.no-secrets`, `output.tool-allowlist`) with no configuration file,
  and anything else is a path to a JSON allowlist of `process`/`container`
  verifiers. See the [governed execution
  guide](../guides/GOVERNED-EXECUTION.md#running-from-the-command-line).
- **`pcl serve http --program <file>`** mounts `POST /api/v1/execute`
  (ADR-049) over that file, for the one `executor` account, over the targets
  `--allow <kind>:<name>` lists, within `--server-token-budget` and
  `--invocation-token-budget`, journalled in `--audit <dir>`. The bounds are
  `--caller-token-budget`, `--caller-budget-window`, `--caller-rate`,
  `--timeout`, `--max-concurrent`, `--max-concurrent-per-caller` and
  `--max-concurrent-provider-calls` (16 by default: provider calls in flight
  across every execution, one shared bulkhead whose queue and waits are the
  `pcl_scheduler_*` metrics).
  `--max-image-bytes <n>` opens images on the route (ADR-064) — the decoded
  bytes every image of one call may take together — and `--max-images <n>`
  bounds their count (default 20, refused without `--max-image-bytes`). Every
  route option without `--program` is refused (exit 2), and so is a
  `--program` missing what the route needs — named in one block:
  `pcl serve http --program team.pcl --allow persona:Reviewer --audit audit --server-token-budget 200000 --invocation-token-budget 8000`.
  See the [execution route guide](../guides/EXECUTE-ROUTE.md).
- **`pcl serve http --backend <name>`** serves the registry backend
  `pcl registry init` configured under that name — the default one without
  the flag — so `/api/v1/artifacts` and `/api/v1/search` read and write
  exactly what `pcl registry publish`, `list` and `install` do. A memory
  backend belongs to one process, and a JSON-file backend configured with
  `"autoSave": false` holds its file lock for as long as it is open, so the
  CLI could not write while the server runs: both are refused with exit 2,
  naming the fix. Who may read, change or delete an
  artifact over HTTP is the registry's access list (owner, editors,
  viewers): an artifact you may not read answers 404, one you may read but
  not change answers 403.

#### Learning offline: `pcl fit`, `pcl table diff`, `pcl experiment report`

What a run verified can inform a later run — which provider routes a topic,
how a team's members are weighted, how a measured confidence is read — only
through a **pinned table** (ADR-067): a file learned offline, adopted by
changing its digest in the `.pcl`, and read frozen at load. Nothing a run does
changes what the next run decides. All three commands read
`pcl.observation.v1` lines (JSON Lines): one line per decision, declared names
and a verified outcome only — never a prompt, an answer or a caller.

`outcome` is what the runtime checked: `pass` means the answer arrived and
passed the persona's contract; `fail` means the provider failed or the
contract refused the answer. It is **not** a quality score — nothing in PCL
measures one — and every score below is the lower bound of the 95% Wilson
interval of that pass rate, in basis points.

- **`pcl fit --observations <file> --kind route|weights|calibration --subject
<name> --out <table.json>`** writes a `pcl.table.v1` table and prints the
  line to pin it with. The same observations, **in any order**, give the same
  file byte for byte: the arithmetic is integer fixed point, every order is by
  code unit, and the table's provenance names the lines read by a digest of
  the sorted lines (not of the file's bytes).
  - `--kind route --candidates a,b` — a persona's providers, in the order it
    declares them: one order per topic whose candidates all reach
    `--min-samples` (default 30), a `*` row for every other topic. A topic
    without enough data gets no row; a `*` row without enough data keeps the
    declared order. A provider observed but not listed is refused.
  - `--kind weights --members a,b` — a team's members, from each member's
    **own** outcome (never from being picked by the fusion, which the weights
    decide). Weights sum to exactly 10 000 basis points, none below `--floor`
    (default 5%; `2.5%` or a number of basis points). A member under
    `--min-samples` refuses the fit, naming it and its count.
  - `--kind calibration` — a monotone step function per provider from
    measured confidences (isotonic regression over 100-basis-point buckets,
    at most 64 steps). A provider under `--min-samples` is not calibrated, and
    the command says so.
  - Scripted `source: "eval"` lines are left out unless `--include-eval`.
    Every line not used is counted, by reason, and printed.
  - An existing `--out` is never replaced without `--force`, and a refit of a
    weights table never lowers the floor of the table it replaces (without
    `--floor`, the old floor is kept). Exit 0 written, 1 the data cannot
    support the fit (nothing written), 2 usage or an unreadable file.
- **`pcl table diff <before.json> <after.json>`** prints what the new table
  decides differently — per topic, member or provider — with the counts and
  bounds behind each change. Changing a pin is reviewed with it, not by
  reading two digests. Both tables are checked as a run checks them.
- **`pcl experiment report --observations <file> --experiment <name>`** prints,
  per arm, the calls, the pass rate and its 95% Wilson interval, and mean
  tokens rounded down when the lines carry them. A difference is
  **established** only when two arms' intervals do not overlap and both reach
  `--min-samples`; otherwise the report says none is established. No p-value,
  and no arm is promoted: promoting one is an edit of the file. `--json`
  prints the report as canonical JSON.

These four commands, run on 80 member lines (and one broken line) and 200
arm lines — `panel20.json` being the same fit with `--floor 20%` —

```bash
pcl fit --observations runs.jsonl --kind weights --subject Panel --members SecurityExpert,Auditor --floor 10% --out panel.json
pcl fit --observations runs.jsonl --kind weights --subject Panel --members SecurityExpert,Auditor --min-samples 50 --out p2.json
pcl table diff panel.json panel20.json
pcl experiment report --observations arms.jsonl --experiment Onboarding
```

printed, in order:

```text
80 observation(s) used, 1 skipped (not-json: 1) — sha256:2dce0459c142b0de8a151ccbfd64e197e9b72ed49c9151ae0e686d45b81d7f18
✓ weights table for Panel written to panel.json
  sha256: b7a65348d2c904e284e41586d8326dad892bdee94133dd31686decf205de0870
  pin it: table("./panel.json", sha256: "b7a65348d2c904e284e41586d8326dad892bdee94133dd31686decf205de0870")
  The path is relative to this directory: write it relative to the .pcl that pins it.

80 observation(s) used, 1 skipped (not-json: 1) — sha256:2dce0459c142b0de8a151ccbfd64e197e9b72ed49c9151ae0e686d45b81d7f18
Error: member "SecurityExpert" has 40 observation(s), and a weight is fitted from at least 50: record more runs, or lower --min-samples knowingly

floor: 10.00% → 20.00%
weight Auditor: 35.11% → 38.83%
weight SecurityExpert: 64.89% → 61.17%

Experiment Onboarding — 200 observation(s) used, 0 skipped (sha256:15ac20fe4f3d80b12a05f3cb691fba68c93205b14476f5d2fbbd6aeb7087d60f)
  control: 100 call(s), 50 passed — pass rate 50.00%, 95% interval [40.38%, 59.62%]; 120 tokens per call, rounded down, over 100 call(s)
  treatment: 100 call(s), 95 passed — pass rate 95.00%, 95% interval [88.82%, 97.85%]; 120 tokens per call, rounded down, over 100 call(s)
  control vs treatment: difference established — treatment passes more (intervals do not overlap)
```

#### Publishing and installing pinned tables

A file that pins a table is published with it (ADR-067 D12): the registry
carries each pinned table as one of the version's `files`
([bounds](../api/REGISTRY-SYSTEM.md#files-an-artifact-carries-adr-067-d12)).

- **`pcl registry create <file> --publish`** reads every table the file pins
  from its project — with the same reader as `pcl check`: confined to the
  project, at most 256 KiB, no hidden or ignored file, no secret — checks each
  against its pin and its kind, and records it with the version at its path
  relative to the `.pcl` (`./policies/../policies/route.json` is recorded as
  `policies/route.json`). Refused, with nothing recorded: a table that cannot
  be read or does not match its pin (refused by the check, as `pcl check`
  refuses it), a table above the `.pcl`'s folder (`E_SEMANTIC_192`: a package
  holds nothing outside its own folder — move the table beside or under the
  `.pcl`), more than 16 tables or 1 MiB. A `const … from` text is still
  refused: the registry carries tables, not prose.
- **`pcl install`** writes each table of the installed version under
  `pcl_modules/<name>/<path>`, before the `.pcl`, after checking — before
  anything is written — that every table the source pins is carried
  (`E_SEMANTIC_191` otherwise), that each text has the SHA-256 its pin names
  (`E_SEMANTIC_193`, naming both digests, never the text) and is a table of
  its kind (`E_SEMANTIC_194`), that no carried file is pinned by nothing, and
  that no path leaves the package folder, links included (`E_SEMANTIC_192`).
  The pin is in the source and `pcl-lock.json`'s integrity covers the source,
  so a locked install covers its tables too. The installed program re-checks
  every pin when it is loaded.
- **`.gitignore` and an installed table.** `pcl init` writes `pcl_modules/`
  into `.gitignore`. For a **pinned table** read by a `.pcl` whose own
  project is an installed package — its folder's parent is named exactly
  `pcl_modules`, and both the package and the project above hold a
  `pcl.json` — the `.gitignore` is judged from the package down: its SHA-256
  pin, checked on the text read, is what makes the table reproducible. That
  is the one exemption. A text (`const X from`) is never exempt; a persona of
  your own project still never reads under `pcl_modules/` (`E_SEMANTIC_192`,
  third-party code); a link out of the package, a hidden place and a
  `.gitignore` inside the package still refuse the table; a table that is not
  the pinned one is `E_SEMANTIC_193`. The install writes nothing through a
  link already at an install path.

```bash
pcl registry create summarizer.pcl --publish
pcl install
```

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

**An inline pipeline is analysed before it runs or is saved** (ADR-080), in
the runtime's context: the programs loaded, as the analysis accepted them,
and the pipeline, analysed together, with no file read. A step that names
nothing the runtime holds is refused with the analysis's diagnostic. The
rules, in full, are in
[Inline workflows](LANGUAGE.md#inline-workflows); those a command meets most:

- `as N` and `workflow import` never replace a workflow a loaded file
  declares, and never take a persona's, a team's or a router's name;
- `workflow run N` refuses an inline workflow saved before a later load, team unload or
  persona swap, or before a workflow its steps reach was saved again or
  deleted: save it again;
- an `approval(…)` step names its own timeout;
- at most 64 nodes, 8 levels and a 64-character name per pipeline, and 64
  saved inline workflows per runtime;
- a runtime that loaded a program on the host's word —
  `load(program, { analysed: 'by-host' })`, which is what an application
  generated by `pcl gen --target typescript` does — **accepts no inline
  pipeline**: declare the workflow in the file.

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
their declaration).

**A workflow run is resumed from its checkpoint** when the host keeps them
(`RuntimeConfig.checkpoints`, off by default — a checkpoint holds the run's
input and its steps' outputs). `snapshot load`, `session load` and `import`
resume each run the snapshot recorded; `snapshot list` also lists the
unfinished runs of the checkpoint store, `snapshot load <run id>` resumes one
that no snapshot recorded (a process that crashed), and
`snapshot delete <run id>` erases its checkpoint. A step the run completed
answers from its recorded output — no model call, no capability, no hook —
and the run carries on from the first step it did not complete.

The resume is **refused before anything is restored or run** when a step the
run started and never completed can reach an effect outside PCL — a declared
capability, a bound `@onMessage`/`@onComplete`/`@onError` hook, a team's
hooks, the workflow's `on_failure: escalate(P)` persona, or the workflow's
`@onStep`/`@onRetry` hook: running it again could write a file or call a
service a second time. The refusal names the step and the cause; check
whether the effect happened, erase the checkpoint and run the workflow again.
It is also refused when the loaded program is not the one the run executed.
A run with nothing to resume — completed, still running, no checkpoint — is
reported, never silently skipped.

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

A template (ADR-044) has no instance of its own. `explain Concierge` states
it — status `applied` — as its **family**: the intent with each slot shown as
a typed, bounded hole (`⟨customer: Name, ≤ 48 chars, ≤ 8 words⟩`), a `slot:`
line per slot, its risk level, and what is decided at compile time (the shape
and bound of every prompt of the family, and every permission) and what is not
(the exact words the host places in each hole). No agent's value appears. An
agent is explained as any persona, with an `agent of:` line naming its
template. No command instantiates or retires an agent: the host's code does,
with `runtime.instantiate` and `runtime.retire`.

### Approvals and the session

No command decides an approval, and none can make an agent decider allowed:
a decision comes only from the host's approver or from the persona the file
names, never from a typed line (ADR-031 D5, ADR-038). What each entry point
provides:

| Entry point              | `role("…")`                                                                                                                                                      | `requester`                                            | `agent(P)`                                    |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------- |
| `pcl run`                | asked at the terminal, for a role you declared with `--approver-role <role>` (repeatable, self-attested)                                                         | asked at the terminal, **no `--approver-role` needed** | decided by `P`, with `--allow-agent-approval` |
| `pcl repl`, `pcl cmd`    | asked at the terminal, for a role declared with `--approver-role <role>` — in the REPL, at its own prompt, which pauses command input until the decision is made | asked at the terminal, no `--approver-role` needed     | decided by `P`, with `--allow-agent-approval` |
| `pcl serve mcp`          | with `--approve-via-client` only: asked of the MCP client's user through `elicitation/create`, for a role declared with `--approver-role <role>`                 | the same, no `--approver-role` needed                  | decided by `P`, with `--allow-agent-approval` |
| a host (`createRuntime`) | its `approvals` approver                                                                                                                                         | its `approvals` approver, with `role: null`            | `allowAgentApproval: true`                    |

The terminal approver needs an interactive terminal and `PCL_AUDIT_SALT`;
without either there is none, and a program declaring an approval is refused
when it is loaded, with a note saying why. The roles are self-attested and
fixed when the session starts: nothing typed at the prompt adds one.

`pcl serve mcp` speaks the protocol on stdio, so no terminal is left to ask
on. With `--approve-via-client` it puts each approval to the client's user as
an MCP elicitation (protocol revision 2025-06-18), under the terminal
approver's rules: `PCL_AUDIT_SALT` required, roles self-attested and fixed at
start, a role nobody declared refused without a question, only an explicit
**Approve** approves — a decline, a dismissal, a malformed answer, a timeout,
or a client that did not declare elicitation all refuse. It trusts the client
to show the question to a human and not to its model, which PCL cannot check:
that is why it is opt-in, and why the decision is recorded as self-attested.

`--audit <dir>` (`pcl run`, `pcl repl`, `pcl cmd`, `pcl serve mcp`, `pcl
eval`) writes the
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

`test run`, `test benchmark` and `test watch` replay a suite with the proofs
the session's host gave its runtime — `--signatures`, `--trusted-signer`,
`--require-hybrid`, `--audit` — so a `risk: critical` case needs exactly
what a real run of the session needs, and fails without them. An approval
in a replay is decided by the suite's scripted `approvals`, journalled as
`decider: "scripted"` — a fixture, never a human; no other runtime accepts
one ([governed execution guide](../guides/GOVERNED-EXECUTION.md#evaluating-workflows-offline)).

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
| `teams`          | **name**, members, memberNames, primary, primarySource, merge, quorum, topic, requests, conflicts                                                                                 |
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

What `pcl sign` wrote reaches a runtime at the shell, never from a session
line: `pcl run`, `pcl eval`, `pcl repl`, `pcl cmd`, `pcl serve mcp` and `pcl
serve http --program` take `--signatures <file.sig>` and `--trusted-signer
<label>=<public-key.pem>` (both repeatable; give the label twice for both
halves of a hybrid pair), and `--require-hybrid`:

```bash
pcl run settle.pcl --audit audit --signatures settle.pcl.sig --trusted-signer release=release.ed25519.pub
```

Given, they turn verification on for **every** persona the program loads — a
`.load`, a `--watch` reload and a hot swap included — and a persona that is
unsigned, edited after signing or signed by an untrusted key is refused at
load (exit 2). A `risk: critical` persona never loads without them
([E_SEMANTIC_091](ERROR-CODES.md#e_semantic_091-risk-requirement-unmet)). A
private key given to `--trusted-signer` is refused: a run holds public keys
only. A level from `high` up also needs an audit log at load: give `--audit

<dir>` as well, on every one of these commands. `pcl eval` gets no exemption
for being offline: a `critical` case replays only with the same proofs.

**`--signatures` and `--signature` are two options, on purpose.**

| Option                | Commands                                                | Takes                                                                                                          |
| --------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `--signatures <file>` | `run`, `eval`, `repl`, `cmd`, `serve mcp`, `serve http` | every signature file the program needs, **repeatable** — a program spread over imports has one `.sig` per file |
| `--signature <file>`  | `verify`, `sign --migrate`                              | the one signature file of the one file being checked or migrated, given once; `<file>.sig` when left out       |

The plural loads signatures into a runtime and needs `--trusted-signer`; the
singular names the file a signing command reads, with keys given as
`--key-ed25519` / `--key-ml-dsa-65`. A command given the other spelling
refuses it (exit 2) and names its own options.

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
- `docs/guides/EXECUTE-ROUTE.md` — `pcl serve http --program`, the execution route
