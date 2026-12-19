# Using PCL from Claude Code and other MCP clients

`pcl serve mcp` is a stdio MCP server. A client starts it as a child process
and talks JSON-RPC over its stdin and stdout. What the server offers is
specified in the [MCP reference](./README.md); this page covers wiring it to a
client.

Verified by running the launcher on 2026-10-17. Nothing here was exercised
against a real Claude Code, Claude Desktop, Cursor or VS Code session (this
host has no route to any of them): the client side below is the command form
the launcher expects, not a recording of a client run.

## Claude Code

```bash
claude mcp add pcl -- pcl serve mcp /absolute/path/to/team.pcl
```

To give the server a provider, put the key in its environment. Use the
client's own mechanism for environment variables on an MCP server, or the
configuration form below.

## Any client with an MCP configuration file

The command (`pcl serve mcp <file>`) is the same everywhere, but the
**configuration file's shape is not** — Claude Code, Claude Desktop and
Cursor read `mcpServers` at the root; VS Code reads `servers` instead, and
each entry names a `type`. Do not reuse one client's block for another.

**Claude Code / Claude Desktop / Cursor:**

```json
{
  "mcpServers": {
    "pcl": {
      "command": "pcl",
      "args": ["serve", "mcp", "/absolute/path/to/team.pcl"],
      "env": { "ANTHROPIC_API_KEY": "<your key>" }
    }
  }
}
```

**VS Code** (`.vscode/mcp.json`):

```json
{
  "servers": {
    "pcl": {
      "type": "stdio",
      "command": "pcl",
      "args": ["serve", "mcp", "${workspaceFolder}/team.pcl"],
      "env": { "ANTHROPIC_API_KEY": "<your key>" }
    }
  }
}
```

If `pcl` is not on the `PATH` the client uses, run it through `npx` with the
**package pinned**, not the bare command — `npx pcl` lets `npx` resolve
`pcl` to whatever package currently publishes a binary of that name, which
is a real supply-chain risk, not a hypothetical one:

```json
{
  "command": "npx",
  "args": [
    "-y",
    "-p",
    "@pcl/sdk",
    "pcl",
    "serve",
    "mcp",
    "/absolute/path/to/team.pcl"
  ]
}
```

- Use an absolute path to the PCL file: the client picks the working
  directory.
- `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` is the only way to give the server a
  provider. Without one it serves discovery only (`persona_list`,
  `persona_get`, `team_list`, `team_get`, `workflow_list`, and the
  `pcl://persona/<name>` / `pcl://team/<name>` resources).
- With a key, `persona_execute`, `team_execute` and `workflow_run` are offered
  too.
- Do not commit a configuration file that contains a key.

## Choosing the provider and model

```bash
pcl serve mcp team.pcl --provider anthropic --model <model>
pcl serve mcp team.pcl --tier <tier>=<model>
```

`--provider` names a provider whose key must be in the environment, otherwise
the launcher exits with code 2.

## Checking the server by hand

The server reads one JSON-RPC message per line on stdin. This is the whole
check, with no provider:

```bash
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"team_list","arguments":{}}}' \
  | pcl serve mcp team.pcl
```

stdout carries the JSON-RPC answers; the "No provider" notice and the
"serving ..." line go to stderr. The server stops when stdin closes.

## Troubleshooting

See the table in the [MCP Integration Guide](../MCP_INTEGRATION_GUIDE.md#troubleshooting).
