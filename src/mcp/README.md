# src/mcp

> Model Context Protocol server, client and transports: exposes PCL personas, teams and workflows as MCP tools and resources for Claude Code, Cursor, VS Code and other MCP-compatible clients. Reachable only through `src/index.ts`'s wholesale re-export — there is no `pcl mcp` CLI subcommand and no bin entry.

## Role in the pipeline

Off to the side of the compiler and runtime, an integration surface: `PclMcpServer` (in `server/pcl-server.ts`) wraps a `src/runtime` `Runtime` instance and exposes its personas/teams/workflows as MCP tools and resources, so an MCP client can invoke a PCL persona the way it would invoke any other MCP tool.

## Entry points

`src/mcp/index.ts` re-exports, wholesale, `types/index.ts`, `server/index.ts` (which itself re-exports `server.ts` and `pcl-server.ts`), `client/index.ts`, and `transports/index.ts`. The two names that matter: `PclMcpServer`/`PclServerConfig` (`server/pcl-server.ts` — the PCL-aware server) and the lower-level `McpServer`-style class in `server/server.ts` it is built on.

## Consumed by

`src/index.ts` only (`export * from './mcp'` at `src/index.ts:191`) — no other file in `src/` imports anything from this directory. `server/pcl-server.ts` itself imports `Runtime`, `PersonaInstance`, `TeamInstance` from `src/runtime/index.ts`, so the dependency direction is mcp → runtime, never the reverse.

## Depends on

`src/runtime/index.ts` (type-only and value imports for `Runtime`/`PersonaInstance`/`TeamInstance`), and its own sibling `types/mcp.ts`/`types/jsonrpc.ts` for the MCP/JSON-RPC wire shapes. No dependency on the compiler phases.

## Key files

| group          | files                                                                         | notes                                                                                                                                                 |
| -------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Server**     | `server/server.ts` (374), `server/pcl-server.ts` (615), `server/index.ts` (8) | `server.ts` is the protocol-level MCP server; `pcl-server.ts` is the PCL-specific layer on top, translating `Runtime` state into MCP tools/resources. |
| **Client**     | `client/client.ts` (357), `client/index.ts` (7)                               | An MCP client implementation — for a PCL process to _consume_ another MCP server, the mirror capability to the server above.                          |
| **Transports** | `transports/{stdio,http-sse}.ts`, `transports/index.ts`                       | stdio and HTTP/SSE transport implementations for the server/client above.                                                                             |
| **Types**      | `types/{mcp,jsonrpc}.ts`, `types/index.ts`                                    | MCP resource/tool-call shapes and the underlying JSON-RPC envelope.                                                                                   |

## Declared but unconsumed

Not in the sense of dead exports — everything here is reachable through the wholesale `src/index.ts` re-export and is individually tested. The gap is at the integration layer: no CLI subcommand (`pcl mcp ...`) and no `bin` entry start an MCP server, and there is no `./mcp` exports subpath either — the **only** way a package consumer reaches any of this is importing the main `.` entry point and finding `PclMcpServer` among everything else `pcl-lite` exports wholesale. A host wanting to run PCL as an MCP server today must write that wiring themselves; PCL ships the pieces, not the assembled server process.

## Published surface

Reachable via the `.` entry (`src/index.ts`'s `export * from './mcp'`), since `src/index.ts` is itself re-exported at the package's main `.` export. Not a `tsup` build entry of its own (not in the `build` script's entry list — it is pulled in only as part of bundling `src/index.ts`), and no `./mcp` exports subpath, so a consumer cannot `import 'pcl-lite/mcp'` directly; they must go through `pcl-lite` itself.

## Tests

`tests/mcp/*`: `client/client.test.ts`, `mcp-server.test.mjs`, `server/{pcl-server,server}.test.ts`, `transports/{http-sse,stdio}.test.ts`, `types/{jsonrpc,mcp}.test.ts`. Each piece is unit-tested; there is no integration test proving an actual MCP client can discover and invoke a `pcl-lite`-hosted persona end to end through a real process, consistent with there being no shipped process to run.

## Invariants and gotchas

- The dependency direction is strictly mcp → runtime. `server/pcl-server.ts` reads `Runtime`/`PersonaInstance`/`TeamInstance` to build its tool/resource list; the runtime has no knowledge of MCP and must not acquire one — adding an MCP-specific branch inside `src/runtime` would invert this and couple the execution engine to one integration surface.
- There is exactly one MCP server implementation layered as protocol (`server.ts`) + PCL translation (`pcl-server.ts`); a new integration need belongs in `pcl-server.ts`, not in a parallel server file, since the protocol layer should stay PCL-agnostic.
- Because the only consumer of this directory is the wholesale `export *` in `src/index.ts`, every name exported here becomes part of the main package entry's surface — adding an export here has the same public-API weight as adding one directly to `src/index.ts`, and should be reviewed that way.
