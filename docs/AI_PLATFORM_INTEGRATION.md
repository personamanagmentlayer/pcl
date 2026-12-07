# PCL Integration with AI Platforms

## Overview

This guide states what PCL provides for connecting AI platforms and assistants, and where that stops.

---

## What PCL provides

PCL provides one integration: `pcl serve mcp <file.pcl>`, a Model Context
Protocol server over **stdio** (see the [MCP Integration Guide](./MCP_INTEGRATION_GUIDE.md)
and the [MCP reference](./mcp/README.md)). Any client that can launch an MCP
server as a child process and speak stdio can use it. Which third-party
products do so, and how each is configured, is that product's documentation to
state, not this repository's: nothing here was run against them.

Remote MCP over HTTP is not provided. The HTTP server started by
`pcl serve http` is the **artifact registry** API (artifacts, versions, search,
auth), not an MCP endpoint and not a persona-execution API: it has no route
that runs a persona.

## Configuring an MCP client

Every client that launches MCP servers takes the same command form in its MCP
configuration file:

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

If `pcl` is not on the client's `PATH`: `"command": "npx", "args": ["pcl", "serve", "mcp", "/absolute/path/to/team.pcl"]`.

For Claude Code: `claude mcp add pcl -- pcl serve mcp /absolute/path/to/team.pcl`.

Without `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` in the server's environment the
client sees the discovery tools only (`persona_list`, `persona_get`,
`team_list`, `team_get`, `workflow_list`); with one, `persona_execute`,
`team_execute` and `workflow_run` are offered too.

## Platforms that do not launch MCP servers

PCL offers them no integration. The `pcl serve http` registry does not run
personas, so it cannot stand in for one. A host that wants to expose persona
execution over its own HTTP API builds that API around the runtime library; PCL
does not ship it.

---

## Additional Resources

- [MCP Integration Guide](./MCP_INTEGRATION_GUIDE.md)
- [MCP reference](./mcp/README.md)
- [MCP Protocol Spec](https://modelcontextprotocol.io)
