# Running personas over HTTP — `POST /api/v1/execute`

`pcl serve http` can run the personas, teams and workflows of one program for
one trusted integration: a service of yours that holds a credential you placed
in the server's environment. It is **off by default**, and it is not a public
endpoint for end users — it spends your model budget on every call.

This guide covers what the route needs, what it refuses, what it records, and
what to watch. The decision behind it, and the twelve conditions it is held
to, are ADR-049 (the ADRs and the runtime threat model are internal records,
not published in this repository). How this route compares with the MCP
server and the agent route is in
[Connecting PCL to other software](../AI_PLATFORM_INTEGRATION.md).

## What it needs

The route is mounted only when **all** of this is given. Given in part, the
server refuses to start (exit 2) and prints one block naming everything that
is missing — never a value.

| What                     | How                                                                                           | Why                                                                                                                        |
| ------------------------ | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| The program              | `--program <file>`                                                                            | What the route runs. It is compiled exactly as `pcl run` compiles it.                                                      |
| The targets              | `--allow <kind>:<name>`, repeatable (`persona:Reviewer`, `team:Panel`, `workflow:Release`)    | Only these run. There is no wildcard. A name the program does not declare, or declares as another kind, refuses the start. |
| Two budgets              | `--server-token-budget <n>` and `--invocation-token-budget <n>`                               | Every caller together, and one provider call. Required: the route never spends without an envelope.                        |
| An audit log             | `--audit <dir>` and `PCL_AUDIT_SALT` (16 bytes or more)                                       | Every call is journalled before it runs, its caller as a keyed pseudonym.                                                  |
| A provider               | `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` (and `--provider-name` for a provider the file names) | Without one every execution would be refused, so the server refuses to start instead.                                      |
| The executor             | `PCL_HTTP_EXECUTOR_USERNAME`, `_EMAIL`, `_PASSWORD`                                           | The one account the route answers.                                                                                         |
| A signing secret         | `JWT_SECRET`                                                                                  | Required in **every** environment once the route is configured — `NODE_ENV=test` included.                                 |
| TLS, beyond this machine | `PCL_HTTP_TLS_CERT`, `PCL_HTTP_TLS_KEY` (PEM files)                                           | With `--host` other than `127.0.0.1`/`::1`, the server terminates TLS 1.3 itself, or refuses to start.                     |

Optional bounds, each with a finite default:

| Option                                | Default           | What it bounds                                                                                                  |
| ------------------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------- |
| `--caller-token-budget <n>`           | the server budget | Tokens one caller may spend per window                                                                          |
| `--caller-budget-window <duration>`   | `1h`              | That window (sliding)                                                                                           |
| `--caller-rate <n>`                   | 30                | Executions one caller may start per minute                                                                      |
| `--timeout <duration>`                | `60s`             | Deadline of one execution; the provider call is aborted                                                         |
| `--max-concurrent <n>`                | 8                 | Executions in flight, all callers                                                                               |
| `--max-concurrent-per-caller <n>`     | 2                 | Executions in flight for one caller                                                                             |
| `--max-concurrent-provider-calls <n>` | 16                | Provider calls in flight, every execution together; a call waits for a free slot, reported as `pcl_scheduler_*` |
| `--max-image-bytes <n>`               | images refused    | Opens images: decoded bytes of every image of one call                                                          |
| `--max-images <n>`                    | 20                | Images in one call, with `--max-image-bytes`                                                                    |

A duration is `<n>ms`, `<n>s`, `<n>m` or `<n>h`. The input of one call is at
most 32 768 characters, and the body at most 64 KiB — plus, once images are
opened, the base64 size of `--max-image-bytes` and 256 bytes per image.

The body is read only once the caller is authenticated, holds `executor` and
has a slot of the in-flight bound: an anonymous caller is answered `401`
without its body being read, and a body whose `Content-Length` says it is
larger than the route reads is refused `413` unread, whoever sends it.

## A complete local run

```bash
export JWT_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
export PCL_AUDIT_SALT=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
export PCL_HTTP_EXECUTOR_USERNAME=integration
export PCL_HTTP_EXECUTOR_EMAIL=integration@example.com
export PCL_HTTP_EXECUTOR_PASSWORD='Change-Me-123'
export ANTHROPIC_API_KEY=...

pcl serve http --program team.pcl --allow persona:Reviewer --audit audit --server-token-budget 200000 --invocation-token-budget 8000
```

The banner says what is open:

```
  Execute:      POST /api/v1/execute, mounted — role executor only
    allow:      persona Reviewer
    reaches:    persona Reviewer
    budget:     200000 tokens in total, 8000 per invocation; 200000 per caller per 3600s
    bounds:     timeout 60s; 8 in flight, 2 per caller; 30 per caller per 60s; input 32768 characters
```

`reaches` lists every declaration a listed target can reach — a team's
members, a workflow's steps, a router's targets. Listing a team exposes what
its members say through it; read that line before you list one.

Then, from the integration:

```bash
TOKEN=$(curl -s http://127.0.0.1:3000/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"integration","password":"Change-Me-123"}' | jq -r .data.token)

curl -s http://127.0.0.1:3000/api/v1/execute \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"kind":"persona","target":"Reviewer","input":"Review this diff: ..."}'
```

```json
{
  "success": true,
  "data": {
    "kind": "persona",
    "target": "Reviewer",
    "output": "…",
    "usage": { "input": 812, "output": 240, "total": 1052 },
    "durationMs": 2310
  }
}
```

With an executor designated, an access token lives **15 minutes** unless
`JWT_EXPIRES_IN` says otherwise; more than one hour refuses the start. Sign in
again, or use `/api/v1/auth/refresh`.

## The request

```
{ "kind": "persona" | "team" | "workflow", "target": "<name>", "input": <text>, "request"?: { "topic"?, "tags"?, "priority"? }, "images"?: [ { "mediaType", "data" } ] }
```

- `input` is a non-empty string for a persona or a team; a string or a JSON
  object for a workflow, validated by the runtime against the workflow's
  declared input.
- `request` is the request metadata a router dispatches on, validated by the
  runtime.
- `images` is refused unless the server opened them (`--max-image-bytes`, or
  `execute.images` for a host). Each is `{ "mediaType": "image/png" |
"image/jpeg" | "image/webp", "data": "<base64>" }`: the bytes themselves,
  padded standard base64 with no `data:` prefix — never a URL, which is
  refused. At most 20 (or `--max-images`), 5 MiB decoded and 8000 pixels a
  side each, within `--max-image-bytes` together. Their count and size are
  checked from their text before any is decoded (`413
EXECUTE_IMAGES_TOO_LARGE` past a size bound), then their bytes must be what
  `mediaType` says (`400`). They go to the persona, to every member of a team,
  to every persona and team a workflow invokes — or only to the steps its
  `images: [ … ]` names; a target with a model that
  cannot be shown images is refused `422 EXECUTE_INPUT_REFUSED` before any
  model is called. The journal records their count, size and keyed digests,
  never an image.
- Any other field is refused (400), and nothing is coerced: `"input": 42` is
  refused, not turned into `"42"`. There is no field for a system prompt, a
  provider, a model, `max_tokens`, tools, capabilities, an owner or a subject:
  your text reaches the user message and nothing else.

This bounds prompt injection; it does not eliminate it. Text you forward from
your own users can still steer what a target says — within the target's
contract, tool policy and access rules, which no field can widen. Choose the
targets you list with that in mind.

## The answers

Every error is `{ "success": false, "error": { "code", "message" } }` with a
fixed sentence: never a provider's text, a trace, a path or a budget figure.
The detail goes to the server's log.

| Status | Code                        | Meaning                                                                                                                                                                                                                    |
| ------ | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | `EXECUTE_INVALID_BODY`      | The body is not the declared one, or cannot be read (not JSON, a compressed body that does not decompress), or its images are refused (not opened, too many, not what they declare); `details` name the field and the rule |
| 401    | `UNAUTHORIZED`              | No token, a refresh token, or an account the server does not know                                                                                                                                                          |
| 403    | `FORBIDDEN`                 | The account does not hold `executor`                                                                                                                                                                                       |
| 404    | `EXECUTE_NOT_FOUND`         | Not a target this server runs — the same bytes whether the name is unlisted or undeclared                                                                                                                                  |
| 413    | `EXECUTE_BODY_TOO_LARGE`    | The body exceeds what the route reads (64 KiB, plus the images' allowance once opened)                                                                                                                                     |
| 413    | `EXECUTE_IMAGES_TOO_LARGE`  | An image over 5 MiB decoded, or the images over `--max-image-bytes` together; refused before any is decoded                                                                                                                |
| 422    | `EXECUTE_INPUT_REFUSED`     | The input does not fit the target (the message names the field and its rule), or a model the target reaches cannot be shown images                                                                                         |
| 422    | `EXECUTE_REFUSED`           | The target refused the request (access scope, lock, approval)                                                                                                                                                              |
| 422    | `EXECUTE_CONTRACT_REFUSED`  | A declared contract, a gate or a workflow's `output:` refused the answer; the answer never leaves                                                                                                                          |
| 429    | `EXECUTE_BUDGET_EXCEEDED`   | A budget refused the call before any model ran; `scope` is `invocation`, `persona`, `runtime` or `caller`                                                                                                                  |
| 429    | `EXECUTE_RATE_LIMITED`      | This caller started too many executions                                                                                                                                                                                    |
| 429    | `RATE_LIMIT_EXCEEDED`       | This address sent too many requests                                                                                                                                                                                        |
| 500    | `EXECUTE_FAILED`            | Anything unclassified                                                                                                                                                                                                      |
| 502    | `EXECUTE_PROVIDER_FAILED`   | The model provider failed                                                                                                                                                                                                  |
| 503    | `EXECUTE_SATURATED`         | Too many executions in flight; retry after `Retry-After`                                                                                                                                                                   |
| 503    | `EXECUTE_AUDIT_UNAVAILABLE` | The audit log cannot write: nothing ran, or the answer is withheld                                                                                                                                                         |
| 504    | `EXECUTE_TIMEOUT`           | The deadline passed; the provider call was aborted                                                                                                                                                                         |

## What is isolated

Each request runs on a runtime built for it from a frozen copy of the
program. A persona's conversation, the exact cache and a workflow's state
belong to one request and end with it: one caller never reads what another
sent. The budgets are the exception, on purpose — one server counter shared
by every request, plus one sliding counter per caller.

A program that declares `share { }` or `memory { store: disk(…) }` cannot be
served by this route: those stores outlive a request, so they would carry one
caller's state to the next.

Closing the connection aborts the call down to the provider. A call aborted
after the provider was reached stays charged at its reserved worst case:
whether the vendor billed it cannot be known, so the budget assumes it did.

## What is recorded

Every call writes, under the caller's keyed pseudonym (HMAC of the account id
under `PCL_AUDIT_SALT`):

- `execute:authorized` and `execute:start` — **before** the provider is
  called, with a keyed digest of the input;
- `execute:end` — the outcome, the closed error code, the tokens and the
  duration, with a keyed digest of the output, **before** the answer is sent.

Refusals are journalled as `execute:refused` with their closed reason — an
unlisted target with a keyed digest of the name it asked for. No entry holds
the input, the output, a token, a password or an address. If a write fails,
the call does not run (or its answer is withheld), every later call is
refused, and `/api/v1/health/readiness` answers 503 until the log is
restored and the server restarted. Check the log with `pcl audit verify`.

## What to watch

The route counts every refusal by its closed reason — never by identity — in
`pcl_http_execute_refusals_total{reason}`, beside
`pcl_http_execute_requests_total{outcome}` and the histogram
`pcl_http_execute_duration_ms`, on the server's Prometheus endpoint.

| Reason                               | Suggested alert            | What to do                                                                                                                                                                                         |
| ------------------------------------ | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `not-listed`                         | more than 5 in 10 minutes  | Someone is probing names. Read the `execute:refused` entries: one pseudonym means the credential is used for what it was not meant for — rotate it (change `PCL_HTTP_EXECUTOR_PASSWORD`, restart). |
| `unauthenticated`, `forbidden`       | more than 20 in 10 minutes | Guessing or a misconfigured client. The sign-in limiter caps guessing at 5 per address per 15 minutes.                                                                                             |
| `budget-runtime`                     | any                        | The server envelope is spent: a decision for you, not a fault.                                                                                                                                     |
| `budget-caller`, `budget-invocation` | more than 10 an hour       | A caller is spending at its limit, or a target's prompt is larger than one call allows.                                                                                                            |
| `rate-limited`, `saturated`          | sustained                  | Raise `--caller-rate` / `--max-concurrent`, or find the client that retries in a loop.                                                                                                             |
| `timeout`, `provider`                | more than 5 % of calls     | The provider is slow or failing; the server log has its messages.                                                                                                                                  |
| `contract`                           | any                        | A target produced output its own contract refused — read the `persona:contract-failed` entries.                                                                                                    |
| `audit-unavailable`                  | any                        | Incident: the route is stopped until the audit storage is restored.                                                                                                                                |

## What remains

- **One account.** There is one `executor`. Two integrations given the same
  credential are one identity to the server; give each its own server.
- **Logout does not revoke an access token** before it expires — hence the
  short default lifetime.
- **A budget's worst case is an estimate** (`countTokens`): one call in flight
  can overrun it by the imprecision of one estimate, bounded by the bulkhead.
- **The two budgets measure different things.** `--invocation-token-budget`
  is a per-call ceiling: it judges each provider call alone and is never
  multiplied, so a target whose persona declares an ensemble of three is
  three calls each judged against it. `--server-token-budget` and
  `--caller-token-budget` are cumulative: such a send reserves the worst case
  of all three calls — of every attempt, for a chain with `retries:` —
  before the first one leaves.
- **Prompt injection in the user message is bounded, not eliminated.**
- **Counters live in one process.** Two server processes have two of each.
- **A proxy in front is not trusted.** `X-Forwarded-For` and
  `X-Forwarded-Proto` change nothing; beyond loopback the server terminates
  TLS itself.

## From your own process

A host embedding the server passes the same configuration:

```typescript
import { createAuditLog, DirectoryAuditSink } from '@pcl/sdk';
import { HTTPRegistryServer } from '@pcl/sdk/http';
import { TokenBudget } from '@pcl/sdk/runtime';

const budget = new TokenBudget({ total: 200_000, perInvocation: 8_000 });
const server = new HTTPRegistryServer({
  execute: {
    program, // loadProgramFile(…).program
    provider, // an AIProvider
    allow: { personas: ['Reviewer'] },
    budget, // pass the same instance to your other runtimes' sharedBudgets
    audit: createAuditLog({
      sink: new DirectoryAuditSink('audit'),
      subjectSalt,
    }),
  },
});
await server.start();
```

`start()` is the only supported way to serve the route. It runs the checks
that refuse a bad configuration before anything listens — an absent or public
`JWT_SECRET`, TLS beyond loopback, CORS — and creates the executor account and
the readiness check. `server.getApp()` exists for in-process tests: an app
mounted on a server of your own skips all of that, and in a `development` or
`test` environment with `JWT_SECRET` unset it would accept tokens signed with
the public development secret.
