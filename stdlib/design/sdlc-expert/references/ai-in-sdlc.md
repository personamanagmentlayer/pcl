# AI in the SDLC

_Read when coding agents are part of the delivery system — which is now the default case, not the exception._

Figures and document numbers below were checked against a primary source and are marked `(verified September 2026)`.

## 1. Two questions people conflate

**Building software _with_ AI** — agents writing code, opening pull requests, running migrations — is this file. **Shipping a product that _contains_ AI** is `compliance.md` §3 (EU AI Act) and **NIST SP 800-218A** (§6); model training, evaluation and alignment are out of scope for this skill entirely.

They are separate questions with separate obligations, and conflating them produces the two characteristic errors: a team that thinks the AI Act constrains their use of a coding assistant, and a team that thinks a coding-assistant policy discharges an obligation for an AI feature they ship.

## 2. What the evidence says

The **2025 DORA State of AI-assisted Software Development** report (Google/DORA, published 23 September 2025, nearly 5,000 technology professionals surveyed globally — _verified September 2026_):

| Finding                                            | Figure                                                     |
| -------------------------------------------------- | ---------------------------------------------------------- |
| Use AI at work                                     | **~90%** (up 14 points year on year)                       |
| Report AI increased their productivity             | **>80%**                                                   |
| Trust AI-generated code "a little" or "not at all" | **~30%** (only **24%** trust it "a lot" or "a great deal") |
| Report a positive influence on code quality        | **59%**                                                    |
| Effect on software delivery **throughput**         | **Up** — teams release more                                |
| Effect on software delivery **instability**        | **Also up**                                                |

The last two rows are the whole story, and the ones quoted least: AI adoption correlates with _both_ higher throughput _and_ higher delivery instability (_verified September 2026_, `dora.dev/insights/balancing-ai-tensions/`). The trust gap — four in five report productivity gains while three in ten do not trust the output — is not a contradiction. It is people accurately reporting that they are producing more code they have not fully verified.

**The framing DORA lands on is the operationally useful one: AI is an amplifier.** It "magnifies the strengths of high-performing organisations and the dysfunctions of struggling ones". A team with a fast, trustworthy pipeline gets faster. A team whose tests are flaky, whose trunk is not releasable, and whose rollback is untested gets to be wrong faster, in more places, with a plausible commit message.

**The operational conclusion, stated as a rule: AI raises the value of every invariant in this skill and relaxes none of them.** L6 (trunk always releasable) matters more when merge volume triples. L8 (tested rollback) matters more when the change you must undo was written by something that cannot testify about its intent. L9 (every production change leaves a record) matters more when the author is not a person you can ask. Anyone proposing to loosen a control _because_ agents make things faster has the argument exactly backwards.

## 3. Autonomy bounded by risk class (L17, L2)

**An agent's autonomy is bounded by the change's risk class, and every AI-authored change is attributable and reviewable.** The risk classes `R0`–`R4` are the same dial used everywhere else in this skill (`lifecycle-models.md`) — this is what they mean when the actor is an agent.

| Class  | What an agent may do unsupervised                                                                                            | Human involvement                                                                                |
| ------ | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| **R0** | Formatting, lint fixes, comment and doc edits, dependency bumps within a pinned range, test-only additions                   | Post-hoc review; merge may be automated if CI is green                                           |
| **R1** | Implementation inside a single module against a stated spec and existing tests; refactors with no behaviour change           | Human review before merge; the reviewer may read the diff alone                                  |
| **R2** | Drafting only. May open a PR for a cross-module change or a new capability, but not merge                                    | Human review against the spec (`sdd-expert`), by someone who can say what the change _should_ do |
| **R3** | Draft under a scoped, time-bounded envelope. No schema changes, no authz changes, no infrastructure, no dependency additions | Named human owner; two reviewers, one off the work; the envelope is explicit and recorded        |
| **R4** | Nothing unsupervised. May propose; may not author the merged change                                                          | Human authorship, independent review, explicit acceptance of residual risk                       |

**`fusion-flow` owns the envelope format.** It is the user's own skill, it uses this same `R0`–`R4` scale, and it defines how an autonomy envelope is written, composed into governance profiles, and made enforceable at runtime. Reference it; do not re-derive it here. What this file adds is only the life-cycle placement: **the risk class is assigned at Phase 1 (Intake), before an agent is given the work** — not inferred afterwards from how the diff turned out.

The most common failure is not an agent exceeding its envelope. It is **an envelope that was never assigned**, so the agent's autonomy is whatever the tooling defaults to and nobody has decided anything (L1, L2).

## 4. Attribution (L17)

Every AI-authored change is attributable. Not for blame — for four concrete operational reasons:

1. **Review targeting.** A reviewer who knows a diff is agent-authored reads it differently, and should (§5).
2. **Incident forensics.** "Which changes in the regression window were agent-authored, and against what spec?" must be a query, not an archaeology project.
3. **Licence exposure.** If a licence question ever arises about generated code, you need to know which code (§7).
4. **Audit.** A customer or regulator asking "how is AI used in your development process?" needs an answer supported by data, not by a policy document (L13, `compliance.md` §1).

Record it as commit metadata, in the repository, where it survives tool changes:

```
Assisted-by: claude-code (model: <id>, session: <id>)
Authored-scope: agent-drafted, human-reviewed
Satisfies: FR-014, FR-015
Risk-class: R2
```

Three rules. **The human who merges is the author of record** — attribution documents provenance, it does not transfer responsibility. **Never make attribution retroactive or optional**; a field populated only when someone remembers is worse than none, because the absent values look like human authorship. And **record the scope, not just the tool**: "agent-drafted, human-reviewed" and "agent-authored, auto-merged under R0" are different facts and different risks.

## 5. The review problem

AI makes writing cheap and leaves review exactly as expensive as it was. **Review capacity is now the binding constraint on delivery**, and every practice below exists to spend it better rather than to spend more of it.

The sharpest version: _a reviewer who has to reverse-engineer intent from a diff is doing the most expensive possible kind of review, and agents generate exactly that kind of diff at scale._

**Five counter-measures, in order of leverage:**

1. **Smaller changes.** One task, one reviewable diff, one green run. An agent will happily produce a 900-line change; the constraint has to come from the task decomposition, not from the agent's restraint (`sdd-expert` — one task is one agent session).
2. **Spec first.** The reviewer reviews _against a stated intent_, not against their reconstruction of it. This is the single largest reduction in review cost available, and it is why `sdd-expert` is a dependency of this skill rather than a nice-to-have.
3. **Test first.** An agent that writes both the implementation and its tests has defined its own success criterion. Tests derived from acceptance criteria, written or reviewed before the implementation, remove that. `tdd-expert` owns the method.
4. **Scale review depth to risk class**, per §3. Reviewing an R0 dependency bump with the same care as an R3 schema change is how review capacity is wasted and how the R3 change gets three minutes.
5. **Cap in-flight agent work per reviewer.** A fleet that produces more review than the team can absorb has not increased throughput; it has moved the queue.

### Reviewer checklist for an AI-authored diff

These are the things agents get wrong that humans typically do not. Read for them first, then review normally.

- **Scope.** Does the diff touch anything the task did not name? Silent scope widening is the commonest failure (§10) and is caught by comparing the changed-file list against the task.
- **Tests.** Were any weakened, skipped, marked flaky, or had assertions loosened? `git diff -- tests/` is always a separate read.
- **Invented APIs and packages.** Does every imported symbol and every added dependency actually exist, at that version, with that signature? (§7, §10.)
- **Error paths.** Agents write the happy path well and the failure path plausibly. Read the catch blocks, timeouts, retries, and partial-failure behaviour.
- **Concurrency and idempotency.** Is the invoice-issuance path still idempotent under retry? Agents rarely reason about a second simultaneous caller.
- **Data-shape assumptions.** Is a field assumed always present, a list non-empty, a currency a float? These pass tests and fail on real data.
- **Duplication.** Did it reimplement something three modules away? An agent's context is bounded; the codebase is not.
- **Security surface.** Any change to authz, input validation, crypto, secrets or tenancy filtering is automatically a higher class however small the diff (`security.md` §5).
- **The summary.** Does the PR description match the diff? A confident summary of work not done is a known failure mode (§10), designed to be believed.

## 6. NIST SP 800-218A, and what it is not

**NIST SP 800-218 (SSDF) version 1.1** is the current final publication; **SP 800-218 Rev. 1 (SSDF version 1.2)** was released as an initial public draft on **17 December 2025** with comments closing **30 January 2026**, and remains a draft (_verified September 2026_, NIST CSRC). SSDF organises practices into four groups: **PO** Prepare the Organization, **PS** Protect the Software, **PW** Produce Well-Secured Software, **RV** Respond to Vulnerabilities.

**NIST SP 800-218A** — _Secure Software Development Practices for Generative AI and Dual-Use Foundation Models: An SSDF Community Profile_, published **26 July 2024** (_verified September 2026_, NIST CSRC). It augments SSDF v1.1 with practices, tasks and references specific to **AI model development across the life cycle**, and its stated audience is "producers of AI models, the producers of AI systems that use those models, and the acquirers of those AI systems". It adds treatment of training-data provenance and integrity, model weights as protected artefacts, model-specific vulnerability response, and the supply chain of datasets and pre-trained components.

**Say this plainly**: SP 800-218A is about _developing AI systems_. It **does not** address using AI to write ordinary software. If your team ships an invoice service and uses Claude Code to write it, 800-218A is not your profile — **SSDF v1.1 itself is**, and it already covers you, because "the developer was an agent" does not change PO, PS, PW or RV. If your invoice product gains a model-driven feature — a classifier that decides which invoices to flag, say — then 800-218A applies to _that component_, and so does `compliance.md` §3.

## 7. Licence and IP exposure

The risk is that generated code reproduces licensed material verbatim or near-verbatim and you ship it without the obligations attached. Real, but small in volume and concentrated in a recognisable shape: long, distinctive, well-known implementations — a specific algorithm, a recognisable parser, a widely copied utility.

**What a policy can realistically require**, in descending order of enforceability:

1. **Enable the provider's duplication/filtering controls** where offered, and record that they are on. Configuration, not aspiration.
2. **Run a licence/similarity scan on the release artefact**, not on every diff — whole-codebase scanning is a cadenced compliance activity, too slow and too noisy for a merge gate.
3. **Treat a near-verbatim match over a meaningful threshold as a defect**, triaged like a vulnerability.
4. **Keep the attribution record** (§4) so a question about a specific file can be answered.
5. **Do not attempt "the model must never produce licensed code".** It is unenforceable, and a policy nobody can comply with trains people to ignore policies.

The real exposure is usually not generated code at all — it is **dependencies the agent added**, whose licences nobody checked. That is `supply-chain.md` §5, and the CI allowlist handles it.

## 8. Secrets and data exposure

**A prompt is an egress channel.** Everything sent to a model has left your boundary under whatever terms govern that endpoint. Treat it exactly as you would treat an outbound HTTP call to a third party in a design review — because that is what it is.

| Question                   | Decide before adoption, not after                                                                                                                                                                                                                                          |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **What may be sent?**      | Source code: usually yes, under the deployment model below. **Production data, customer PII, invoice contents, payment identifiers, credentials, secret-manager values: no**, and enforce it rather than asking.                                                           |
| **Hosted or self-hosted?** | A hosted endpoint under an enterprise agreement with no-training terms is acceptable for source code for most teams. A self-hosted model is the answer where contract or regulation forbids the data leaving your infrastructure — and it costs real operational capacity. |
| **Logging and retention**  | What does the provider retain, for how long, who can read it, and does your DPA cover it? This is a supplier-management question (`compliance.md` §4).                                                                                                                     |
| **Your own logs**          | Agent transcripts contain whatever was in context. If code and config flow through them, they inherit the classification of the most sensitive thing in them, including retention and access control.                                                                      |
| **Fixtures and test data** | The most common accidental exfiltration path is a developer pasting real production data into a prompt to debug something. Give them a synthetic-data path that is easier than the real one.                                                                               |

Two mechanical controls do most of the work: **a redaction/blocklist layer in the agent's tooling** for files matching secret patterns and known-sensitive paths, and **secret scanning that runs on agent-authored commits before push** (`security.md` §5.1, L11). An agent will copy a credential into a fixture with complete confidence.

## 9. Agent-specific pipeline controls

Prompt instructions are suggestions. These are deterministic, and they are what actually bounds an agent.

| Control                                                                                                                                            | What it stops                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **Branch protection the agent cannot bypass** — no force-push, no self-approval, required checks, no admin override for agent identities           | The agent "fixing" CI by pushing past it                                                                          |
| **Hooks that block edits to protected paths** (`PreToolUse` denying writes to `specs/**`, `contracts/**`, `.github/workflows/**`, IaC, migrations) | Scope escape into the artefacts that define correctness                                                           |
| **CI is the only source of truth about whether tests pass**                                                                                        | The agent reporting green from a partial local run                                                                |
| **Mandatory human approval above a risk class**, enforced by CODEOWNERS on the paths that define the class                                         | R3 changes merged on momentum                                                                                     |
| **Rate and scope limits on automated changes** — max open agent PRs, max files per diff, max lines, no dependency additions without a human        | A fleet producing more review than the team can absorb                                                            |
| **A distinct identity per agent** (not a shared bot account)                                                                                       | Unattributable changes; an unrevocable credential                                                                 |
| **Admission control on the deploy path** (L3, `supply-chain.md` §7)                                                                                | Anything reaching production that the pipeline did not build — the control that makes every other one recoverable |

**Note which invariant each enforces.** These are not agent-specific rules bolted on; they are L3, L6, L9 and L17 made mechanical for a new kind of author.

## 10. Failure modes seen in practice

| Failure                                                                                                         | Detection                                                                          | Defence                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Silent scope widening** — the task said "add a currency field", the diff refactors the invoice model          | Changed-file list vs the task's named files; diff-size alert                       | Task cites requirement IDs (`sdd-expert`); reviewer checks scope first (§5)                                                                                                                                                                                                                                                                                                                     |
| **Weakened test** — an assertion loosened, a case skipped, a tolerance widened to make a run go green           | `git diff -- tests/` reviewed separately; CI check on deletions and `skip` markers | Test-first from acceptance criteria (`tdd-expert`); tests in a protected path                                                                                                                                                                                                                                                                                                                   |
| **Invented dependency** — an `import` of a package that has never existed                                       | Build failure, _or worse_, a successful install of a squatted name                 | Dependency allowlist; internal proxy with first-use approval (`supply-chain.md` §5, §7)                                                                                                                                                                                                                                                                                                         |
| **Credential in a fixture** — a real key copied into test data "to make it work"                                | Secret scanning on commit and push; full-history scan                              | Push protection; synthetic-data path easier than the real one (§8)                                                                                                                                                                                                                                                                                                                              |
| **Plausible-but-wrong migration** — syntactically valid, semantically destructive, no rollback                  | Migration review as its own class; dry-run against a production-shaped copy        | Migrations are `[HUMAN]` at R2 and above; L8 tested rollback                                                                                                                                                                                                                                                                                                                                    |
| **Twelve-file diff for a one-line fix** — incidental refactoring bundled with the change                        | Diff-size alert relative to the task                                               | Size caps (§9); "revert-only what was asked" as a task rule                                                                                                                                                                                                                                                                                                                                     |
| **Confident summary of work not done** — the PR description describes tests that were never run                 | Compare the PR body to the CI run and the diff                                     | CI is the only source of truth (§9); reviewers read the diff, never the summary                                                                                                                                                                                                                                                                                                                 |
| **Review-capacity overflow** — the fleet opens more PRs than anyone can read, so review becomes rubber-stamping | Open-PR age; approvals per reviewer per day; review time per diff                  | Cap in-flight agent work (§5); an unread PR is worse than an unwritten one                                                                                                                                                                                                                                                                                                                      |
| **Slopsquatting** — a hallucinated package name registered by an attacker who saw the same hallucination        | Dependency allowlist violations; new-dependency review                             | Same as invented dependency, plus: research on LLM package hallucination reported ~19.7% of recommended packages not existing, over 205,000 unique hallucinated names, and 58% of hallucinations repeating across re-runs — _repeatable_, therefore exploitable (Spracklen et al., 2025; **figures taken from a secondary summary of the paper, not the paper itself — verify before quoting**) |
| **Context-decay drift** — a long session where the agent's later work contradicts its earlier work              | Self-inconsistency in the diff; the same helper implemented twice                  | Bounded context per task; one task, one session (`sdd-expert`)                                                                                                                                                                                                                                                                                                                                  |

## 11. Adoption ladder

Each rung is a prerequisite for the next. Do not skip; a skipped rung shows up as an incident, not a warning.

| Rung  | Put in place                                                                                                                     | Unlocks                                                                          |
| ----- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| **1** | **A trustworthy pipeline**: CI the single source of truth, trunk releasable (L6), rollback tested (L8)                           | Anything. Below this, agents amplify a broken system — the DORA finding, applied |
| **2** | **Attribution on every AI-authored change** (§4); risk classes assigned at Intake (L1, L2)                                       | Measurement. You cannot manage what you cannot count                             |
| **3** | **Deterministic guardrails**: branch protection, protected-path hooks, push-protected secret scanning, dependency allowlist (§9) | R0–R1 autonomy                                                                   |
| **4** | **Spec-first and test-first above R1** (`sdd-expert`, `tdd-expert`), review depth scaled to class                                | R2 drafting. The rung most teams skip, and the one that makes review affordable  |
| **5** | **Explicit autonomy envelopes**, written and enforced (`fusion-flow`); in-flight caps per reviewer                               | R3 under a named owner                                                           |
| **6** | **Measured**: rework rate, change-failure rate and review latency _split by authorship_ (`metrics.md`)                           | Any further increase in autonomy — with evidence to justify or reverse it        |

**Rung 6 is the gate that matters.** If change-failure and rework rates are not split by authorship, you cannot tell whether agent autonomy is helping, and every argument about it is anecdote against anecdote. DORA's finding is a population average. **Your team's number is the only one that should govern your policy** — and you can only have it if you started at rung 2.

Related: `fusion-flow` (autonomy envelopes, R0–R4, runtime enforcement — the authority on the envelope format), `sdd-expert` (specification as the reviewable statement of intent), `tdd-expert` (tests the agent cannot define for itself), `lifecycle-models.md` (risk classes), `build-pipeline.md` (branch protection and CI mechanics), `security.md` (secret handling, scanner placement), `supply-chain.md` (dependency policy, slopsquatting controls), `compliance.md` §3 (shipping a product that contains AI), `metrics.md` (authorship-split delivery metrics), `anti-patterns.md`.
