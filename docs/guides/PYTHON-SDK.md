# The Python SDK — `pcl-sdk`

> **Status, 2026-12-20.** The SDK lives in this repository (`sdk/python/`) and
> builds from source. It is **not published on PyPI**, and its design record
> (ADR-073) is still _Proposed_. Read [What is not there yet](#what-is-not-there-yet)
> before relying on it. Everything below was run on Windows x64 with Python
> 3.13; the other platforms are built and tested in CI only.

`pcl-sdk` lets a Python program run PCL programs with PCL's own governance:
contracts, gates, budgets, bounds, audit. It does that without reimplementing
any of it. The PCL engine, the same TypeScript code as the `pcl` CLI, runs as
a **private subprocess** of your program and speaks a JSON-RPC protocol
(`pcl.engine.v1`) over its standard input and output. There is no port, no
socket, and no Node.js for you to install: a wheel carries the engine as a
single executable.

What is written in Python is the **host side**:

- your model providers;
- your capabilities;
- your verifiers, approvers and stores.

The engine calls each of these when the program needs it, and judges what it
returns. Every rule that governs a call stays the engine's:

- a capability's arguments are validated before your function runs, and its
  result after;
- a budget is reserved before your provider is called.

## Contents

- [Installing from source](#installing-from-source)
- [A first program](#a-first-program)
- [Types for your program: `pcl gen -t python`](#types-for-your-program-pcl-gen--t-python)
- [The API](#the-api)
- [Errors](#errors)
- [What the SDK guarantees, and how](#what-the-sdk-guarantees-and-how)
- [What is not there yet](#what-is-not-there-yet)

## Installing from source

You need the repository, Node.js ≥ 25.5 (for `node --build-sea`) and Python
3.13 with `setuptools`, `build` and `wheel`.

```bash
npm ci
node scripts/build-engine-sea.mjs --dev        # dist/engine/<platform>-<arch>/
node scripts/build-python-wheels.mjs --dev     # dist/python/pcl_sdk-<version>+dev.<commit>-py3-none-<platform>.whl
pip install dist/python/pcl_sdk-*.whl
```

- **A `--dev` build is marked as one.** The engine manifest says
  `"release": false`, and the wheel's version carries a `+dev.<commit>` label,
  which PyPI refuses to host.
- **`--release` admits more and refuses more.** It admits only an even-major,
  LTS Node whose binary matches the one Node's signed `SHASUMS256.txt` names.
  It refuses a dev engine and a dirty working tree.
- **The wheel is large.** Measured 2026-12-20 for `win_amd64`: 42.6 MB, with
  a 112 MB engine binary inside.

The import name is `pcl_sdk`, not `pcl`: `pcl` collides with another
distribution. The wheel installs **no** `pcl` command, which would shadow the
npm CLI.

## A first program

`app.pcl`:

```pcl
enum Rigor { Quick = "a quick pass", Audit = "a line-by-line audit" }

capability Search {
  description: "Search the incident log"
  input  { query: String }
  output { total: Int }
}

persona Analyst {
  param rigor: Rigor = Rigor.Quick
  intent: `Summarize incidents with ${rigor}`
  provider: py
  capabilities: [Search]
}
```

Generate its types, then write the host:

```bash
pcl gen app.pcl -t python -o app_types.py
```

```python
import asyncio

import pcl_sdk
from pcl_sdk import (
    CapabilityContext,
    CharsPerToken,
    GenerationRequest,
    GenerationResponse,
    ProviderCapabilities,
    TokenUsage,
    ToolCall,
    Unconstrained,
)

import app_types as app


class LocalModel(pcl_sdk.Provider):
    """A stand-in model: asks for the Search tool once, then answers."""

    name = "local-model"
    capabilities = ProviderCapabilities(
        streaming=False,
        tool_calling=True,
        vision=False,
        max_tokens=1024,
        max_context_window=8192,
        models=["local-1"],
        token_estimate=CharsPerToken(4),
        model_namespace=Unconstrained("a local stand-in"),
    )

    def __init__(self) -> None:
        self.calls = 0

    async def generate(self, request: GenerationRequest) -> GenerationResponse:
        self.calls += 1
        used = TokenUsage(prompt_tokens=40, completion_tokens=8, total_tokens=48)
        if self.calls == 1:
            return GenerationResponse(
                content="",
                finish_reason="tool_use",
                usage=used,
                tool_calls=[ToolCall(id="call-1", name="Search", arguments={"query": "outage"})],
            )
        return GenerationResponse(content="Two outages this week.", finish_reason="stop", usage=used)


async def search(args: app.SearchInput, context: CapabilityContext) -> app.SearchOutput:
    return {"total": 2 if "outage" in args["query"] else 0}


async def main() -> None:
    capabilities: app.Capabilities = {"Search": search}
    async with pcl_sdk.Runtime.open(
        app.PROGRAM, root=".", capabilities=capabilities, providers={"py": LocalModel()}
    ) as rt:
        await rt.activate(app.ANALYST)
        args: app.AnalystArgs = {"rigor": "Audit"}
        response = await rt.send(app.ANALYST, "How many outages?", args=args, caller="alice")
        print(response.content)


asyncio.run(main())
```

It prints `Two outages this week.` Between the two model calls the engine:

1. validated the tool call against `Search`'s input;
2. called your `search`;
3. validated its result against `Search`'s output.

A real provider replaces `LocalModel`. A provider the engine ships (OpenAI,
Anthropic, …) is named as data, `pcl_sdk.providers.builtin(...)`, with its
key wrapped in a `pcl_sdk.Secret`, which shows nothing in a `repr` or a log.

**A synchronous program** uses `pcl_sdk.sync.Runtime`. Its extension points
are plain `def`, run in a bounded thread pool. The two styles never mix: a
`def` handler given to the asynchronous runtime (or the reverse) is refused
when the runtime opens, and the refusal names the fix.

## Types for your program: `pcl gen -t python`

`pcl gen -t python` writes **types only**: no contract, no prompt, no logic.
The engine validates every value; a type never replaces that check. The module
imports only `pcl_sdk` and `typing`.

| PCL                                 | Python                                                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `String` / `Int` / `Float` / `Bool` | `str` / `int` / `float` / `bool`                                                                        |
| `enum E`                            | `type E = Literal[<member names>]`, plus `EValues` (name → value). On the wire an enum is its **names** |
| `param p: E` (persona `args`)       | `Literal[<member names>]`                                                                               |
| `Array<T>`, `Set<T>`                | `list[T]` (a `Set` never becomes `frozenset`: `1` and `True` would merge)                               |
| `Option<T>`                         | `T \| None`                                                                                             |
| `a?: T`                             | `NotRequired[T]`                                                                                        |
| `Map<String, V>`, `Map<E, V>`       | `dict[str, V]`, `dict[E, V]`                                                                            |
| `Tuple<A, B>`                       | `tuple[A, B]`                                                                                           |
| `Result<T, E>`                      | `pcl_sdk.Ok[T] \| pcl_sdk.Err[E]`: data, narrowed by `r["ok"]`                                          |
| record `{ … }`                      | `TypedDict`, keys verbatim; the functional form when a key is not an identifier                         |
| `Any`, undeclared output            | `pcl_sdk.JsonValue`                                                                                     |

The module also declares:

- one `Protocol` per capability, in both styles (`<Name>Handler`,
  `<Name>SyncHandler`);
- the total `Capabilities` / `SyncCapabilities`;
- the handles `PROGRAM`, `<PERSONA>`, `<WORKFLOW>`, `<TEAM>`;
- `__pcl_names__`, which maps each Python name back to its PCL name.

A name collision, a conflicting intersection and a type with no Python
spelling are refused with `E_CODEGEN_001`–`E_CODEGEN_005`
([error codes](../reference/ERROR-CODES.md)).

**Pass the handlers through an annotated variable**, as above
(`capabilities: app.Capabilities = {...}`). Under `mypy --strict` that
variable catches a missing capability and an enum _value_ where a member
_name_ is expected. An inline dict literal passed straight to
`Runtime.open(app.PROGRAM, capabilities={...})` makes mypy answer "Cannot
infer value of type parameter" instead (mypy 1.19.1). pyright has not been
run on generated code.

**A module generated from another program is refused.** `PROGRAM.surface` is
the digest of the types the module was written from. `Runtime.open(app.PROGRAM, …)`
sends it, and the engine recomputes the program's own: if a type changed since
`pcl gen -t python` ran, opening fails with `WorkflowConfigurationError` and
asks you to regenerate. From the engine, `pcl_sdk.generate(path, "python",
root=…, module="app_types")` writes the same module (`module` is required).

## The API

|                                                                     |                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pcl_sdk.Runtime`                                                   | the engine, locally. `open` / `start` / `aclose`; `activate`, `send`, `send_via`, `send_to_team`, `stream`, `route`, `run_workflow`, `resume_workflow`, `run_state_machine`, `instantiate`, `retire`, `share`, `forget`, `events`, `observations`, `costs` |
| `pcl_sdk.sync.Runtime`                                              | the same, synchronous                                                                                                                                                                                                                                      |
| `pcl_sdk.RemoteRuntime`                                             | the governed route of a `pcl serve http` ([guide](./EXECUTE-ROUTE.md)); extra `pcl-sdk[remote]`                                                                                                                                                            |
| `pcl_sdk.RegistryClient`                                            | the registry's HTTP API; extra `remote`                                                                                                                                                                                                                    |
| `pcl_sdk.Runner`                                                    | what `Runtime` and `RemoteRuntime` share                                                                                                                                                                                                                   |
| `pcl_sdk.check`, `generate`, `evaluate`, `registry.search` / `info` | one question to a short-lived engine; twins in `pcl_sdk.sync`                                                                                                                                                                                              |
| `Provider`, `Verifier`, `Approver`, `KnowledgeStore`, `Resolver`    | extension points (abstract classes). A capability is a function, registered by mapping, never by decorator                                                                                                                                                 |
| `AuditLog`, `DirectoryCheckpoints`, `MemoryStore`                   | the engine's own stores, configured as data                                                                                                                                                                                                                |

`Runtime.open` takes the options of the TypeScript `RuntimeConfig` in
`snake_case`, as an explicit list: an unknown option is a `TypeError`.
Durations are `datetime.timedelta`. The engine checks each value by the same
rule as for a TypeScript host; Python does not validate them a second time.

`caller` exists only on the local `Runtime`, where your program asserts it.
It never appears in a `repr`, a log, an event or an exception. The remote
runtime has no `caller`: there, the subject comes from the token.

`rt.events()` yields content-free **summaries** by default. The full events,
which carry prompts and answers, are an explicit opt-in:
`Runtime.open(..., events="content")`. A subscriber that falls behind gets
`EventsOverflowError`, never a silent loss.

## Errors

Operations raise; they never return an error value. (`Ok`/`Err` are program
_data_.)

- **`PclError`** is the base, with a closed `code`. The engine's taxonomy maps
  to one class per code, e.g. `PersonaArgumentError` (`ARGUMENT_REFUSED`),
  `GateFailedError`, `WorkflowInputRefusedError`.
- **The SDK's own errors:** `EngineError` (the engine exited, its digest is
  wrong, it broke the protocol), `UsageError`, `RemoteError`, `ProgramError`,
  `EventsOverflowError`.
- **Your extension point's exception stays in Python.** Its text never reaches
  the engine: only its type name crosses. When it makes a call fail, the error
  you receive has it as `__cause__`.

## What the SDK guarantees, and how

Each line names the test that holds it, in `sdk/python/tests/`.

- **Exceptions stay in Python.** The text of an exception raised in an
  extension point appears in no frame, event, log or error:
  `test_callback_exception_text_never_leaves_python`.
- **The engine's environment is a closed list.** On Windows it is `SystemRoot`;
  on POSIX it is nothing. Your keys, tokens, proxies and every `NODE_*`
  variable stay out: `test_engine_env_is_exactly_the_allowlist`. The engine
  ignores `NODE_OPTIONS` even when set: `test_node_options_is_not_honoured`.
- **The engine touches only what you name.** It runs under Node's permission
  model, reading the roots you name and writing the directories you name. It
  starts no child process and no worker. This holds without PCL's own loader:
  `test_engine_cannot_read_outside_allowed_roots_even_with_loader_confinement_removed`.
- **The engine dies with your process.** On Windows it runs inside a Job Object
  that ends it and its children:
  `test_job_object_kills_engine_and_children_on_parent_kill`. A dead engine
  fails every call in flight (`ENGINE_EXITED`) and is never restarted in
  silence: `test_engine_crash_fails_pending_calls_closed`. The POSIX
  counterpart runs in CI only.
- **The channel is strict.** A line on the engine's stdout that is not a
  protocol frame, or a frame over 4 MiB, stops the engine:
  `test_non_protocol_line_stops_engine`,
  `test_oversized_engine_frame_fails_closed`.
- **The binary is checked before every launch.** It is hashed against
  `engine-manifest.json` and launched by absolute path, without a shell:
  `test_tampered_engine_digest_refused`,
  `test_engine_launched_by_absolute_path_without_shell`. This detects a
  corrupt or partial install and a mix of versions. It does **not** stop
  someone who can write to the package directory, who can rewrite the
  manifest too. The integrity that holds is the one checked at install:
  `pip install --require-hashes`.
- **A stale generated module is refused.** `test_a_stale_generated_module_is_refused`.
- **The audit log names the engine.** A program with an audit log writes it
  under the permission model, through `O_SYNC` since `fsync` is disabled
  there. The log records the engine's digest and never the caller in clear:
  `test_the_audit_log_directory_is_written_by_the_engine`. A run that does
  not complete keeps its checkpoint: `test_workflow_checkpoints_are_kept_by_the_engine`.
- **Costs are counted per call.** `await rt.costs()` returns counters and
  identifiers, never a prompt, an answer or a caller:
  `test_costs_count_every_provider_call_of_the_session`.
- **The remote runtime is strict about transport.** It refuses plain HTTP
  beyond loopback and a server that offers only TLS 1.2. It never forwards
  `Authorization` across origins on a redirect, and never shows the token:
  `test_remote_refuses_plain_http_beyond_loopback`,
  `test_remote_refuses_a_tls12_only_server`,
  `test_redirect_never_forwards_authorization`,
  `test_token_never_in_repr_or_exception`.

## What is not there yet

Measured on 2026-12-20; each is a known gap, not a hidden one.

- **Not published.** No wheel is on PyPI. The PyPI name, the publishing
  account and the release environment are not set up.
- **No release engine can be built on the machines measured.**
  - A release engine needs an LTS Node that has `node --build-sea`.
  - Node 24.21.0 (LTS) has no `--build-sea`.
  - Node 26.8.1 has it, but is not an LTS release.
- **Missing operations.**
  - A budget shared between two runtimes: the engine has no reservation
    callback for it.
  - `pcl_sdk.registry.install` is refused by the engine.
- **Durable writes need Node 26 on Windows.** Node's permission model disables
  `fsync`, so the engine writes its audit log and checkpoints with `O_SYNC`.
  Node defines `O_SYNC` on Windows only from version 26. An engine built on an
  older Node therefore refuses a durable write on Windows rather than make one
  that is not durable. Without an audit log, the engine refuses what needs one:
  - agent instantiation;
  - a persona at a risk level that requires auditing, or autonomous;
  - a persona that declares `audit_level`.
- **Only `win32-x64` has been run.** The other platform wheels (Windows
  arm64, macOS, Linux glibc and musl) are defined in CI and have not run.
- **pyright** has not been run.
