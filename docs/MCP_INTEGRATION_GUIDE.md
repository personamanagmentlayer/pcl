# MCP Integration Guide

Serve the personas, teams and workflows of a PCL file to an MCP client with
one command. The server speaks MCP over **stdio**; remote MCP over HTTP is not
provided. The protocol details (tools, resources, errors, library API) are in
the [MCP reference](./mcp/README.md).

This is the one page for wiring a client; the [MCP reference](./mcp/README.md)
specifies what the server offers. Verified by running the launcher on
2026-10-17, re-verified 2026-12-20 (`pcl serve mcp` exchanging the JSON-RPC
lines of [Checking the server by hand](#checking-the-server-by-hand)). Nothing
here was exercised against a real Claude Code, Claude Desktop, Cursor or VS Code
session — this host has no route to any of them — so the client blocks below
are the command form the launcher expects, not a recording of a client run.

## 1. Write a PCL file

`team.pcl`:

```pcl
persona Analyst {
  description: "Reads data and reports what it shows"
  intent: "Analyse the input and report the findings."
  tone: "precise"
}

persona Critic {
  description: "Challenges conclusions"
  intent: "Find the weakest claim in the input."
  tone: "direct"
}

team Review {
  members: [Analyst, Critic]
  merge: chain
}
```

## 2. Start the server

```bash
pcl serve mcp team.pcl
```

`pcl` is the binary of the `@pcl/sdk` package. The file is compiled exactly as
`pcl run` compiles it. Without a provider key, stderr says:

```
No provider: set ANTHROPIC_API_KEY or OPENAI_API_KEY, or name one with --provider, to offer persona_execute, team_execute and workflow_run. Serving discovery only.
pcl serve mcp: serving team.pcl over stdio (2 persona(s), 1 team(s), 0 workflow(s))
```

The process then waits for an MCP client on stdin and stops when the client
closes it. You normally do not run it by hand: the client starts it (step 3).

### Execution needs a provider

Set `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` in the environment of the server
process. Keys are never read from arguments. With a key, `persona_execute`,
`team_execute` and `workflow_run` are offered in addition to the five discovery
tools. Choose with `--provider <type>` — one of `anthropic`, `openai`,
`gemini`, `mistral`, `deepseek`, `groq`, `cohere`, `azure`, `bedrock` or
`ollama` (10 total, `src/cli/surface.ts`) — `--model <model>` and
`--tier <tier>=<model>`; naming a provider whose key is missing exits with
code 2.

## 3. Configure the client

The command itself is the same everywhere (`pcl serve mcp <file>`), but the
**configuration file's shape differs by client** — do not copy one client's
block into another's config.

**Claude Code, Claude Desktop and Cursor** read `mcpServers` at the root:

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

**VS Code** (`.vscode/mcp.json`) reads `servers` at the root instead, and each
entry names its `type`:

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

If `pcl` is not on the client's `PATH`, run it through `npx` — but pin the
**package**, not just the bin name, so `npx` cannot resolve `pcl` to some
other package that happens to publish a binary of that name (a supply-chain
risk, not a hypothetical one: `npx <bare-command>` has been used this way
against real projects):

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

Use an absolute path for the PCL file: the client chooses the working
directory. Omit `env` to serve discovery only. Do not commit a configuration
file that contains a key. For Claude Code:

```bash
claude mcp add pcl -- pcl serve mcp /absolute/path/to/team.pcl
```

and give the server its key through the client's own mechanism for an MCP
server's environment, or the configuration form above.

### Checking the server by hand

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

## 4. What the client sees

Real answers from the file above, no provider, 2026-10-17:

```
persona_list  ->  Available Personas:
                  - Analyst (inactive)
                  - Critic (inactive)
team_list     ->  Available Teams:
                  - Review (2 members, merge: chain)
resources     ->  pcl://persona/Analyst, pcl://persona/Critic, pcl://team/Review
```

A tool failure is a tool result with `isError: true` (for example an unknown
persona: `Persona not found: Nope`); an undeclared argument is a JSON-RPC
`-32602` error.

## Troubleshooting

| Symptom                                           | Cause                                                                             | Fix                                                                     |
| ------------------------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Client lists no `*_execute` / `workflow_run` tool | No provider key in the server's environment                                       | Add `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` to the client's `env` block |
| Server exits with code 1                          | The PCL file does not compile                                                     | Read stderr: the diagnostics are printed there                          |
| Server exits with code 2                          | File not found, bad verifier configuration, or `--provider` named without its key | Check the path (absolute), `--verifiers`, and the key                   |
| Client reports a protocol error                   | Something wrote non-JSON to stdout                                                | Diagnostics go to stderr; make sure nothing else prints on stdout       |
| Session ends                                      | The client closed stdin: this is the normal end of an MCP session                 | Nothing to fix                                                          |

## Building your own server

Prefer `pcl serve mcp`. A host that must own the runtime can use
`PclServer` and `StdioTransport` from `@pcl/sdk/mcp`; a complete
example, run on 2026-10-17, is in the [library section of the reference](./mcp/README.md#library-api).

## Related

- [Persona Building Guide](./PERSONA_BUILDING_GUIDE.md)
- [Skills Integration](skills/SKILLS_INTEGRATION_GUIDE.md)
