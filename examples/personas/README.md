# PCL Example Personas

Every file in this directory compiles. `tests/examples/examples-compile.test.ts`
runs `parseSource` and `analyze` over all of them on every suite run, so an
example that stops compiling fails the build rather than sitting here broken.

Run any of them through the CLI:

`npx pcl` risks fetching an unrelated package named `pcl` from the npm
registry in a fresh clone, since this project's own `pcl` binary is not
linked into its own `node_modules/.bin` by default. Run the CLI from source
instead:

```bash
npx tsx src/cli/index.ts check examples/personas/fullstack-developer.pcl
npx tsx src/cli/index.ts gen examples/personas/fullstack-developer.pcl --target prompt

# `explain` is a command of the session surface, not a sub-command:
# there is no `pcl explain`. It prints which constraints are verified and
# which are only guidance, and which declared capabilities are withheld.
#
# On Git Bash / MSYS, a leading "/" is rewritten into a Windows path unless
# MSYS_NO_PATHCONV=1 is set, which turns "/persona explain ..." into garbage.
MSYS_NO_PATHCONV=1 npx tsx src/cli/index.ts cmd "/persona explain FullStackDeveloper" --file examples/personas/fullstack-developer.pcl
```

A persona that binds a contract needs the host to register the verifier it
names, so `explain` on this file reports the missing verifier rather than
inventing one. That refusal is the feature: a contract bound to a verifier
nobody registered is not a contract.

From the command line, a shipped verifier is registered with `--verifiers
<id>=builtin[:<args>]` (repeatable), e.g.
`--verifiers "output.no-secrets=builtin" --verifiers
"output.tool-allowlist=builtin:RunTests,repo.read"` — the id is the verifier
PCL ships (`output.no-secrets`, `output.tool-allowlist`), not the contract
name the persona gave it (`secrets`, `tools` above). `fullstack-developer.pcl`
also declares a `capability`, and the CLI has no flag to register a
capability handler, so even with both verifiers registered `explain` still
refuses — now on the missing capability handler instead of the missing
verifier, reported the same way: a refusal naming exactly what is missing,
never a silent pass.

`pcl check` reports warnings as well as errors. Two appear often in these files
and both are informative rather than defects:

- **`E_SEMANTIC_021`** lists which ARAL manifest sections PCL **carries**
  without honouring. It only fires when at least one declared section is
  inert; a persona whose keys are all honoured gets no warning at all, since
  there would be nothing to report.
- **`E_SEMANTIC_014`** counts the constraints that reach the system prompt and
  are enforced by nothing. That is deliberate in these examples: a sentence
  becomes a control only where an author wrote the arrow (`"..." -> contract`),
  and the system prompt states unbound constraints as guidance rather than as
  rules the runtime enforces.

## The files

| File                                    | What it is written to teach                                                                                                                                                                                         |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `simple-assistant.pcl`                  | the smallest useful persona                                                                                                                                                                                         |
| `aral-manifest.pcl`                     | a complete `aral.persona.v1` manifest, and `pcl check`'s report of which sections are applied and which are carried                                                                                                 |
| `fullstack-developer.pcl`               | a declared `capability` with `max_capability_rounds`, a tool policy that decides what runs, and a `requires(...)` fragment                                                                                          |
| `cloud-security-architect.pcl`          | a strict tool policy with a denylist, `hard_constraints` and `prohibited_behaviors`, and a contract bound to both shipped verifiers                                                                                 |
| `data-platform-engineer.pcl`            | a host-registered verifier beside a shipped one, and a fragment that contributes its own `verify { }` bindings                                                                                                      |
| `devops-sre-engineer.pcl`               | `extends` as a narrowing — a production child that cannot be less governed than its parent — plus a workflow with deterministic `gates`                                                                             |
| `enterprise-integration-specialist.pcl` | where resilience actually lives: `retry`, `on_failure: escalate(P, N)`, `timeout`, `fallback` and `when` on the **workflow**, plus a team                                                                           |
| `sealed-assistant.pcl`                  | `access { }` with every predicate and resource type: a family boundary written once, a child that only narrows it, resolvers, a request scope (ADR-015)                                                             |
| `research-analyst.pcl`                  | reads data, never alters it: `access { }` confining writes to reports, `approval { }` on publishing and sharing, standard-library `skills: [ … ]`, a `chain` team ending on a reviewer                              |
| `creative-specialist.pcl`               | a shared discipline inherited by four specialists, a `router` choosing one by the request's tags, a `tier` per specialist instead of a model, and publication under `approval { }`                                  |
| `auditor.yaml`, `reviewer.md`           | the same language read from YAML and Markdown (ADR-006): the document formats are inputs, not only outputs — `pcl check`, `pcl gen` and `pcl registry create` all read `auditor.yaml` as PCL, not as arbitrary YAML |

## What a governed persona actually declares

These are the constructs PCL **applies**. Nothing else in a persona changes
behaviour, and `pcl check` says so per key.

| Construct                                                                   | Effect                                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `intent`, `tone`, `depth`, `verbosity`, `output_format`                     | reach the system prompt; each enum is closed and an unknown value is an error                                                                                                                                                                                         |
| `tier`, `prompt_cache`, `temperature`, `max_tokens`                         | model class and sampling; the host maps tiers to models                                                                                                                                                                                                               |
| `skills { }`                                                                | reaches the system prompt                                                                                                                                                                                                                                             |
| `tags: [...]`                                                               | read by the router and the registry (search, listing); does **not** reach the system prompt                                                                                                                                                                           |
| `requires(Fragment)`                                                        | composes a `skill` fragment's instructions, items, constraints and `verify` bindings, each attributed to it                                                                                                                                                           |
| `extends Parent`                                                            | inherits values; the ARAL boundary may only narrow, and the child must rebind every contract the parent binds                                                                                                                                                         |
| `verify { name: "verifier.id" }`                                            | binds a contract to a host-registered verifier; an unregistered one is refused **at load**, never skipped                                                                                                                                                             |
| `constraints { "..." -> name }`                                             | a control: the output is refused when the verifier fails it                                                                                                                                                                                                           |
| `constraints { "..." }`                                                     | unbound: no verifier decides it, so an answer that violates it is never rejected — but the system prompt still states it as a directive ("You must adhere to these constraints:"), not as an optional suggestion                                                      |
| `constraints { max_tokens <= 8000 }`                                        | checked by the compiler against the literals in the file; the runtime never evaluates it                                                                                                                                                                              |
| `tools: { allowlist, denylist }`                                            | reach the prompt, bind `output.tool-allowlist`, and decide which declared `capability` is offered and may run                                                                                                                                                         |
| `policies: { privacy_policies: { credential_exposure } }`                   | `"forbidden"` binds `output.no-secrets` to every invocation                                                                                                                                                                                                           |
| `constraints: { hard_constraints, soft_constraints, prohibited_behaviors }` | each description reaches the system prompt                                                                                                                                                                                                                            |
| `capabilities: [Name]` + `max_capability_rounds`                            | a bounded invocation loop: N rounds is at most N+1 model calls, and reaching the bound fails closed                                                                                                                                                                   |
| `metadata: { id, name, version, description, author, license, slug, ... }`  | `name`, `version`, `description`, `author`, `license` and `slug` are published by `pcl registry create`; a flat top-level field of the same name (e.g. a bare `name:`) overrides the block's value. `id`, `status` and the rest stay carried, reported by `pcl check` |
| `audit: { auditability: { audit_level, record_tool_calls } }`               | `audit_level` ("none", "standard" or "full") decides what the sealed audit log journals for this persona (ADR-029), and can only raise the host's own floor, never lower it; `record_tool_calls: true` journals every capability call before its handler runs         |

Two verifiers ship with PCL: `output.no-secrets` and `output.tool-allowlist`.
Any other identifier is the host's to register
(`createRuntime({ verifiers })`), and a persona binding one the host did not
register is refused at load — a missing check must never be a silent pass.

## What is not declarable

The older versions of these files declared `governance { }`, `compliance { }`,
`sre_metrics { }`, `environments { }` and `monitoring { }` blocks with risk
classifications, framework lists, approval matrices and SLOs. None of it ever
compiled, and PCL would not have applied any of it. A persona listing seven
compliance frameworks and enforcing none of them is worse than one that lists
none.

As ARAL manifest sections those names _are_ expressible — `aral-manifest.pcl`
writes all of them — but PCL **carries** them: valid, shape-validated, acted on
by nothing, and reported as carried once per persona. A section moves from
carried to applied one key at a time, and only for a key a shipped verifier
enforces with a test that fails if the enforcement is removed.

Some of that intent now has a declarable form that PCL applies — human approval
(`approval { }`), a risk level with the proofs it requires (`risk:`) and what
the sealed audit log journals — specified in the
[Language Reference](../../docs/reference/LANGUAGE.md#approval). SLO tracking
and audit retention policy still belong to the host. What belongs here is the
part PCL can refuse.

## Further reading

- [Language reference](../../docs/reference/LANGUAGE.md)
- [Error codes](../../docs/reference/ERROR-CODES.md)
- [CLI commands](../../docs/reference/COMMANDS.md)
- [Persona building guide](../../docs/PERSONA_BUILDING_GUIDE.md)
