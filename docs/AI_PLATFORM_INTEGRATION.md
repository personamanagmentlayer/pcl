# Connecting PCL to other software

PCL offers three surfaces to software outside it. Each is a different trust
model, so pick by **who calls** and **who holds the runtime**:

| Surface                                                                             | Who calls it                                                                                        | Runs personas?                                                      | Where it is documented                                                                |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `pcl serve mcp <file.pcl>` — an MCP server over **stdio**                           | an MCP client that launches it as a child process (Claude Code, Claude Desktop, Cursor, VS Code, …) | yes, with a provider key in its environment; discovery only without | [MCP Integration Guide](./MCP_INTEGRATION_GUIDE.md), [MCP reference](./mcp/README.md) |
| `POST /api/v1/execute` — `pcl serve http --program`, off by default (ADR-049)       | one trusted service of yours holding one account's credential                                       | yes, with mandatory budgets, an audit log, TLS beyond loopback      | [Running personas over HTTP](./guides/EXECUTE-ROUTE.md)                               |
| `/api/v1/agents` — instantiating agents from templates, off by default (ADR-044 D8) | operators of a host that embeds the HTTP server beside its own runtime                              | no — it creates and retires agents; it runs no persona              | [below](#instantiating-agents-over-http-off-by-default)                               |

What is **not** provided:

- **Remote MCP.** There is no MCP endpoint over HTTP (ADR-071 was rejected; a
  remote MCP server is not built). The HTTP server `pcl serve http` starts is
  the **artifact registry** API (artifacts, versions, search, auth); the two
  routes above are the only ones beyond it, and both are off unless
  configured.
- **A per-platform integration.** Which third-party products launch stdio MCP
  servers, and how each is configured, is that product's documentation to
  state. Nothing here was run against them: this repository has no route to
  any of them. The client configuration shapes PCL documents are in the
  [MCP Integration Guide](./MCP_INTEGRATION_GUIDE.md#3-configure-the-client).
- **An endpoint for a platform's end users.** `POST /api/v1/execute` serves one
  integration of yours, not the public.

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
- [Running personas over HTTP](./guides/EXECUTE-ROUTE.md)
- [MCP Protocol Spec](https://modelcontextprotocol.io)
