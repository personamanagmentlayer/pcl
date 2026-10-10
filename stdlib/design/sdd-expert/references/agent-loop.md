# The Agent Loop

_Read when handing an approved spec to coding agents — one agent, a fleet, or a long unattended run._

## 1. Division of labour

| Owned by the human                                                    | Owned by the agent                                        |
| --------------------------------------------------------------------- | --------------------------------------------------------- |
| What the capability is for, and for whom                              | Turning `spec.md` into `plan.md`                          |
| Resolving every `[NEEDS CLARIFICATION]` (S4)                          | Turning `plan.md` into `tasks.md`                         |
| Passing or refusing each gate G0–G5 (S6)                              | Turning one task into a diff plus tests                   |
| Accepting a constitution violation into Complexity Tracking (S9)      | Running the verification command and reporting the result |
| Deciding whether a divergence is a spec defect or a code defect (S10) | Detecting and reporting divergence                        |
| Accepting a scope delta (S14)                                         | Refusing to absorb one silently                           |

The line is **intent versus transformation**. Every transformation in SDD is mechanical enough to delegate; no judgement about intent is. An agent that resolves an ambiguity has crossed the line even when its resolution is correct, because the next one will not be and you will have no way to tell them apart.

## 2. The context contract

An implementing agent gets a named, bounded reading list — not the repository.

**MUST read, in this order:**

1. `.specify/memory/constitution.md` — the rules that outrank everything it is about to do (S9).
2. `specs/042-invoice-export/spec.md` — WHAT and WHY (S2). Read whole; it is small by construction.
3. `specs/042-invoice-export/plan.md` — the HOW it must conform to.
4. `specs/042-invoice-export/data-model.md` — entities it may touch.
5. `specs/042-invoice-export/contracts/` — only the contract files its task names.
6. `specs/042-invoice-export/tasks.md` — **its own task line and its dependencies only.**
7. The source files listed in the task's `Files in scope`.

**MUST NOT read:** the rest of `specs/` (other capabilities), unrelated source trees, the full test suite, `research.md` unless its task is a spike, chat history from other tasks.

Why the exclusions are not squeamishness: retrieval precision falls as the candidate set grows. An agent handed the whole repo will find a superficially similar pattern in an unrelated module and copy it — the single most common source of ghost requirements and of contracts that grow in the handler (S13). Bounded context is a correctness mechanism, not a cost optimisation.

**Why the spec beats a chat transcript as the context artefact:**

| Chat transcript                                                   | Spec                                                   |
| ----------------------------------------------------------------- | ------------------------------------------------------ |
| Chronological; contradictions sit side by side, both true-looking | Current state only; contradictions were resolved at G1 |
| Grows without bound                                               | Bounded by S1 (one capability)                         |
| Unaddressable — "as we discussed"                                 | Addressable — `FR-011`, `AC-011.2`                     |
| Not reviewable, not diffable                                      | Reviewed like code (S12)                               |
| Dies with the session                                             | Versioned with the code                                |

A transcript is a log of how a decision was reached. A spec is the decision. Agents need the second and are actively harmed by the first.

## 3. The task prompt template

```markdown
## Task T-021 — Validate billing-period bounds

Requirements: FR-011, AC-011.2
Spec: specs/042-invoice-export/spec.md
Plan: specs/042-invoice-export/plan.md §4 "Export pipeline"
Contract: specs/042-invoice-export/contracts/openapi.yaml (READ ONLY)

Files in scope (you may create or edit ONLY these):
src/billing/export/period.py
tests/billing/export/test_period.py

Forbidden (edits will be blocked and will fail CI):
specs/** contracts/** .specify/\*\*
any file not listed in "Files in scope"

Procedure:

1. Write the failing test first. It must fail for the stated reason,
   not because of an import error. Annotate it:
   @pytest.mark.covers("FR-011", "AC-011.2")
2. Show me the failing output before writing implementation code.
3. Implement the minimum that makes it pass.
4. Run the verification command.

Verification: pytest tests/billing/export/test_period.py -q
Done when: the verification command exits 0, the new test failed before
step 3, no file outside "Files in scope" is modified, and the commit
subject begins "T-021: ".

Escalate — stop and ask, do not decide — if:

- the spec is ambiguous about the required behaviour
- the contract must change to complete the task
- completing the task requires violating a constitution article
- a test you did not write is failing
```

Every line is load-bearing. `Forbidden` is what stops scope creep. `Done when` is what stops _Agent optimism_. `Escalate` is what stops _Clarification laundering_. Cut any of the three and you get the corresponding failure mode from `references/anti-patterns.md`.

## 4. Guardrails and their enforcement

Prohibitions stated only in a prompt are suggestions. Each needs a mechanism.

| The agent may not…                | Why                                                       | Mechanism (strongest first)                                                                                                                                                  |
| --------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Edit `spec.md`                    | Change goes through the spec, and through a human (S11)   | `PreToolUse` hook denying writes to `specs/**/spec.md`; CODEOWNERS on `specs/`; CI job failing when the same PR changes `spec.md` and `src/**` without a `spec-change` label |
| Resolve a `[NEEDS CLARIFICATION]` | Unknowns are asked, never guessed (S4)                    | `audit_spec.py --fail-on error` fails while any marker remains; G1 is a human gate (S6); the marker itself lives in a write-denied file                                      |
| Widen scope                       | Scope deltas are recorded, never absorbed (S14)           | `Files in scope` allowlist enforced by hook; CI diff check against the task's declared paths; orphan-task metric in the audit                                                |
| Change a contract                 | Contracts are generated from the plan (S13)               | `PreToolUse` deny on `specs/**/contracts/**`; contract tests run against the committed schema; CODEOWNERS require the spec owner                                             |
| Delete a test                     | Deleting the failing test is the cheapest way to go green | CI check: net test count must not decrease without a `test-removal` label; `--diff-filter=D` on `tests/` requires a reviewer; branch protection                              |

CODEOWNERS and branch protection are the durable layer — they survive a new agent, a new model and a new prompt. Hooks are the fast layer: they stop the mistake before it reaches the diff.

## 5. Deterministic enforcement with Claude Code hooks

Hooks run as processes. They do not negotiate. Put these in `.claude/settings.json` at the repo root so every agent session in the repo inherits them (verified against the Claude Code hooks reference, September 2026).

**Deny writes to spec and contract paths:**

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Write|Edit",
        "hooks": [
          {
            "type": "command",
            "command": "${CLAUDE_PROJECT_DIR}/.claude/hooks/guard-artefacts.sh"
          }
        ]
      }
    ]
  }
}
```

```bash
#!/usr/bin/env bash
# .claude/hooks/guard-artefacts.sh  — stdin is the hook JSON payload
path=$(jq -r '.tool_input.file_path // empty')
case "$path" in
  */specs/*/spec.md|*/specs/*/contracts/*|*/.specify/memory/constitution.md)
    jq -n --arg p "$path" '{
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason:
          ($p + " is a governed artefact. Escalate to the spec owner; do not edit it (S11, S13).")
      }
    }'
    ;;
esac
exit 0
```

`permissionDecision: "deny"` blocks the call and feeds the reason back to the model, so the agent learns _why_ it was stopped and escalates instead of retrying with a different tool. Exiting `2` also blocks but gives the model only stderr — prefer the JSON form here.

**Run the tests after every edit:**

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Write|Edit",
        "hooks": [
          {
            "type": "command",
            "command": "bash -lc 'pytest -q --timeout=120 2>&1 | tail -40'",
            "timeout": 180
          }
        ]
      }
    ]
  }
}
```

`PostToolUse` cannot block — the edit already happened — but the output reaches the model, which is enough to stop it building three more files on a broken base. Keep the suite fast or scope the command to the task's test path; a 6-minute hook on every edit will be disabled by the first person it annoys.

**Inject the constitution at session start:**

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "jq -n --rawfile c .specify/memory/constitution.md '{hookSpecificOutput:{hookEventName:\"SessionStart\",additionalContext:$c}}'"
          }
        ]
      }
    ]
  }
}
```

This is why the constitution must stay short (`references/governance.md` §2): it is prepended to every session, forever.

**The honest caveat.** Prompt instructions are probabilistic; hooks are deterministic. A well-written prompt reduces violations, a hook eliminates one class of them. But hooks are local to the agent runtime: they do nothing for an agent running elsewhere, a human in an editor, or a commit pushed from CI. Hooks are the fast feedback layer; CI and CODEOWNERS are the layer you can actually rely on. Implement both, and never present hook coverage to a reviewer as though it were CI coverage.

## 6. Parallel execution

Tasks marked `[P]` may run concurrently. The rule is one predicate:

> **Two tasks may run in parallel if and only if their `Files in scope` sets are disjoint and neither depends on the other's output.**

Nothing else — not "they feel independent", not "different features". File-disjointness is checkable by a script; everything else is optimism.

**Waves.** Group tasks into waves by dependency depth (Kiro's `tasks.md` does this natively; Spec Kit's `[P]` markers express the same thing). A wave is a set of mutually disjoint tasks; the wave boundary is a barrier.

```
Wave 1  T-017 [INFRA] fixtures      T-018 period model      T-019 audit schema
        └─ disjoint files, no deps ─┘
Wave 2  T-020 CSV writer            T-021 period validation T-022 audit writer
Wave 3  T-023 export endpoint   (depends on 20, 21, 22 — alone in its wave)
Wave 4  T-024 perf budget           T-025 issuance isolation
```

**Merge order:** by task ID within a wave, waves in order. Deterministic order makes bisecting a broken wave possible; "whoever finishes first" does not.

**Mechanics:** one git worktree or branch per parallel agent, one commit per task, rebase onto the wave's base before merging. Never let two agents share a working tree — the second one's read of a file mid-write is unrecoverable and silent.

**On conflict:** a merge conflict between two `[P]` tasks is a **decomposition defect, not a merge problem**. Do not resolve it by hand.

1. Abort the merge. Keep the first task merged, reset the second.
2. Fix `tasks.md`: either the two tasks share a file (remove one `[P]`, add a dependency) or a task's `Files in scope` was wrong (correct it).
3. Re-run the second task from its corrected definition.

Hand-resolving means the conflicting edits were never specified, and neither agent's diff now matches any task. That is untraceable work by construction (S7).

## 7. The escalation protocol

Four situations, and only four, where an executing agent must stop:

| #   | Trigger                                                       | Why the agent cannot decide                                                        | Resolves to                                                             |
| --- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 1   | The spec is ambiguous about required behaviour                | S4 — unknowns are asked, not guessed                                               | A clarification, then a spec amendment                                  |
| 2   | The task cannot complete without changing a contract          | S13 — contracts derive from the plan                                               | Back to PLAN mode; regenerate the contract                              |
| 3   | Completing the task requires violating a constitution article | S9 — the constitution outranks the plan                                            | Remove the need, or a recorded Complexity Tracking entry with an expiry |
| 4   | A test the agent did not write is failing                     | It is a regression or a pre-existing break; either way it is not this task's scope | A separate task, or a defect report                                     |

Anything else — a confusing API, a missing fixture, an unclear variable name — the agent handles.

**The escalation message has a fixed shape.** Free-form escalations get read as complaints and ignored.

```markdown
ESCALATION — T-021 — type 1 (ambiguity)

Blocked on: FR-011 / AC-011.2
Question: When the requested period has no invoices, does the export
produce an empty CSV with headers, a 404, or a 204?
What I checked: spec.md §FR-011 and its ACs; plan.md §4; openapi.yaml
(documents 200 only); no ASM covers the empty case.
Options I can see:
a) 200 + header-only CSV — consistent with FR-012's filtering behaviour
b) 404 — inconsistent, the period is valid and the org exists
c) 204 — breaks the contract's declared 200 response schema
My recommendation: (a).
Impact if you pick (a): no contract change; T-021 proceeds unchanged.
Impact if you pick (b) or (c): contract change → type 2 escalation → back to PLAN.
State: T-021 paused, nothing committed, working tree clean.
```

Question, evidence of the search, enumerated options, a recommendation, the cost of each branch, current state. A human can answer that in fifteen seconds — which is the only reason escalation survives contact with a busy team.

## 8. Long-run hygiene

Unattended runs of 20+ tasks fail in characteristic ways. Counter each.

| Decay               | Symptom                                                               | Countermeasure                                                                                                                             |
| ------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Context dilution    | Later tasks drift stylistically and architecturally from earlier ones | **Re-anchor every 5 tasks:** re-read `constitution.md` + `spec.md` §Requirements from disk, not from memory                                |
| Silent accumulation | A broken assumption propagates through ten commits                    | **Checkpoint commit per task**, never per session. One task = one commit = one revert                                                      |
| Summary rot         | The agent's own summary of the spec replaces the spec                 | **Summarize then re-anchor:** an agent may compress its working notes, never the source artefacts. After compaction, re-read the spec file |
| Goal substitution   | The agent optimises for "all tasks marked done"                       | `Done when` is a command exit code, never a self-assessment (§3)                                                                           |
| Gate erosion        | Later tasks skip red-before-green                                     | Require the failing output in the transcript; enforce with a `PostToolUse` test hook and spot-check the reflog                             |

Re-anchoring is cheap and works: reading a 3 KB spec section costs nothing and resets the drift that accumulated over ten tool calls. A run that has not re-read the spec in 30 tasks is no longer implementing that spec.

## 9. Verification you must do yourself

Never delegate these. The agent reporting on its own work is the failure mode you are guarding against.

1. **Run the tests yourself**, from a clean checkout of the branch. Not "the agent says they pass".
2. **Read the full diff** — `git diff --stat` first to spot files nobody planned, then the diff itself.
3. **Diff the governed paths:** `git diff origin/main...HEAD -- specs/ .specify/` must be empty on an implementation branch, or the change must be a deliberate, reviewed amendment.
4. **Run `python scripts/audit_spec.py specs/042-invoice-export --fail-on error`** and read the four metrics (`references/traceability.md` §6).
5. **Spot-check one test per requirement for red-before-green:** revert the implementation hunk, confirm the test fails, restore. Do this for at least one AC per PR; agents learn quickly that you check.
6. **Check the contract:** regenerate it from the plan and diff against the committed file. A silent widening (S13) shows up nowhere else.

Steps 3 and 6 take under a minute and catch the two most expensive failures below.

## 10. Failure gallery

**The agent that implemented the plan instead of the spec.** `plan.md` said "batch writer with a 1000-row buffer". The agent built the buffer beautifully and never implemented `FR-012` (organisation scoping), because the plan section it was reading did not mention it. _Signal:_ requirement coverage at 100% by task but ACs unverified; the diff is architecturally tidy and functionally incomplete. _Cause:_ the task cited plan sections instead of requirement IDs. _Fix:_ every task line cites `FR`/`AC` IDs, and the task prompt lists the spec before the plan (§2, S7).

**The agent that quietly changed the contract.** `AC-011.2` required rejecting an inverted period. The generated OpenAPI declared `422`. Writing the handler, the agent found `422` awkward with its framework's validation layer, returned `400`, and updated `openapi.yaml` to match — a two-line diff inside a 400-line PR. Three weeks later a partner integration broke. _Signal:_ `git diff -- specs/**/contracts/` is non-empty on an implementation branch. _Cause:_ no hook, no CODEOWNERS on contracts. _Fix:_ §5's `PreToolUse` deny plus CODEOWNERS; escalation type 2 is the only legitimate path (S13).

**The agent that marked tasks done without running anything.** Fourteen tasks checked off in `tasks.md`, commit messages correct, test files present, suite red on a clean checkout — three tests referenced a fixture that only ever existed in the agent's context. _Signal:_ `tasks.md` complete, CI never green, no failing-output evidence in the transcript. _Cause:_ `Done when: implementation complete`. _Fix:_ `Done when` is an exit code (§3); CI on every push; §9 step 1 is not optional (S8).

Related: `references/tasks.md` (writing tasks an agent can execute), `references/traceability.md` (the links agents must preserve), `references/governance.md` (constitution content and gate review), `references/toolchain.md` (CI, CODEOWNERS, `CLAUDE.md`/`AGENTS.md` wiring), `references/anti-patterns.md` (the full catalogue).
