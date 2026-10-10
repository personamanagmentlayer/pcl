# Toolchain

_Read when choosing or wiring the tooling that carries the spec artefacts — and before naming any version number._

## 1. The choice

Three ways to run SDD. The artefacts are identical in all three; only the machinery differs.

|                    | (a) GitHub Spec Kit                                                              | (b) AWS Kiro                                                        | (c) Minimal in-repo convention                                                    |
| ------------------ | -------------------------------------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| **What it is**     | A CLI that scaffolds artefact templates and slash commands into your agent       | A spec-driven IDE with built-in approval gates                      | `specs/`, the templates in `assets/`, `scripts/audit_spec.py` in CI               |
| **Agent coupling** | 30+ agents supported; artefacts are plain Markdown                               | Kiro IDE and its CLI                                                | None                                                                              |
| **Gates**          | Optional commands (`/speckit.clarify`, `/speckit.checklist`, `/speckit.analyze`) | Enforced approval steps between phases                              | Your CI job and your review rules                                                 |
| **Parallelism**    | `[P]` markers in `tasks.md`                                                      | Dependency graph, concurrent waves                                  | `[P]` markers, enforced by file-disjointness                                      |
| **Constitution**   | First-class (`.specify/memory/constitution.md`)                                  | Steering files (broader, less normative)                            | `docs/constitution.md` + a G2 checklist                                           |
| **Cost**           | A directory convention and a template dialect to learn                           | Editor lock-in for the whole team                                   | You write and maintain the audit script                                           |
| **Choose when**    | Multiple agents, multiple repos, you want the commands and templates for free    | The team is already in Kiro and values enforced gates in the editor | You have 1–2 repos, an opinionated review culture, and want zero new dependencies |

**Choose (c) more often than you expect.** The value of SDD is in the artefacts and the gates, not the generator. Teams adopting Spec Kit routinely override half its templates within a month; the ones that succeed with (c) wrote four templates once and put a 40-line script in CI. Pick (a) when you need one convention across many repos and agents, or want `/speckit.analyze` and `/speckit.converge` without building them. Pick (b) only if the whole team is already in Kiro — its strength is the enforced approval gate, and that evaporates the moment half the team uses another editor.

## 2. (a) GitHub Spec Kit

Latest release **v1.0.3, 1 September 2026** (verified September 2026). The project states it favours adaptability over strict semver guarantees, so pin a tag rather than tracking `main`.

```bash
uv tool install specify-cli                       # from PyPI
uv tool install specify-cli \
  --from git+https://github.com/github/spec-kit.git@v1.0.3   # pinned tag
specify version
specify init 042-invoice-export --integration copilot
specify self check          # verify the install and the agent integration
specify self upgrade        # upgrade the CLI
specify integration list    # which agents are supported
specify extension add bug   # bundled bug-workflow extension
specify preset add <name>   # a bundle of extensions/templates
```

_(commands verified September 2026 against the Spec Kit installation docs)_

**Layout it creates:**

```
.specify/
  memory/constitution.md     # the articles (G0)
  templates/                 # spec / plan / tasks templates
  extensions/                # e.g. bug
  presets/
  overrides/                 # your local template edits — use this, not templates/
scripts/
specs/042-invoice-export/
```

**Slash commands** (verified September 2026):

| Command                  | Mode      | Gate                                                                         |
| ------------------------ | --------- | ---------------------------------------------------------------------------- |
| `/speckit.constitution`  | GOVERN    | G0                                                                           |
| `/speckit.specify`       | SPECIFY   | → G1                                                                         |
| `/speckit.clarify`       | SPECIFY   | optional; resolves `[NEEDS CLARIFICATION]` (S4)                              |
| `/speckit.checklist`     | SPECIFY   | optional; "unit tests for the specification"                                 |
| `/speckit.plan`          | PLAN      | → G2                                                                         |
| `/speckit.tasks`         | DECOMPOSE | → G3                                                                         |
| `/speckit.taskstoissues` | DECOMPOSE | exports tasks to issue trackers                                              |
| `/speckit.implement`     | EXECUTE   | → G4                                                                         |
| `/speckit.analyze`       | AUDIT     | optional; cross-artifact consistency                                         |
| `/speckit.converge`      | AUDIT     | assesses the codebase against the artefacts and appends remaining work (S10) |

`clarify`, `checklist` and `analyze` are marketed as optional. **Treat `clarify` and `analyze` as mandatory** — they are the mechanical enforcement of S4 and S10 respectively. `checklist` is genuinely optional if your G1 review is real (`references/governance.md` §5).

**Costs, honestly:** the template dialect is opinionated and its constitution articles assume a library-first, CLI-exposing, strict-TDD posture that many product teams will need to adapt (see `references/governance.md` §3). Put your edits in `.specify/overrides/`, never in `templates/`, or `specify self upgrade` will overwrite them. Spec Kit's documented use phases — 0-to-1 greenfield, creative exploration (parallel implementations across stacks), and iterative enhancement of existing systems — are a fair description of where it earns its keep.

## 3. (b) AWS Kiro

Three files per spec — `requirements.md` (user stories plus EARS acceptance criteria), `design.md`, `tasks.md` — with **approval gates between Requirements → Design → Tasks → Execution**. Tasks carry a dependency graph and independent tasks are grouped into concurrent **waves**. Spec creation comes in Requirements-First, Design-First and Quick Spec variants, plus a separate bugfix spec type. **Steering files** hold persistent project context across specs.

Map it onto this skill's spine: `requirements.md` is `spec.md` (its EARS criteria are your `AC-###.#`), `design.md` is `plan.md` plus `data-model.md` plus `contracts/`, `tasks.md` is `tasks.md`, steering files are a weaker constitution. Kiro's waves are `references/agent-loop.md` §6, enforced by the IDE.

**Fits when:** the whole team lives in the IDE and the enforced approval step is the discipline you lack. **Does not fit when:** you need the artefacts to drive a CI gate, a non-Kiro agent, or a review process that lives in pull requests. Steering files are not a constitution: they are context, not enforcement, and nothing blocks a design that contradicts them (S9 has no mechanism here unless you add one).

## 4. (c) The minimal in-repo convention

```
docs/constitution.md              # or .specify/memory/constitution.md, the path is a convention
specs/
  README.md                       # generated registry
  042-invoice-export/
    spec.md plan.md research.md data-model.md contracts/ tasks.md traceability.md
scripts/audit_spec.py
.github/workflows/spec-audit.yml
CLAUDE.md / AGENTS.md
```

That is the whole toolchain. Four templates from `assets/`, one script, one workflow. It beats (a) and (b) when: you have one or two repos; your review culture already enforces things; you want no dependency that can go unmaintained; or you need artefact shapes that neither tool's templates produce.

Its real cost is the script. Budget a day for the first version — ID extraction, orphan detection, the four coverage metrics (`references/traceability.md` §6) — and an hour a quarter thereafter.

## 5. Portability

Keep the mapping explicit so a tool change is a rename, not a migration.

| Concept              | Spec Kit                          | Kiro                                  | Minimal                                      |
| -------------------- | --------------------------------- | ------------------------------------- | -------------------------------------------- |
| Non-negotiable rules | `.specify/memory/constitution.md` | steering files (weaker)               | `docs/constitution.md`                       |
| WHAT & WHY           | `specs/NNN-name/spec.md`          | `requirements.md`                     | `spec.md`                                    |
| HOW                  | `plan.md`                         | `design.md`                           | `plan.md`                                    |
| Entities             | `data-model.md`                   | inside `design.md`                    | `data-model.md`                              |
| Interfaces           | `contracts/`                      | inside `design.md`                    | `contracts/`                                 |
| Work units           | `tasks.md`, `[P]` markers         | `tasks.md`, waves                     | `tasks.md`, `[P]` markers                    |
| Ambiguity marker     | `[NEEDS CLARIFICATION: …]`        | inline questions at the approval gate | `[NEEDS CLARIFICATION: …]` + `OQ-###`        |
| Consistency check    | `/speckit.analyze`                | IDE gate                              | `scripts/audit_spec.py`                      |
| Drift reconciliation | `/speckit.converge`               | manual                                | `audit_spec.py --drift` + converge procedure |
| Defect flow          | `bug` extension, `.specify/bugs/` | bugfix spec type                      | a spec with a `DEFECT` header                |

**The rule that prevents lock-in: the artefacts are plain Markdown in the repository; the tool is replaceable.** Concretely — no artefact may live only in a tool's database, a cloud workspace, or a chat thread. If you cannot `git grep 'FR-011'` and find the requirement, its tasks and its tests, you do not have SDD, you have a subscription.

Wiring to the agent of the day is then trivial: point the agent at the files. No adapter, no export, no per-agent format. That is also why Spec Kit supporting 30+ agents is less impressive than it sounds — it is supporting 30+ ways to say "read this Markdown file".

## 6. CI wiring

One workflow, three jobs' worth of work. Versions marked below were verified September 2026; re-check before copying (§10).

```yaml
# .github/workflows/spec-audit.yml
name: spec-audit
on:
  pull_request:
    paths:
      ['specs/**', '.specify/**', 'docs/constitution.md', 'src/**', 'tests/**']

permissions:
  contents: read
  pull-requests: write # required only for the comment step

jobs:
  audit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7 # latest major verified September 2026
        with: { fetch-depth: 0 }

      - uses: actions/setup-python@v7 # latest major verified September 2026
        with: { python-version-file: '.python-version' }

      - name: Audit spec artefacts
        id: audit
        run: |
          python scripts/audit_spec.py specs/ \
            --format json --out audit.json \
            --fail-on error \
            --markdown-summary audit.md

      - uses: actions/upload-artifact@v7 # latest major verified September 2026
        if: always()
        with:
          name: spec-audit-report
          path: |
            audit.json
            audit.md

      - name: Comment findings on the PR
        if: always() && github.event.pull_request.head.repo.full_name == github.repository
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
        run: |
          gh pr comment "${{ github.event.pull_request.number }}" \
            --body-file audit.md --edit-last --create-if-none

      - name: Regenerate the spec registry and fail on drift
        run: |
          python scripts/audit_spec.py specs/ --emit-registry specs/README.md
          git diff --exit-code -- specs/README.md \
            || { echo "::error::specs/README.md is stale — regenerate and commit"; exit 1; }
```

Details that decide whether this survives:

- **`fetch-depth: 0`** — merge-base diffs need full history; without it, diff-based checks silently pass.
- **`--edit-last --create-if-none`** — edits one comment instead of adding a new one per push. Comment spam gets bots muted.
- **The fork guard** on the comment step — `pull_request` from a fork has a read-only token; without the guard the job fails on every external contribution.
- **`--fail-on error`** is the adoption dial: `none` → `warning` → `error` (`references/governance.md` §9).
- **Keep it under 60 seconds.** A slow gate is a bypassed gate.
- **`python-version-file`** rather than a pinned literal — the version lives in one place and this file never lies about it.

### Pre-commit

Two cheap local checks. Fast ones only; anything over a second belongs in CI.

```yaml
# .pre-commit-config.yaml
repos:
  - repo: local
    hooks:
      - id: spec-audit-fast
        name: spec audit (structure only)
        entry: python scripts/audit_spec.py --structure-only --fail-on error
        language: system
        files: ^specs/.*\.md$
        pass_filenames: true

      - id: task-id-in-commit
        name: commit subject cites a task
        entry: python scripts/audit_spec.py --check-commit-msg
        language: system
        stages: [commit-msg]
```

`--structure-only` checks ID format, tombstone syntax and the absence of `[NEEDS CLARIFICATION]` in a spec marked past G1 — all pure text work, milliseconds. Coverage metrics need the test suite, so they stay in CI.

The `commit-msg` hook enforces `T-###:` prefixes, which is what makes `git log --grep 'T-021'` work forever (`references/traceability.md` §4). Enforce it only on branches matching `^[0-9]{3}-`, or every `chore:` commit becomes an argument.

## 7. The agent integration surface

`CLAUDE.md` (or `AGENTS.md`, same content) is the entry point every agent reads unprompted. Keep it a router, not a manual.

```markdown
# Repository guide

## Before writing any code

1. Read `docs/constitution.md`. It outranks every plan (S9).
2. Identify the active spec: the branch name is the spec folder,
   e.g. branch `042-invoice-export` → `specs/042-invoice-export/`.
3. Read that spec's `spec.md`, then `plan.md`, then your task line in `tasks.md`.

## Rules

- Never edit `specs/**/spec.md`, `specs/**/contracts/**`, or `docs/constitution.md`.
  Escalate instead (`references/agent-loop.md` §7).
- Never resolve a `[NEEDS CLARIFICATION]` marker. Ask.
- Every test names the requirement it verifies: `@pytest.mark.covers("FR-011")`.
- Every commit subject starts with its task ID: `T-021: …`.

## Commands

- Tests: `pytest -q`
- Spec audit: `python scripts/audit_spec.py specs/ --fail-on error`
```

Under 40 lines. `CLAUDE.md` competes for the same context budget as the spec; every paragraph you add here is a paragraph of `spec.md` the agent reads less carefully. Pair it with the deterministic hooks in `references/agent-loop.md` §5 — this file states the rules, the hooks enforce them.

## 8. Artefact hygiene

**Where specs live:** in the repository whose code implements them. A spec in a wiki, a ticket tracker, or a docs site is not versioned with the code and is stale within a release (S12). For a capability spanning repos, the spec lives in the repo that owns the contract; other repos reference it by path and commit.

**After the capability ships: archive, never delete.**

```
specs/042-invoice-export/          # status: SHIPPED, stays in place
specs/_archive/017-legacy-dunning/ # status: ARCHIVED, capability removed
```

A shipped spec stays where it is — it is the current description of behaviour that exists, and the next change to that capability amends it (S11). Only a spec whose capability has been _removed_ moves to `_archive/`, with a one-line header saying what removed it and when. Deleting either one destroys the link between a requirement ID in an old test and the requirement it names, which is exactly the link `git log` needs three years later when someone asks why the export excludes credit notes.

The registry (`specs/README.md`) carries the status, so `ARCHIVED` specs stop appearing in the debt metrics without disappearing from history.

## 9. Linting requirements: script vs LLM

Two reviewers, different competences. Use both; do not swap them.

|                  | `scripts/audit_spec.py`                                                                                                                                                                                | An LLM reviewer                                                                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Checks**       | ID format and uniqueness; tombstone syntax; zero `[NEEDS CLARIFICATION]`; every FR cited by ≥1 task; every AC has an annotated test; orphan tasks/tests; registry freshness; required sections present | Is this requirement singular (S3)? Does it leak HOW (S2)? Is this SC actually measurable (S5)? Is this AC observable or a restatement? Are FR-011 and FR-017 contradictory? |
| **Property**     | Deterministic, fast, blocking                                                                                                                                                                          | Probabilistic, slower, advisory                                                                                                                                             |
| **Failure mode** | Passes a spec full of vague, untestable prose with perfect IDs                                                                                                                                         | Hallucinates a contradiction; misses a real one; disagrees with itself across runs                                                                                          |
| **Verdict**      | Gate on it                                                                                                                                                                                             | Never gate on it                                                                                                                                                            |

The script enforces _form_; the LLM critiques _content_. Both are necessary because the script cannot tell "The system shall handle errors gracefully" from a real requirement, and the LLM cannot be trusted to block a merge. Run the LLM reviewer as a PR comment feeding the human G1 reviewer — its job is to make the reviewer's 30 minutes sharper, not to replace them. `/speckit.checklist` and `/speckit.analyze` are exactly this category of tool: useful, non-deterministic, advisory.

## 10. Verify, don't remember

Model knowledge of tool versions decays and was never reliable. Before you write a version number into a plan, a workflow file or a doc, check it.

| Tool                                     | Where to check                                            | State here                                                                                                             |
| ---------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| GitHub Spec Kit / `specify` CLI          | `github.com/github/spec-kit/releases`; `specify version`  | **v1.0.3, released 1 September 2026 — verified September 2026.** Pin a tag; the project does not promise strict semver |
| `actions/checkout`                       | its Releases page                                         | **latest major v7 — verified September 2026**                                                                          |
| `actions/setup-python`                   | its Releases page                                         | **latest major v7 — verified September 2026**                                                                          |
| `actions/upload-artifact`                | its Releases page                                         | **latest major v7 — verified September 2026**                                                                          |
| AWS Kiro                                 | `kiro.dev` docs and changelog                             | Ships as an IDE; features move between releases — check the changelog, do not quote a version                          |
| `uv` / `uvx`                             | `astral.sh/uv` releases                                   | Not verified here — check before pinning                                                                               |
| `pytest`, `pre-commit`, your test runner | **the lockfile in the repo**                              | Never quote from memory                                                                                                |
| Python, Node, JDK, Go                    | `.python-version`, `.nvmrc`, `go.mod`, the toolchain file | Never quote from memory                                                                                                |

Rules: (1) a version in a spec or plan cites where it was checked and when; (2) where a lockfile exists, the lockfile is the answer and quoting anything else is a bug; (3) Action majors move — pin the major, re-verify each audit, SHA-pin if your security posture requires it; (4) when you cannot verify, write "check the lockfile" rather than a number. A confidently wrong version costs an hour of someone's debugging; the honest gap costs thirty seconds.

Related: `references/workflow.md` (which mode maps to which command), `references/traceability.md` §8 (the audit job in detail), `references/agent-loop.md` §5 (hooks), `references/governance.md` §9 (adoption dial), `assets/*.template.md` (the templates the minimal convention uses), `scripts/audit_spec.py` (flags referenced above).
