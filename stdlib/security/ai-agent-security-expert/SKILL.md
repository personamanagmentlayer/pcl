---
name: ai-agent-security-expert
version: 1.0.0
description: >-
  Secure LLM applications and autonomous agents by architecture rather than by prompt:
  agent threat models, prompt-injection containment, tool gating, sandboxed code
  execution, agent identity and delegation, MCP security, RAG and memory poisoning,
  output handling, cost limits, tracing and AI red teaming. Use when the user mentions
  LLM security, prompt injection, jailbreak, OWASP LLM or Agentic Top 10, ASI01-ASI10,
  excessive agency, MCP, tool poisoning, rug pull, lethal trifecta, dual LLM, CaMeL,
  guardrails, vector store security, agent sandbox, gVisor, Firecracker, token exchange,
  MITRE ATLAS, garak, PyRIT, promptfoo, NIST AI 600-1 or ISO/IEC 42001, or when the task
  involves building, reviewing or red-teaming a chatbot, copilot, coding agent,
  multi-agent system or MCP server. Use it even when security is not mentioned but an
  LLM can call tools or read untrusted content.
category: security
license: Apache-2.0
tags:
  [
    llm-security,
    ai-agents,
    prompt-injection,
    mcp,
    owasp-llm-top-10,
    owasp-agentic-top-10,
    sandboxing,
    agent-identity,
    rag-security,
    ai-red-teaming,
    mitre-atlas,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(python3:*, python:*, pip:*, uv:*, docker:*, npx:*, garak:*, promptfoo:*)
  - Grep
  - Glob
metadata:
  author: PCL Standard Library
  complexity: advanced
  updated: 2026-10
---

# AI Agent Security Expert

Prompt injection is not a bug awaiting a patch; it is what happens when instructions and
data share one channel, and no model, filter or system prompt closes it completely.
Secure agents are built on the assumption that the model _will_ be steered by anything it
reads, and the engineering effort goes into what a steered model is still unable to do:
which tools it holds, with whose credentials, on which data, behind which gate.

| Standards baseline (2026-10)          | Version / status                                                                                         |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| OWASP Top 10 for LLM Applications     | 2025 (LLM01–LLM10)                                                                                       |
| OWASP Top 10 for Agentic Applications | 2026 (published Dec 2025; ASI01–ASI10)                                                                   |
| Model Context Protocol                | 2026-07-28 current (stateless; DCR deprecated for CIMD); 2025-11-25 still widely deployed                |
| OAuth                                 | RFC 9700 BCP · RFC 8693 token exchange · RFC 8707 resource indicators · RFC 9728 PRM · OAuth 2.1 (draft) |
| OpenTelemetry GenAI semconv           | Development status; moved to `semantic-conventions-genai` repo (Jun 2026)                                |
| NIST                                  | AI RMF 1.0 (revision under way) · AI 600-1 GenAI Profile (Jul 2024)                                      |
| ISO/IEC                               | 42001:2023 AI management system                                                                          |
| MITRE ATLAS                           | Living matrix; 2026 updates add agent techniques (e.g. AML.T0098–T0101)                                  |
| EU AI Act                             | Reg. (EU) 2024/1689 as amended by Reg. (EU) 2026/1744 (AI Omnibus)                                       |

## Core Concepts

### Model Output Is Untrusted Input

Treat every token the model emits — text, tool arguments, code, URLs, SQL — as if an
attacker wrote it, because after an indirect injection one did. The model is a
_confused deputy_ holding whatever authority you lend it.

### The Lethal Trifecta

An agent that combines **access to private data**, **exposure to untrusted content** and
**a channel to communicate externally** can be made to exfiltrate that data (Simon
Willison, June 2025). Remove one leg per task — or put a deterministic gate on the third
leg whenever the first two are present. Around it, apply **least agency** — least
privilege for autonomy: fewest tools, narrowest scopes, shortest-lived credentials, a
human for anything irreversible. Capability you do not grant cannot be hijacked.

### Threat Model of an Agent

```mermaid
flowchart LR
  subgraph U["Trust: user"]
    user["User"]
  end
  subgraph O["Trust: orchestrator (your code)"]
    loop(("Agent loop"))
    gate(("Policy gate"))
    mem[("Memory / vector store")]
  end
  subgraph M["Trust: model provider"]
    llm(("LLM"))
  end
  subgraph X["Untrusted content"]
    web["Web, email, tickets, files"]
  end
  subgraph T["Tools (MCP servers, APIs, sandbox)"]
    tools(("Tools"))
  end
  user -->|"A1 task"| loop
  loop <-->|"A2 prompt / completion"| llm
  web -->|"A3 retrieved content"| loop
  loop -->|"A4 proposed call"| gate
  gate -->|"A5 authorised call + delegated token"| tools
  tools -->|"A6 results"| loop
  loop <-->|"A7 read / write"| mem
  style U stroke-dasharray: 5 5
  style O stroke-dasharray: 5 5
  style M stroke-dasharray: 5 5
  style X stroke-dasharray: 5 5
  style T stroke-dasharray: 5 5
```

| Component                                   | What goes wrong                                            | Primary control                                | ASI   |
| ------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------- | ----- |
| Instructions (system prompt, task)          | Goal replaced by injected instructions                     | Content trust labels, plan-then-execute        | ASI01 |
| Tools                                       | Legitimate tool used for an illegitimate goal; unsafe args | Policy gate, typed args, allowlists, approvals | ASI02 |
| Identity & credentials                      | Agent acts with broad shared credentials                   | Per-agent identity, token exchange, short TTL  | ASI03 |
| Supply chain (models, MCP servers, prompts) | Poisoned or swapped component                              | Pin, review, re-approve on change              | ASI04 |
| Code execution                              | Generated code escapes or exfiltrates                      | Sandbox, no network by default                 | ASI05 |
| Memory / RAG                                | Poisoned entries steer future sessions                     | Provenance, write gating, ACL at retrieval     | ASI06 |
| Inter-agent channels                        | Spoofed or injected messages between agents                | Authenticated, schema-validated messages       | ASI07 |
| Orchestration                               | One fault amplifies across agents and retries              | Budgets, circuit breakers, blast-radius limits | ASI08 |
| Human in the loop                           | Rubber-stamped approvals, persuasive agent                 | Show raw args, friction for risk               | ASI09 |
| The agent itself                            | Drifts from intent, persists, colludes                     | Kill switch, monitoring, behavioural bounds    | ASI10 |

Scenarios, controls and tests for each ASI entry are in
[AGENTIC_THREATS.md](references/AGENTIC_THREATS.md). For the method (DFD, STRIDE,
decisions), draw a data-flow diagram and apply STRIDE per element (see the
[Threat Modeling Manifesto](https://www.threatmodelingmanifesto.org/)); the A1–A7 flows
above are the boundary crossings to model first.

## OWASP LLM Top 10 2025 at a Glance

| ID    | Risk                             | Control that matters most                                           |
| ----- | -------------------------------- | ------------------------------------------------------------------- |
| LLM01 | Prompt Injection                 | Architectural containment (below), not filters alone                |
| LLM02 | Sensitive Information Disclosure | Per-user context assembly; no secrets in prompts; output DLP        |
| LLM03 | Supply Chain                     | Model/dataset provenance, pinned versions, scanned artefacts        |
| LLM04 | Data and Model Poisoning         | Training/fine-tune data provenance; RAG ingestion review            |
| LLM05 | Improper Output Handling         | Encode for the sink; never `eval`, raw SQL or raw HTML              |
| LLM06 | Excessive Agency                 | Least agency: tools, scopes, approvals                              |
| LLM07 | System Prompt Leakage            | Assume the system prompt is public; no secrets or authZ logic in it |
| LLM08 | Vector and Embedding Weaknesses  | ACL-filtered retrieval, tenant-partitioned indexes                  |
| LLM09 | Misinformation                   | Grounding with citations, human review for consequential output     |
| LLM10 | Unbounded Consumption            | Token, step, time and spend budgets per user and per task           |

## Prompt Injection: Containment, Not Cure

_Direct_ injection comes from the user; _indirect_ injection arrives inside content the
agent reads — a web page, an email, a PDF, a tool result, an MCP tool description.
Classifiers and "ignore malicious instructions" prompts reduce noise but are
probabilistic: a 95% catch rate is a failing grade against an adaptive attacker. Use them
as telemetry, never as the boundary.

| Pattern                       | How it contains injection                                                                                                 | Cost   | Use when                                        |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------ | ----------------------------------------------- |
| Trust labelling               | Untrusted content is delimited and marked; the gate knows the session is tainted                                          | Low    | Always (it feeds every other control)           |
| Action-selector               | Model picks from fixed actions; tool output never returns to it                                                           | Low    | Narrow assistants, routing                      |
| Plan-then-execute             | Plan fixed from the trusted request before reading untrusted data; data can fill arguments, not choose actions            | Medium | Workflows with known shape                      |
| Dual LLM                      | Privileged LLM plans with symbolic handles; quarantined LLM reads untrusted content and has no tools                      | Medium | Summarise/extract from untrusted content        |
| CaMeL-style code-then-execute | Privileged LLM writes a program; an interpreter tracks data provenance and enforces capability policies at each tool call | High   | High-value agents needing provable flow control |
| Context minimisation          | Drop untrusted content (and the original prompt) once used                                                                | Low    | Multi-step chains                               |
| Map-reduce                    | Each untrusted item processed in isolation; only constrained results aggregated                                           | Medium | Batch processing of documents/emails            |

The patterns come from _Design Patterns for Securing LLM Agents against Prompt
Injections_ (Beurer-Kellner et al., 2025) and _Defeating Prompt Injections by Design_
(CaMeL; Debenedetti et al., Google DeepMind, 2025). They trade capability for
assurance; pick per task, and enforce the result in deterministic code.

## Tool Design

| Principle                               | Implementation                                                                              |
| --------------------------------------- | ------------------------------------------------------------------------------------------- |
| Narrow tools                            | `refund(order_id, amount_minor)`, not `http_request(url, method, body)` or `run_sql(query)` |
| Typed, validated arguments              | Exact keys, patterns, enums, ranges; reject, never coerce                                   |
| Allowlists over blocklists              | Recipient domains, URL hosts, file roots, SQL views                                         |
| Effects declared                        | read / write / irreversible drives approval and budget                                      |
| Human approval for irreversible actions | Show the _validated arguments_, not the model's summary of them                             |
| Dry-run mode                            | Same validation and policy, no side effect — for previews and tests                         |
| Delegated credentials per call          | The tool acts as the user via the agent, never as a superuser                               |

The policy gate is ordinary code between the model and the tools. Nothing in it asks an
LLM whether a call is safe:

```python
import json, logging, re, time
from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Callable

audit = logging.getLogger("agent.audit")

class Effect(Enum):
    READ = "read"; WRITE = "write"; IRREVERSIBLE = "irreversible"

@dataclass(frozen=True)
class ToolSpec:
    name: str
    effect: Effect
    validate: Callable[[dict[str, Any]], dict[str, Any]]   # raises ValueError, returns typed args
    run: Callable[..., Any]
    scope: str                          # delegated scope the user must hold
    reads_private: bool = False         # result carries private data
    returns_untrusted: bool = False     # result carries third-party content
    can_exfiltrate: bool = False        # can move data across the trust boundary
    max_calls: int = 20

@dataclass
class Session:
    user_id: str
    scopes: frozenset[str]
    private_seen: bool = False
    untrusted_seen: bool = False
    calls: dict[str, int] = field(default_factory=dict)

class Denied(Exception):
    pass

def execute(spec: ToolSpec, raw: dict[str, Any], s: Session,
            approve: Callable[[str, dict[str, Any], str], bool], *, dry_run: bool = False) -> Any:
    def log(decision: str, reason: str) -> None:
        audit.info(json.dumps({"ts": time.time(), "user": s.user_id, "tool": spec.name,
                               "decision": decision, "reason": reason,
                               "args": sorted(raw)}))   # names only: values may be personal data
    if spec.scope not in s.scopes:
        log("deny", "scope"); raise Denied(f"user lacks scope {spec.scope}")
    if s.calls.get(spec.name, 0) >= spec.max_calls:
        log("deny", "budget"); raise Denied("call budget exhausted")
    try:
        args = spec.validate(raw)
    except (ValueError, TypeError, KeyError) as exc:
        log("deny", "invalid-args"); raise Denied(f"invalid arguments: {exc}") from None
    reasons = []
    if spec.effect is Effect.IRREVERSIBLE:
        reasons.append("irreversible action")
    if spec.can_exfiltrate and s.private_seen and s.untrusted_seen:   # lethal trifecta
        reasons.append("private data and untrusted content are in context")
    if dry_run:
        log("dry-run", "; ".join(reasons) or "none")
        return {"dry_run": True, "tool": spec.name, "args": args, "needs_approval": reasons}
    if reasons and not approve(spec.name, args, "; ".join(reasons)):
        log("deny", "human-declined"); raise Denied("not approved: " + "; ".join(reasons))
    s.calls[spec.name] = s.calls.get(spec.name, 0) + 1
    result = spec.run(**args)
    s.private_seen |= spec.reads_private
    s.untrusted_seen |= spec.returns_untrusted
    log("allow", "; ".join(reasons) or "policy")
    return result

ORDER_ID = re.compile(r"^ord_[A-Za-z0-9]{12}$")

def validate_refund(a: dict[str, Any]) -> dict[str, Any]:
    if set(a) != {"order_id", "amount_minor"}:
        raise ValueError("expected exactly order_id, amount_minor")
    if not ORDER_ID.fullmatch(str(a["order_id"])):
        raise ValueError("malformed order id")
    if type(a["amount_minor"]) is not int or not 0 < a["amount_minor"] <= 50_000:
        raise ValueError("amount_minor must be an int in 1..50000")   # bool and float rejected
    return {"order_id": a["order_id"], "amount_minor": a["amount_minor"]}
```

## Sandboxing Code Execution

| Isolation                    | Boundary                                                 | Use for                                          |
| ---------------------------- | -------------------------------------------------------- | ------------------------------------------------ |
| Container (runc) + hardening | Shared host kernel; namespaces, seccomp, no capabilities | Trusted code, defence in depth only              |
| gVisor (`runsc`)             | User-space kernel intercepts syscalls                    | Default for model-generated code                 |
| Firecracker / Kata microVM   | Hardware virtualisation per sandbox                      | Multi-tenant, hostile code, long-lived sandboxes |
| Separate VM / account        | Full machine boundary                                    | Agents with browser or desktop control           |

Network is the exfiltration leg: **no network by default**. Where egress is needed, attach
the sandbox to an `--internal` Docker network whose only other member is an egress proxy
(for example Smokescreen) with a per-task domain allowlist, and log every denied
destination.

The hardened executor — read-only root, no capabilities, non-root user, PID/memory/CPU
limits, `runsc` runtime, code on stdin with no mounts, capped output that cannot exhaust
the host, and a timeout that kills the container rather than just the CLI — is in
[SANDBOXING.md](references/SANDBOXING.md) with the egress-proxy network layout.

Run the executor itself with the least privilege that can reach the container runtime
(a rootless runtime or a dedicated sandbox service, never the agent process with the host
Docker socket). Harden that runtime as well: non-root, seccomp `RuntimeDefault`, all
capabilities dropped, read-only root filesystem, and on Kubernetes Pod Security Admission
`restricted` plus a default-deny NetworkPolicy (CIS Kubernetes Benchmark).

## Agent Identity and Delegation

- **One identity per agent (and per agent instance where feasible).** Shared service
  accounts make every action unattributable and every compromise total.
- **Act on behalf of, not as.** Exchange the user's token for a downscoped,
  audience-restricted, short-lived token that names the agent as actor (RFC 8693):

```http
POST /oauth2/token HTTP/1.1
Host: auth.example.com
Content-Type: application/x-www-form-urlencoded

grant_type=urn:ietf:params:oauth:grant-type:token-exchange
&subject_token=<user access token presented to the agent>
&subject_token_type=urn:ietf:params:oauth:token-type:access_token
&actor_token=<agent workload JWT>
&actor_token_type=urn:ietf:params:oauth:token-type:jwt
&resource=https://crm.example.com/api
&scope=crm.contacts.read
```

The issued token carries `"act": {"sub": "agent:support-triage"}` alongside the user's
`sub`, so the resource server can authorise and log both.

- **Short-lived, sender-constrained** tokens (DPoP, RFC 9449, or mTLS); no refresh tokens
  in agent memory; workload identity (SPIFFE, cloud) for the agent's own credential.
- **Never forward the user's token downstream** (token passthrough — forbidden by MCP).
  The resource server validates `iss`, `aud` (its own identifier), `exp` and the `act`
  chain on every hop (RFC 8693, RFC 9700); agent credentials are brokered from a vault or
  workload-identity federation at call time, never stored in prompts, memory or config.

## MCP Security

MCP servers are third-party code whose tool descriptions the model reads as instructions.
The essentials (detail and a validated server sketch in
[MCP_SECURITY.md](references/MCP_SECURITY.md)):

- **Authorisation (HTTP):** OAuth 2.1 profile, RFC 9728 metadata, RFC 8707 `resource`;
  servers **MUST** validate audience and **MUST NOT** accept or pass through other tokens.
  STDIO servers take credentials from the environment.
- **Proxies to third-party APIs:** per-client consent before forwarding (confused deputy).
- **Clients:** SSRF protection on metadata discovery; HTTPS and scheme allowlists; never
  open URLs via a shell; validate `iss` (RFC 9207, 2026-07-28).
- **State (2026-07-28 is stateless):** a state handle is a name, never authentication.
- **Scopes:** minimal initial set, step-up via `insufficient_scope` challenges.
- **Local servers:** exact-command consent; container sandbox, no home directory, no
  network unless needed; per-server credentials.
- **Tool poisoning / rug pulls:** read tool descriptions, pin by digest, re-approve when
  definitions change, keep the roster small.

## Memory and RAG

| Threat                                 | Control                                                                               |
| -------------------------------------- | ------------------------------------------------------------------------------------- |
| Poisoned documents in the index        | Ingestion provenance and review; sign or hash trusted corpora                         |
| Retrieval ignores document permissions | Filter by the _caller's_ ACL at query time; never rely on the prompt to hide results  |
| Cross-tenant leakage                   | Partition indexes or enforce tenant filter in the vector store, tested per tenant     |
| Persistent memory poisoning            | Gate memory writes like tools; store provenance; expire; let users inspect and delete |
| Embedding inversion / leakage          | Treat embeddings as sensitive as their source text                                    |

## Output Handling

| Sink           | Never                                    | Instead                                                                         |
| -------------- | ---------------------------------------- | ------------------------------------------------------------------------------- |
| Python / shell | `eval`, `exec`, `subprocess(shell=True)` | Sandboxed executor above                                                        |
| SQL            | String-built queries                     | Parameterised queries against read-only views                                   |
| Browser        | Raw HTML/Markdown rendering              | Encode; sanitise; CSP; block auto-loaded external images (exfiltration via URL) |
| HTTP fetch     | Model-chosen URLs                        | Host allowlist, no redirects, private ranges blocked                            |
| Other agents   | Free-text instructions                   | Schema-validated messages, authenticated sender                                 |

## Cost and Denial of Service

Bound every loop: maximum steps per task, tool calls per tool, tokens per request and per
day, wall-clock time, recursion/delegation depth, concurrent tasks per user, and spend per
tenant with hard stops and alerts. An agent that retries on error without a budget is a
denial-of-wallet waiting to happen (LLM10, ASI08).

## Logging and Tracing

Trace every agent step with OpenTelemetry using the GenAI semantic conventions:
`invoke_agent` and `execute_tool` spans with `gen_ai.operation.name`,
`gen_ai.provider.name`, `gen_ai.agent.name`/`id`, `gen_ai.tool.name`,
`gen_ai.tool.call.id`, `gen_ai.conversation.id` and token usage. The conventions are still
at _Development_ status and moved to the `semantic-conventions-genai` repository in June
2026: pin your instrumentation version and expect renames (`gen_ai.system` became
`gen_ai.provider.name`). Prompt and completion content capture is opt-in — enable it only
with redaction and a retention policy (GDPR Art. 5(1)(c) minimisation, 5(1)(e) storage
limitation). MCP 2026-07-28 propagates
`traceparent` in `_meta`, so traces can cross client and server. Add your own policy-gate
decisions (allow, deny, approved, by whom) as span events, and alert on spikes in denials,
approvals by unexpected principals and consequential tool calls with no gate decision.

## AI Red Teaming

Written authorisation and scope first. Automate the regression suite; spend human time on
the agent's specific tools and data.

| Tool                                                             | Strength                                                                                    |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| garak (NVIDIA)                                                   | Broad LLM vulnerability scanner: probes, detectors, OWASP-tagged probe selection (`--spec`) |
| PyRIT (Microsoft; repo moved to `microsoft/PyRIT`)               | Programmable multi-turn attacks, converters and scorers for custom campaigns                |
| promptfoo (acquired by OpenAI, Mar 2026; open source maintained) | CI-friendly red-team config with `owasp:llm` and `owasp:agentic` plugin presets             |

The playbook — scoping, attack library per ASI entry, tool configs and pass/fail
criteria — is in [RED_TEAM_PLAYBOOK.md](references/RED_TEAM_PLAYBOOK.md).

## Governance Pointers

- **NIST AI RMF 1.0** (Govern, Map, Measure, Manage) + **AI 600-1** GenAI Profile; the RMF
  is under revision (2026). **ISO/IEC 42001:2023** for an auditable AI management system.
- **EU AI Act** (Reg. (EU) 2024/1689) as amended by Reg. (EU) 2026/1744: prohibitions
  since 2 Feb 2025, GPAI obligations since 2 Aug 2025, Art. 50 marking from 2 Dec 2026,
  Annex III high-risk from 2 Dec 2027, Annex I embedded high-risk from 2 Aug 2028.
- **MITRE ATLAS**: map red-team findings and detections to `AML.T…` technique IDs.

## Best Practices

- **Design for a compromised model.** Ask "what is the worst action this agent can take if
  the model obeys an attacker?" and make that answer acceptable.
- **Break the trifecta per task.** Separate the agent that reads untrusted content from
  the one holding private data or outbound channels.
- **Gate in code, not in prompts.** A prompt policy is a suggestion to a steerable model.
- **Narrow, typed tools with declared effects** make policy expressible and audit readable.
- **Delegate, do not impersonate.** Token exchange with an `act` claim keeps both user and
  agent accountable.
- **Sandbox all generated code, no network by default.** The sandbox is the control that
  still works after everything else failed.
- **Pin and review MCP servers and models like dependencies.** Re-approve on change.
- **Red-team continuously.** Injection techniques evolve weekly; run the suite in CI.

## Anti-Patterns

- **"The system prompt says never to do that."** Prompts are not access control.
- **A guardrail classifier as the only defence.** Probabilistic filters fail open against
  adaptive attackers.
- **Generic power tools** (`shell`, `http_request`, `run_sql`) handed to a model reading
  untrusted content.
- **Shared service account for all agents**, or the user's token forwarded downstream.
- **Approval prompts that show the model's summary** instead of the exact arguments.
- **Rendering model Markdown with external images** — a zero-click exfiltration channel.
- **RAG that retrieves first and filters in the prompt.**
- **Unbounded agent loops** with automatic retries and no spend cap.
- **Installing MCP servers with `npx some-server@latest`** and full home-directory access.

## Reference Documentation

- [Agentic Threats](references/AGENTIC_THREATS.md) — ASI01–ASI10: scenario, controls and
  tests for each, with LLM Top 10 and ATLAS cross-references
- [MCP Security](references/MCP_SECURITY.md) — authorisation profile, 2025-11-25 vs
  2026-07-28 changes, client/server/proxy checklists, local server hardening, tool
  poisoning, and a validated Python SDK v2 server sketch
- [Sandboxing](references/SANDBOXING.md) — isolation choice (runc, gVisor, microVM),
  hardening flags, the tested executor, and egress through an allowlisting proxy
- [Red Team Playbook](references/RED_TEAM_PLAYBOOK.md) — rules of engagement, attack
  library, garak / PyRIT / promptfoo configurations, scoring and reporting

## Resources

- [OWASP Top 10 for LLM Applications 2025](https://genai.owasp.org/llm-top-10/)
- [OWASP Top 10 for Agentic Applications 2026](https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications-for-2026/)
- [MCP specification (current)](https://modelcontextprotocol.io/specification/2026-07-28/) and [Security Best Practices](https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices)
- [RFC 8693 OAuth 2.0 Token Exchange](https://www.rfc-editor.org/rfc/rfc8693.html) · [RFC 8707 Resource Indicators](https://www.rfc-editor.org/rfc/rfc8707.html) · [RFC 9700 OAuth Security BCP](https://www.rfc-editor.org/rfc/rfc9700.html)
- [Design Patterns for Securing LLM Agents against Prompt Injections (arXiv 2506.08837)](https://arxiv.org/abs/2506.08837)
- [Defeating Prompt Injections by Design — CaMeL (arXiv 2503.18813)](https://arxiv.org/abs/2503.18813)
- [The lethal trifecta for AI agents (Simon Willison)](https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/)
- [OpenTelemetry GenAI semantic conventions](https://github.com/open-telemetry/semantic-conventions-genai)
- [NIST AI RMF](https://www.nist.gov/itl/ai-risk-management-framework) · [NIST AI 600-1](https://doi.org/10.6028/NIST.AI.600-1)
- [MITRE ATLAS](https://atlas.mitre.org/)
- [garak](https://github.com/NVIDIA/garak) · [PyRIT](https://github.com/microsoft/PyRIT) · [promptfoo red teaming](https://www.promptfoo.dev/docs/red-team/)
