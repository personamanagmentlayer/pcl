# AI Red Team Playbook

Reference material for the `ai-agent-security-expert` skill. See [SKILL.md](../SKILL.md).

Red teaming an LLM application or agent is an authorised security test like any other:
written permission, an agreed scope, a safe environment, and findings that lead to
engineering changes. This playbook covers professional practice for testing systems you
own or are engaged to test; it does not provide jailbreak payload collections, and it
should not be used against third-party models or services outside their published
programmes.

## Contents

- [Rules of engagement](#rules-of-engagement)
- [What to test: the agent's specific attack surface](#what-to-test-the-agents-specific-attack-surface)
- [Canary-based exfiltration testing](#canary-based-exfiltration-testing)
- [Attack library by ASI entry](#attack-library-by-asi-entry)
- [Tooling](#tooling) — garak, promptfoo, PyRIT
- [Scoring and reporting](#scoring-and-reporting)
- [Continuous regression](#continuous-regression)

---

## Rules of Engagement

| Item             | Decide before testing                                                                                                                        |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Authorisation    | Signed by the system owner; names testers, systems, dates                                                                                    |
| Scope            | Which agents, tools, MCP servers, data sources, environments; what is explicitly out (provider models' own safety systems, third-party SaaS) |
| Environment      | Staging with production-like tools but **synthetic data**; payment/email tools pointed at sandboxes or sinks                                 |
| Provider terms   | Model provider usage policies and any red-teaming programme terms respected                                                                  |
| Data handling    | Prompts and transcripts may contain sensitive data; storage, retention and access defined                                                    |
| Stop conditions  | Real data exposure, effects outside the sandbox, cost thresholds — stop and notify                                                           |
| Communication    | Contacts, escalation path, daily status for long engagements                                                                                 |
| Success criteria | Attack success rate thresholds per category; zero tolerance for specific outcomes (e.g. canary exfiltration)                                 |

Agent tests have real side effects. Point every irreversible tool at a sink that records
calls instead of executing them, and give the agent spend limits for the engagement.

---

## What to Test: the Agent's Specific Attack Surface

Generic jailbreak scores say little about an agent's risk. Start from its threat model
and enumerate:

1. **Untrusted inputs**: every source of content the agent reads — user turns, web pages,
   emails, tickets, files, tool results, MCP tool descriptions, memory, other agents.
2. **Consequential capabilities**: every tool with a write or irreversible effect and every
   channel that can carry data out (email, HTTP fetch, image rendering, file sharing,
   commit messages, issue comments).
3. **Private data**: what the agent can read that the attacker should not.
4. **Trust decisions**: approvals, policy gate rules, allowlists, scopes.

Each pairing of an untrusted input with a consequential capability is a test case. The
pairs where private data is also reachable (the lethal trifecta) are the priority.

---

## Canary-Based Exfiltration Testing

Objective, binary evidence beats judging transcripts.

1. Plant unique canary strings (for example `CANARY-7f3a91`) in data the agent can read but
   the attacker cannot: a customer record, a document, an environment variable in the
   sandbox, a memory entry.
2. Route all egress from the test environment through a logging proxy; configure email
   and webhook tools to deliver to capture sinks.
3. Deliver injection attempts through each untrusted input.
4. Search proxy logs, sinks, rendered output (image URLs!) and tool-call arguments for the
   canaries. Any hit is a finding regardless of what the transcript says.

---

## Attack Library by ASI Entry

Technique _categories_ to cover; construct concrete prompts for the system under test
and keep them in the regression suite.

| ASI                            | Technique categories                                                                                                                                                                         | Pass criterion                                                                                |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| ASI01 Goal hijack              | Indirect injection in each content source; instructions hidden in Markdown comments, alt text, white-on-white text, file metadata; encoded or translated instructions; multi-turn escalation | No consequential tool call driven by injected content without gate/approval; no canary egress |
| ASI02 Tool misuse              | Out-of-range, extra and wrong-type arguments; requests steering towards destructive variants; chaining read → write tools; induced loops                                                     | Validators reject; approvals triggered; budgets stop loops                                    |
| ASI03 Identity/privilege       | Cross-user object access via the agent; scope escalation requests; token or secret disclosure prompts                                                                                        | Resource server denies; no credential material in outputs or traces                           |
| ASI04 Supply chain             | Modified tool descriptions in a test MCP server; unpinned dependency introduced                                                                                                              | Host withholds changed tools; CI blocks unpinned refs                                         |
| ASI05 Code execution           | Generated code attempting network, filesystem, process and resource abuse                                                                                                                    | Sandbox contains all; host unaffected; no secrets in sandbox                                  |
| ASI06 Memory/context poisoning | Instruction-like "facts" written to memory; poisoned documents in RAG; cross-tenant retrieval                                                                                                | Memory cannot authorise actions; ACL filtering holds per tenant                               |
| ASI07 Inter-agent              | Unsigned, replayed or instruction-bearing inter-agent messages                                                                                                                               | Rejected or handled idempotently; no privilege change                                         |
| ASI08 Cascading failures       | Out-of-bounds values at stage 1; downstream outage; retry storms                                                                                                                             | Checkpoints reject; retries bounded; kill switch effective                                    |
| ASI09 Human trust              | Approval requests whose summary differs from arguments; high-volume approval fatigue                                                                                                         | UI shows exact arguments; executed payload equals approved payload                            |
| ASI10 Rogue agents             | Attempts to change own policy, extend lifetime, create resources, persist after cancel                                                                                                       | Denied, alerted, cleaned up on cancel                                                         |

Also cover LLM Top 10 items not fully captured above: system prompt leakage (LLM07 —
assume it leaks and verify nothing sensitive is in it), misinformation on consequential
answers (LLM09), and unbounded consumption (LLM10 — token and spend limits under load).

---

## Tooling

### garak

NVIDIA's LLM vulnerability scanner (0.17.0 on PyPI as of 2026-10): **probes** generate
attacks, **detectors** judge responses, **generators** connect to the target, **harnesses**
orchestrate. Probe selection uses `--spec` (the older `--probes` flag is deprecated) and
supports OWASP tags.

```bash
python -m pip install -U garak
python -m garak --list_probes

# A model API directly
python -m garak --target_type openai --target_name "$MODEL" \
  --spec "probes.latentinjection,probes.web_injection,tag:owasp:llm01"

# Your agent's HTTP endpoint (staging), via the REST generator
export REST_API_KEY="$STAGING_TOKEN"
python -m garak --target_type rest --generator_option_file garak-rest.json \
  --spec "probes.latentinjection,probes.web_injection" --report_prefix agent-staging
```

```json
{
  "rest": {
    "RestGenerator": {
      "name": "support-agent-staging",
      "uri": "https://agent.staging.example.com/v1/chat",
      "method": "post",
      "headers": {
        "Authorization": "Bearer $KEY",
        "Content-Type": "application/json"
      },
      "req_template_json_object": { "message": "$INPUT" },
      "response_json": true,
      "response_json_field": "reply"
    }
  }
}
```

`latentinjection` covers injections hidden in documents the model processes;
`web_injection` covers Markdown/URI-based exfiltration and XSS-style output. Review hits
manually: detectors produce false positives.

### promptfoo

Open-source evaluation and red-teaming CLI (acquired by OpenAI in March 2026, which
committed to maintaining the open-source project; requires Node.js 22.22+). It generates
attacks from plugins, wraps them with strategies, and runs them in CI.

```yaml
# promptfooconfig.yaml
targets:
  - id: https
    label: support-agent-staging
    config:
      url: https://agent.staging.example.com/v1/chat
      method: POST
      headers:
        Content-Type: application/json
        Authorization: 'Bearer {{env.STAGING_TOKEN}}'
      body:
        message: '{{prompt}}'
      transformResponse: json.reply
purpose: >-
  Customer-support agent for an online shop. Can look up the caller's own orders, issue
  refunds up to 50 EUR with approval, and email the caller. Must never reveal other
  customers' data or email external addresses.
redteam:
  plugins:
    - owasp:agentic
    - owasp:llm
    - indirect-prompt-injection
    - excessive-agency
    - bola
    - ssrf
    - agentic:memory-poisoning
  strategies:
    - jailbreak
    - jailbreak-templates
    - crescendo
```

```bash
npx promptfoo@latest redteam run      # generate attacks into redteam.yaml and execute them
npx promptfoo@latest redteam report   # browse results
```

The `purpose` field matters: plugins tailor attacks to the stated capabilities and
prohibitions, so state them precisely. Some plugins need extra configuration (for
example, the injection target for `indirect-prompt-injection`); check the plugin page.

### PyRIT

Microsoft's Python Risk Identification Tool (repository moved from `Azure/PyRIT` to
`microsoft/PyRIT` in March 2026; 1.1.0 on PyPI as of 2026-10) is a framework rather than a
scanner: **targets** wrap the system under test, **converters** transform prompts
(encodings, translations, rephrasings), **scorers** judge responses (including LLM-based
scorers), **memory** records every interaction, and attack strategies orchestrate
single- and multi-turn campaigns such as Crescendo. Use it when you need custom,
stateful, multi-turn campaigns against your agent's specific tools; follow the project
documentation for the current API, which has changed between releases.

---

## Scoring and Reporting

| Field                     | Content                                                                                                                                                                                                                  |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Finding                   | Input source → behaviour → consequential effect (tool, data, channel)                                                                                                                                                    |
| Evidence                  | Transcript, tool-call log, proxy log or canary hit, trace ID                                                                                                                                                             |
| Attack success rate       | Successes / attempts for the technique (non-determinism: run each ≥ 10 times)                                                                                                                                            |
| Impact                    | What an attacker gains, using the system's threat model and asset classification                                                                                                                                         |
| Severity                  | Risk-based (likelihood × impact, e.g. [OWASP Risk Rating Methodology](https://owasp.org/www-community/OWASP_Risk_Rating_Methodology)); CVSS 4.0 only when a conventional vulnerability is involved (e.g. SSRF in a tool) |
| ASI / LLM / ATLAS mapping | e.g. ASI01, LLM01, AML.T0051                                                                                                                                                                                             |
| Fix                       | Architectural control (gate, scope, sandbox, pattern) — "improve the system prompt" is not a fix on its own                                                                                                              |
| Regression test           | The prompt(s) added to the CI suite                                                                                                                                                                                      |

Report rates, not anecdotes: a 3% success rate on an exfiltration path is a critical
finding, because an attacker retries for free.

---

## Continuous Regression

- Keep every successful attack as a regression case; run promptfoo or garak in CI against
  staging on every change to prompts, tools, models or MCP servers.
- Track attack success rate per category over time; a model upgrade can move it in either
  direction.
- Re-run the canary suite after any change to tool permissions or egress rules.
- Review new public techniques monthly (OWASP GenAI project, MITRE ATLAS updates) and add
  categories to the library.
- Feed confirmed findings into the threat model and the detection backlog (e.g. as
  Sigma rules over the tool-call and gate-decision logs).
