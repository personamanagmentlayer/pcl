# PCL and the Model Context Protocol

`pcl serve mcp <file.pcl>` compiles a PCL file and serves its personas, teams
and workflows to an MCP client over **stdio**. This page is the reference for
what that server speaks. For setup, see the
[MCP Integration Guide](../MCP_INTEGRATION_GUIDE.md); for client configuration
(Claude Code, Claude Desktop, Cursor, VS Code), see
[claude-code-integration.md](./claude-code-integration.md).

Facts below were checked against the code and by running the launcher on
2026-10-17.

## What is provided, and what is not

| Provided                                                                       | Not provided                                                      |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| stdio transport (the server side)                                              | Remote MCP over HTTP: only stdio is provided                      |
| Tools: `persona_list`, `persona_get`, `team_list`, `team_get`, `workflow_list` | Prompts (the server declares none)                                |
| Tools with a provider: `persona_execute`, `team_execute`, `workflow_run`       | Logging capability, resource subscriptions                        |
| Resources `pcl://persona/<name>`, `pcl://team/<name>`                          | A `shutdown` method (MCP ends a session by closing the transport) |
| Cancellation through `notifications/cancelled`                                 | JSON-RPC batches (refused)                                        |

A remote MCP server would need the MCP authorization flow (OAuth 2.1). That is
deferred to the Enterprise edition (user decision D2, 2026-10-17); nothing in
the open edition implements it.

## Launcher

```bash
pcl serve mcp <file.pcl> [--provider anthropic|openai] [--model <model>] \
  [--tier <tier>=<model>] [--verifiers <path>] [--workspace <dir>] [--strict]
```

The file is compiled exactly as `pcl run` compiles it: parse, semantic
analysis, and the project's capability implementations. The result is loaded
into a runtime and served.

- **stdout carries JSON-RPC frames only.** Every human-readable line
  (diagnostics, warnings, the "serving ..." line) goes to stderr, so a client
  that reads stdout never sees text that is not a frame.
- **Stopping.** The server stops when the client closes stdin (exit 0), or on
  Ctrl+C / SIGTERM.
- **Exit codes.** `0` stopped; `1` failed (the file does not compile);
  `2` usage or configuration error (file not found, bad verifier
  configuration, a provider named with `--provider` whose key is missing).
- `--workspace <dir>` defaults to the directory of the PCL file.

### Provider

API keys are read from the environment only, never from arguments:
`ANTHROPIC_API_KEY` or `OPENAI_API_KEY`.

Without a key the server still starts and serves **discovery only**:
`persona_execute`, `team_execute` and `workflow_run` are not offered, and
stderr says so:

```
No provider: set ANTHROPIC_API_KEY or OPENAI_API_KEY to offer persona_execute, team_execute and workflow_run. Serving discovery only.
```

## Protocol

Revisions spoken: `2025-06-18` (preferred) and `2024-11-05`. A client that asks
for another revision is answered with `2025-06-18` and decides whether to
continue.

Real handshake against a two-persona, one-team file, no provider
(2026-10-17, `pcl` 26.2.2):

```json
{
  "jsonrpc": "2.0",
  "result": {
    "protocolVersion": "2025-06-18",
    "capabilities": {
      "tools": { "listChanged": false },
      "resources": { "subscribe": false, "listChanged": false }
    },
    "serverInfo": { "name": "pcl", "version": "26.2.2" },
    "instructions": "Each persona, team and workflow of a PCL program is available here. ..."
  },
  "id": 1
}
```

## Tools

| Tool              | Arguments           | Offered         |
| ----------------- | ------------------- | --------------- |
| `persona_list`    | none                | always          |
| `persona_get`     | `persona`           | always          |
| `team_list`       | none                | always          |
| `team_get`        | `team`              | always          |
| `workflow_list`   | none                | always          |
| `persona_execute` | `persona`, `input`  | with a provider |
| `team_execute`    | `team`, `input`     | with a provider |
| `workflow_run`    | `workflow`, `input` | with a provider |

Arguments are validated before anything runs:

- every required argument must be present;
- strings must be strings (no coercion);
- names are 1 to 256 characters; `input` is 1 to 1,048,576 characters;
- any undeclared argument is refused with JSON-RPC error `-32602`.

Failures inside a tool come back as a tool result with `isError: true`. The
client never receives an internal error message, a file path or a stack.

```json
{"jsonrpc":"2.0","result":{"content":[{"type":"text","text":"Persona not found: Nope"}],"isError":true},"id":3}
{"jsonrpc":"2.0","error":{"code":-32602,"message":"Unknown argument \"x\" for persona_get"},"id":4}
```

`notifications/cancelled` cancels a running call; a running workflow is
aborted.

## Resources

One resource per loaded persona and team, `application/json` (the
configuration and statistics):

- `pcl://persona/<name>`
- `pcl://team/<name>`

`resources/list` lists them; `resources/templates/list` returns the templates
`pcl://persona/{name}` and `pcl://team/{name}`. An unknown URI answers
JSON-RPC `-32002`.

## Library API

`@pcl/sdk/mcp` (also re-exported from `@pcl/sdk`):

- `PclServer` - `new PclServer({ name, version, runtime, execution?, workspace?, title?, instructions?, log? })`;
  `await server.start(transport)`; `server.onStop(listener)`; `await server.stop()`;
  `server.handleMessage(message)`. `execution` defaults to `true`; pass `false`
  when the runtime has no provider.
- `PclMcpServer` - the protocol layer. `registerTool(tool, handler)` with
  `handler: async (args, { signal }) => ({ content: [{ type: 'text', text }], isError? })`;
  tool names must match `^[A-Za-z0-9_-]{1,64}$`; `inputSchema` properties may
  only be of type `string`, `number`, `integer`, `boolean` or `object`.
  `registerResource(resource, read)` and
  `registerResourceTemplate(template, { list, read })`.
- `StdioTransport` - `new StdioTransport({ input?, output?, maxMessageBytes?, debug? })`;
  `maxMessageBytes` defaults to 4 MiB.
- `StreamableHttpTransport` - **client side only**, to connect a `PclMcpClient`
  to a remote MCP server: `new StreamableHttpTransport({ url, headers?, maxResponseBytes?, fetch? })`.
  `https` only, except `http` to `localhost` / `127.0.0.1`.
- `PclMcpClient` - `new PclMcpClient({ name, version, requestTimeoutMs? })`,
  `connect(transport)`, `listTools()`, `callTool(name, args)`, `listResources()`,
  `readResource(uri)`, `listPrompts()`, `getPrompt(name, args?)`, `disconnect()`.

`HttpSseTransport` no longer exists: it targeted endpoints that no MCP server
exposes.

A hand-built server (prefer `pcl serve mcp`; this is for hosts that must own
the runtime):

```typescript
import { readFileSync } from 'node:fs';
import { parse } from '@pcl/sdk/parser';
import { createRuntime } from '@pcl/sdk/runtime';
import { PclServer, StdioTransport } from '@pcl/sdk/mcp';

const parsed = parse(readFileSync('team.pcl', 'utf8'));
// parse() returns ok: true even when it produced diagnostics: check value.errors.
if (!parsed.ok || parsed.value.errors.length > 0)
  throw new Error('team.pcl does not parse');

const runtime = createRuntime();
runtime.load(parsed.value.program);

const server = new PclServer({
  name: 'my-pcl',
  version: '1.0.0',
  runtime,
  execution: false, // no provider attached
  log: (line) => process.stderr.write(line + '\n'),
});
await server.start(new StdioTransport());
```

Run on 2026-10-17 against a file with one team, `team_list` answered
`Available Teams:\n- Review (2 members, merge: chain)`. This form does not run
the semantic analyzer or load the project's capability implementations; the
launcher does.

## See also

- [Claude Code integration](./claude-code-integration.md) — configuring `pcl serve mcp` as a Claude Code server.
- [Provider examples](../providers/examples.md) and [provider troubleshooting](../providers/troubleshooting.md) — the provider `pcl serve mcp` uses for `persona_execute`, `team_execute` and `workflow_run` is attached from `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`; these guides cover keys, models and provider errors.
- [MCP specification](https://modelcontextprotocol.io/)
