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
auth), not an MCP endpoint. Two routes beyond it exist, both off by default:
`POST /api/v1/execute`, which runs the personas, teams and workflows of one
program for one trusted integration (`pcl serve http --program`, see the
[execution route guide](./guides/EXECUTE-ROUTE.md)), and the route that
**creates and retires agents** of templates for a host that embeds the server
(see [below](#instantiating-agents-over-http-off-by-default)), which runs no
persona.

## Configuring an MCP client

Every client that launches MCP servers runs the same command
(`pcl serve mcp <file>`), but **the configuration file's shape is not the
same across clients**. Claude Code, Claude Desktop and Cursor read
`mcpServers` at the root:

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

VS Code reads `servers` at the root instead, and each entry names a `type`:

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

If `pcl` is not on the client's `PATH`, pin the package when falling back to
`npx` — `npx pcl` alone lets `npx` resolve to any package that publishes a
`pcl` binary, which is a real supply-chain risk:
`"command": "npx", "args": ["-y", "-p", "@pcl/sdk", "pcl", "serve", "mcp", "/absolute/path/to/team.pcl"]`.

For Claude Code: `claude mcp add pcl -- pcl serve mcp /absolute/path/to/team.pcl`.

Without `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` in the server's environment the
client sees the discovery tools only (`persona_list`, `persona_get`,
`team_list`, `team_get`, `workflow_list`); with one, `persona_execute`,
`team_execute` and `workflow_run` are offered too.

## Platforms that do not launch MCP servers

PCL offers them no MCP integration. `pcl serve http --program` exposes
`POST /api/v1/execute` (ADR-049): one account, a list of targets, mandatory
budgets, an audit log and TLS beyond loopback — for a service of yours that
holds that account's credential, not for a platform's end users. See the
[execution route guide](./guides/EXECUTE-ROUTE.md).

## Instantiating agents over HTTP (off by default)

The registry server can let operators create named agents from the
[templates](./reference/LANGUAGE.md#agent-templates-slot) of a runtime over
HTTP (ADR-044 D8). The route does not exist unless the code that constructs
the server passes the runtime and the templates it may instantiate —
`new HTTPRegistryServer({ agents: { host: runtime, templates: ['Concierge'] } })`.

A host enables it by running the server from `@pcl/sdk/http` in its own
process, beside its own runtime:

```typescript
import { createRuntime } from '@pcl/sdk/runtime';
import { HTTPRegistryServer } from '@pcl/sdk/http';

const runtime = createRuntime({ audit }); // a keyed audit log (subjectSalt)
runtime.load(program);
const server = new HTTPRegistryServer({
  agents: { host: runtime, templates: ['Concierge'] },
});
await server.start();
```

`@pcl/sdk/http` carries the whole server: `HTTPRegistryServer` and
`serveHttp`, the router (`createRoutes`), the agent route
(`createAgentsRoute`), the account service and the authentication and role
middleware built on it (`createAccountService`, `createAuthMiddleware`,
`requireRole`), the roles (`ROLE_OPERATOR`, `ROLE_AGENT_OPERATOR`) and how
the environment designates them (`OPERATOR_ENV`, `AGENT_OPERATOR_ENV`;
`HTTPRegistryServer.getAccounts().seedOperatorAccount`). `pcl serve http`
never enables the agent route: the CLI's server holds no runtime, and an agent
it created could not be addressed by anything.

Enabled, every operation requires a token **and** the `agent-operator` role,
and each is authorized per object. `agent-operator` is a role of its own,
never implied by `operator`: the `operator` role opens the profiler, costs,
SLOs and detailed health, and a credential leaked from a dashboard must not
also be able to put text into an executed prompt. It is granted only to the
account `PCL_HTTP_AGENT_OPERATOR_USERNAME`, `_EMAIL` and `_PASSWORD` designate
(all three or none; created before the server listens, so nobody can register
the name first; no route grants it). The same account may be designated for
both roles, and then holds both:

| Operation                                          | Does                                                                                                            | Refused                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/agents/templates`                     | lists the templates the host listed, each as its family: slots, shapes, bounds, the intent with its typed holes | no agent and no value is ever listed                                                                                                                                                                                                                                                                                               |
| `POST /api/v1/agents` `{ template, agent, slots }` | instantiates the agent, attributed to the caller                                                                | a template the host did not list — **404**, exactly as one that does not exist; a refused value — **422** `SLOT_REFUSED` with the slot and the reason, never the value; a taken name — **409**, whoever holds it: agent names are one namespace per runtime, so give agents opaque names; `maxTemplateInstances` reached — **429** |
| `DELETE /api/v1/agents/:name`                      | retires the agent and erases its memory                                                                         | an agent another identity created — **404**, exactly as one that does not exist; a team holds it — **409**; its erasure or the audit log failed — **503**, the agent is not retired, and a second `DELETE` resumes it                                                                                                              |

Creations and retirements are limited **per caller** — 60 an hour by default,
`agents.rate` to change it — on top of the server's per-address limit;
exceeded: **429** `AGENT_RATE_LIMIT_EXCEEDED`. A request for a template the
host did not list is journalled under its caller (`persona:slot-refused`,
reason `template`): alert on it, it is a probe of the allow-list.

Every act is journalled with each value as a keyed digest, never in clear.
The agents this route creates are never served by the MCP server: its persona
tools and resources list, read and run the program's personas only.
A slot value cannot widen the agent's permissions; it is **not**
injection-proof. Copying text an end user typed into a slot reopens prompt
injection, bounded by the shape — this route is for operators, and a host
whose operators relay end-user text should not enable it.

---

## Additional Resources

- [MCP Integration Guide](./MCP_INTEGRATION_GUIDE.md)
- [MCP reference](./mcp/README.md)
- [MCP Protocol Spec](https://modelcontextprotocol.io)
