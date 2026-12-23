# src/mcp

> Model Context Protocol server, client and transports. `pcl serve mcp <file>` (ADR-033) serves the personas, teams and workflows of a PCL file to an MCP client over stdio. Revisions spoken: 2025-06-18 (preferred) and 2024-11-05.

## Role in the pipeline

An integration surface beside the runtime: `PclServer` (`server/pcl-server.ts`) wraps a loaded `Runtime` and exposes it as MCP tools and resources. The dependency direction is mcp → runtime only.

## Entry points

- `pcl serve mcp <file>` — `src/cli/commands/serve.ts` compiles the file as `pcl run` does, builds the runtime, and runs `PclServer` over `StdioTransport`. stdout carries JSON-RPC frames only; every `console` writer is pointed at stderr for the life of the server.
- `@pcl/sdk/mcp` — the `./mcp` exports subpath (a `tsup` entry), and the same names through `src/index.ts`'s `export * from './mcp'`.

## Layers

| file                                 | role                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/server.ts` (`PclMcpServer`)  | protocol: JSON-RPC envelope validation, lifecycle and revision negotiation, capabilities derived from what is registered, tool argument validation (no coercion, undeclared fields refused), cancellation (`notifications/cancelled`), resources and URI templates, fixed error messages (internal detail goes to `log`, never to the client) |
| `server/pcl-server.ts` (`PclServer`) | PCL tools — `persona_list`, `persona_get`, `team_list`, `team_get`, `workflow_list`, and with a provider `persona_execute`, `team_execute`, `workflow_run` — and resources `pcl://persona/{name}`, `pcl://team/{name}`                                                                                                                        |
| `transports/stdio.ts`                | newline-delimited JSON over a pair of streams, bounded line length (4 MiB), parse errors reported, close reported                                                                                                                                                                                                                             |
| `transports/streamable-http.ts`      | **client-side** Streamable HTTP transport, for `PclMcpClient` to reach a remote server (https, or http to loopback)                                                                                                                                                                                                                           |
| `client/client.ts` (`PclMcpClient`)  | MCP client: lifecycle, revision check, answers `ping`, cancels on timeout                                                                                                                                                                                                                                                                     |
| `types/{mcp,jsonrpc}.ts`             | wire shapes; `McpMethod` lists exactly the methods served or sent                                                                                                                                                                                                                                                                             |

## Not provided

A remote MCP **server** over HTTP: it would need the MCP authorization flow (an OAuth 2.1 resource server), and SSO/OIDC is deferred to the Enterprise edition (decision D2 of 2026-10-17). Prompts, logging, subscriptions: not offered, not announced.

## Tests

`tests/mcp/**` (protocol, PCL tools against a scripted provider, transports, client) and `tests/cli/commands/serve.test.ts`, which also runs `pcl serve mcp` as a real child process and checks that every stdout line is a JSON-RPC frame.

## Invariants and gotchas

- Never write to stdout from anything reachable by `pcl serve mcp`; the redirect covers `console`, not direct `process.stdout.write`.
- A tool is only registered with a schema the server can enforce (`assertEnforceableSchema`), and only with a name clients forward to a model (`^[A-Za-z0-9_-]{1,64}$`).
- The execution tools are offered only when a provider is attached: the runtime otherwise refuses every call (`WorkflowConfigurationError`), and a tool that can only fail is better absent. `persona_execute` also refuses a persona without a provider itself (`NO_PROVIDER`, through `executeEntry`), before activation and before any call.
- `persona_execute`, `team_execute` and `workflow_run` take `images`: MCP image content `{ type: "image", data, mimeType }`, at most 20, validated by the schema (an array needs `items` and `maxItems`; a closed object refuses undeclared members) and then by the runtime's image validator (ADR-063, ADR-064). A target that cannot be shown images answers `IMAGES_REFUSED`'s fixed sentence, the provider named only in the server log.
- A capability is announced only when something serves it; `McpMethod` must not grow a member nothing answers or sends.
