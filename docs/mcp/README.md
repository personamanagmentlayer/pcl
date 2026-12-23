# PCL and the Model Context Protocol

`pcl serve mcp <file.pcl>` compiles a PCL file and serves its personas, teams
and workflows to an MCP client over **stdio**. This page is the reference for
what that server speaks. For setup, see the
[MCP Integration Guide](../MCP_INTEGRATION_GUIDE.md), which also covers client
configuration (Claude Code, Claude Desktop, Cursor, VS Code).

Facts below were checked against the code and by running the launcher on
2026-10-17, and re-checked against the current build on 2026-12-18.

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
pcl serve mcp <file.pcl> [--provider <type>] [--model <model>] \
  [--provider-name <name>=<type>]... [--tier <tier>=<model>]... \
  [--verifiers <path|id=builtin[:args]>]... [--workspace <dir>] [--strict] \
  [--max-message-bytes <n>] [--audit <dir>] \
  [--signatures <file.sig>]... [--trusted-signer <label>=<public-key.pem>]... \
  [--require-hybrid] [--approve-via-client [--approver-role <role>]...] \
  [--allow-agent-approval]
```

`<type>` is one of `anthropic`, `openai`, `gemini`, `mistral`, `deepseek`,
`groq`, `cohere`, `azure`, `bedrock` or `ollama` (verified 2026-12-18,
`PROVIDER_TYPES` in `src/cli/commands/run.ts`). `--provider-name` attaches an
additional, named provider of a given type for a persona's `providers { }`
block to select — see [the command line](../providers/README.md#from-the-command-line)
in the Providers guide.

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
- `--max-message-bytes <n>` is the longest message read from stdin, 4 MiB by
  default and 160 MiB at most. A message is buffered whole before it is
  parsed, so this is memory one call may hold; a longer one is discarded and
  answered `-32700`. Raise it to send images larger than about 3 MiB in all.

### Provider

Credentials are read from the environment only, never from arguments. With
no `--provider`, the server auto-detects from `ANTHROPIC_API_KEY` or
`OPENAI_API_KEY`. Any of the other eight types needs `--provider <type>`
(or a persona's `providers { }` block plus `--provider-name`) and its own
environment variable: `GOOGLE_API_KEY` (gemini), `MISTRAL_API_KEY`,
`DEEPSEEK_API_KEY`, `GROQ_API_KEY`, `COHERE_API_KEY`, `AZURE_OPENAI_API_KEY`
(azure), `AWS_REGION` plus AWS's own credential chain (bedrock), or nothing
required at all — `OLLAMA_BASE_URL` optional — for a local `ollama` server
(verified 2026-12-18, `PROVIDER_ENVIRONMENT` in `src/cli/commands/run.ts`).

Without a key the server still starts and serves **discovery only**:
`persona_execute`, `team_execute` and `workflow_run` are not offered, and
stderr says so:

```
No provider: set ANTHROPIC_API_KEY or OPENAI_API_KEY, or name one with --provider, to offer persona_execute, team_execute and workflow_run. Serving discovery only.
```

### Audit, signatures and approvals

A persona's risk level is held at load here as everywhere
([E_SEMANTIC_091](../reference/ERROR-CODES.md#e_semantic_091-risk-requirement-unmet)):

- `--audit <dir>` writes the sealed audit log, as for `pcl run`; every level
  from `high` up is refused at load without one.
- `--signatures` / `--trusted-signer` / `--require-hybrid`, as for `pcl run`:
  given, every persona must verify; a `critical` one never loads without them.
- stdio is the protocol, so no terminal is asked. With `--approve-via-client`,
  an approval is put to the client's user as an MCP **elicitation**
  (`elicitation/create`, revision `2025-06-18`): a form with one field,
  `decision: "approve" | "refuse"`. `PCL_AUDIT_SALT` is required (the user is
  recorded as a pseudonym); `--approver-role` declares, at start, the roles
  that user holds, self-attested; a role nobody declared is refused without a
  question. Only an explicit approve approves: a decline, a dismissal, a
  malformed answer, a timeout, or a client that did not declare elicitation
  refuse. It trusts the client to show the form to a human and not to its
  model — PCL cannot check that, so it is opt-in and the log says
  `attestation: "self"`.
- `--allow-agent-approval` opens `agent(P)` deciders, as for `pcl run`.

Without an approver, a program that declares a human approval is refused at
load, and stderr says to pass `--approve-via-client`.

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

| Tool              | Arguments                                               | Offered         |
| ----------------- | ------------------------------------------------------- | --------------- |
| `persona_list`    | none                                                    | always          |
| `persona_get`     | `persona`                                               | always          |
| `team_list`       | none                                                    | always          |
| `team_get`        | `team`                                                  | always          |
| `workflow_list`   | none                                                    | always          |
| `persona_execute` | `persona`, `input`, `args`?, `images`?                  | with a provider |
| `team_execute`    | `team`, `input`, `images`?                              | with a provider |
| `workflow_run`    | `workflow`, `input` or `input_json`, `args`?, `images`? | with a provider |

Arguments are validated before anything runs:

- every required argument must be present;
- strings must be strings (no coercion);
- names are 1 to 256 characters; `input` is 1 to 1,048,576 characters;
- any undeclared argument is refused with JSON-RPC error `-32602`;
- `images` is a list of at most 20 MCP image contents, `{ "type": "image",
"data": "<base64>", "mimeType": "image/png" | "image/jpeg" | "image/webp" }`
  — the shape MCP gives an image wherever it carries one, since MCP defines no
  image _argument_. Inline bytes only, never a URL; `annotations` and `_meta`
  are refused rather than ignored. Each image is at most 5 MiB decoded and
  8000 pixels a side, and its bytes must be what `mimeType` says (a tool
  error naming the rule otherwise). The images go to the persona, every
  member of the team, every persona and team the workflow invokes; a target
  with a model that cannot be shown images answers the tool error `The images
were refused: a model the call would reach cannot be shown images.` before
  any model is called — the provider is named only in the server's log.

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
configuration and statistics). A persona's configuration includes its
[`meta { }`](../reference/LANGUAGE.md#metadata-meta) — author, `authorEmail`,
organization, license and dates as the file states them — so a client that
reads the resource sees them; leave a key out of the file to keep it from
clients:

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
- `elicitationApprover({ roles, salt, user, server, saltName?, roleOption? })` -
  the approver `pcl serve mcp --approve-via-client` installs, for a host that
  serves `PclServer` itself: returns `{ approver, pseudonym, roles }`, or
  `{ unavailable }` (no salt of at least 16 bytes, a role that is not a role
  name). `server` is a function, because the runtime is built before the
  server; the rules and the trust are those of the section above. A server
  also answers `PclMcpServer.clientDeclares(capability)` and
  `requestClient(method, params, signal)`, the requests it sends the client.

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

A hand-built server that runs a program needing approvals, an audit log or
signatures gives them to `createRuntime` itself:

```typescript
import { createAuditLog, DirectoryAuditSink } from '@pcl/sdk';
import { createRuntime } from '@pcl/sdk/runtime';
import { elicitationApprover, PclServer, StdioTransport } from '@pcl/sdk/mcp';

let server: PclServer | null = null;
const built = elicitationApprover({
  roles: ['ops'],
  salt: process.env.PCL_AUDIT_SALT,
  user: 'the-operator',
  server: () => server,
});
if ('unavailable' in built) throw new Error(built.unavailable);

const runtime = createRuntime({
  approvals: built.approver,
  audit: createAuditLog({ sink: new DirectoryAuditSink('audit') }),
  // signatures, trustedSigners, requireSignatures — as for any host
});
runtime.load(program);
server = new PclServer({ name: 'my-pcl', version: '1.0.0', runtime });
await server.start(new StdioTransport());
```

The package ships no **server-side** HTTP transport: `StreamableHttpTransport`
is a client. A host that serves MCP over HTTP writes its own `McpTransport`
for `PclServer`; the approver works the same over it, since it asks through
the server, not through the transport.

## See also

- [MCP Integration Guide](../MCP_INTEGRATION_GUIDE.md) — configuring `pcl serve mcp` in a client, and checking it by hand.
- [The Providers guide](../providers/README.md) and [provider troubleshooting](../providers/troubleshooting.md) — the provider `pcl serve mcp` uses for `persona_execute`, `team_execute` and `workflow_run` is attached from the environment, auto-detected from `ANTHROPIC_API_KEY`/`OPENAI_API_KEY` or named with `--provider`; these guides cover keys, models and provider errors across all ten provider types.
- [MCP specification](https://modelcontextprotocol.io/)
