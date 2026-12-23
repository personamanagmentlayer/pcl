# pcl-sdk

PCL for Python: a native SDK around the single PCL engine. Install `pcl-sdk`, import `pcl_sdk`.

The engine (lexer, parser, semantic analysis, runtime) is one TypeScript implementation. It
runs as a **private subprocess** of your program, speaking `pcl.engine.v1` over stdio: no
port, no socket, no Node to install, and **nothing of PCL's semantics in Python**. What
Python adds is the host side, written natively: your providers, capabilities, verifiers,
approvers and stores are Python objects the engine calls, and every rule that governs a
call (arguments validated before a capability, its result after, gates, budgets, bounds)
stays the engine's.

```python
import pcl_sdk

async with pcl_sdk.Runtime.open("app.pcl", root=".", providers={"py": MyProvider()}) as rt:
    await rt.activate("Analyst")
    response = await rt.send("Analyst", "Summarize the incident", caller="alice")
    print(response.content)
```

A synchronous facade lives in `pcl_sdk.sync` (a private event loop on its own thread; the
extension points are plain `def`, run in a bounded thread pool). The two colours are never
mixed: the other one is refused when the runtime opens, naming the fix.

## What is in it

|                                                                  |                                                                                                                                                                                                          |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pcl_sdk.Runtime`                                                | the engine, locally: `send`, `send_via`, `send_to_team`, `stream`, `route`, `run_workflow`, `resume_workflow`, `run_state_machine`, `instantiate`, `retire`, `share`, `forget`, `events`, `observations` |
| `pcl_sdk.RemoteRuntime`                                          | the governed execution route of a `pcl serve http` (extra `remote`): HTTPS beyond loopback, TLS 1.3, no verification switch, no `caller`                                                                 |
| `pcl_sdk.RegistryClient`                                         | the registry's HTTP API (extra `remote`)                                                                                                                                                                 |
| `pcl_sdk.Runner`                                                 | what the two runtimes share                                                                                                                                                                              |
| `pcl_sdk.check`, `generate`, `evaluate`, `registry.*`            | one question to an ephemeral engine; twins in `pcl_sdk.sync`                                                                                                                                             |
| `Provider`, `Verifier`, `Approver`, `KnowledgeStore`, `Resolver` | extension points; capabilities are functions registered by mapping, never by decorator                                                                                                                   |
| `providers.builtin(...)`                                         | a provider **the engine** ships and calls, named by data; the key is a `Secret`                                                                                                                          |
| `AuditLog`, `DirectoryCheckpoints`, `MemoryStore`                | the engine's directory stores, configured as data                                                                                                                                                        |

Errors are raised, never returned: `PclError` with a closed `code`; the engine's taxonomy
(`PersonaArgumentError`, `GateFailedError`, ...) and the SDK's own (`EngineError`,
`UsageError`, `RemoteError`, `ProgramError`, `EventsOverflowError`). The text of an exception
raised in your extension point never crosses to the engine: only its type name does, and the
error a failed call raises carries your exception as its `__cause__`.

## Installing

Wheels are per platform and carry the engine in `pcl_sdk/_engine/`, verified against
`engine-manifest.json` before every launch. Said plainly: that check detects a corrupt or
partial install and a mix of versions; it does **not** defend against someone who can write
to the package directory, who could rewrite the manifest too. Install with
`pip install --require-hashes`.

The engine is launched with an explicit, minimal environment (never yours), under Node's
permission model with only the paths you name, and, on Windows, inside a Job Object that
ends it and its children with your process.

## Honest limits

- `pyright` has not been run on this code; `mypy --strict` has. With a generated module, bind
  the capabilities to an **annotated variable** before passing them: an inline dict literal for
  the `TypedDict`-typed parameter makes mypy answer "Cannot infer value of type parameter".
- A budget shared between two runtimes is not available (the engine has no reservation
  callback), and `registry.install` is refused by the engine today.
- Under Node's permission model, which disables `fsync`, the engine writes its audit log and
  checkpoints through `O_SYNC`. Node defines `O_SYNC` on Windows only from Node 26: an engine
  built on an older Node refuses a durable write there rather than make one that is not.
- A remote answer is the route's: text, tokens, duration; not a full `Response`.
