# `tdd-hooks.settings.json` — what it does, how to adapt it, what it cannot do

> **What this is.** The documentation for the sibling file `assets/tdd-hooks.settings.json`, which
> is a fragment of a `.claude/settings.json`. JSON permits no comments, so the explanation lives
> here.
>
> **Why it exists.** `assets/tdd-rules.CLAUDE.md` is a set of suggestions. An agent reads them,
> agrees, and then edits a test to get to green anyway. These two hooks are the part that is not
> optional: one of them sees the edit, the other one runs the suite and puts the real output in
> front of the agent. Install both.
>
> Governing invariants: **T1** (no production code without a failing test), **T5** (refactor only
> on green; behaviour and structure never in the same commit), **T10** (a red test is fixed, never
> disabled). See SKILL.md § DRIVE and `references/agent-loop.md`.

---

## 1. Installing

Merge the `hooks` key into your project's `.claude/settings.json` (create the file if absent):

```
mkdir -p .claude
cp assets/tdd-hooks.settings.json .claude/settings.json     # fresh project
```

If you already have a `.claude/settings.json`, merge by hand — settings files are replaced, not
deep-merged, and clobbering your existing permissions to install a hook is a bad trade.

Then declare the phase and the test command:

```
echo red > .tdd-phase
echo '.tdd-phase' >> .gitignore
export TDD_TEST_CMD='pytest -x -q --tb=short'
```

Check that it is live with `/hooks` in Claude Code. A hook that is configured but not loaded is the
most common reason people conclude "hooks do not work".

---

## 2. Hook 1 — `PreToolUse` on `Write|Edit`: the phase guard

**What it sees.** Every `Write` or `Edit` call, before it happens, as JSON on stdin. It reads
`tool_input.file_path`.

**What it decides.** Is this path a test file? The regex matches the common conventions across the
four ecosystems this skill covers:

| Pattern                                   | Matches                                        |
| ----------------------------------------- | ---------------------------------------------- |
| `(^\|/)(tests?\|spec\|specs\|__tests__)/` | anything under a test directory                |
| `(_test\|_spec\|\.test\|\.spec)\.<ext>$`  | `cart_test.rb`, `cart.test.ts`, `cart.spec.js` |
| `(^\|/)test_[^/]*\.py$`                   | pytest's `test_*.py`                           |
| `Tests?\.(java\|kt\|cs)$`                 | `CartTest.java`, `CartTests.cs`                |
| `_test\.go$`                              | Go's convention                                |

**What it does.** If the file is a test file **and** the phase is not `red`, it writes an
explanation to stderr and exits non-zero. Otherwise it exits 0 and the edit proceeds.

**The phase.** Read from `$TDD_PHASE` if set, else from a `.tdd-phase` file in the working
directory. Recognised values:

| Value                 | Effect                                                                                    |
| --------------------- | ----------------------------------------------------------------------------------------- |
| `red`                 | test edits allowed — this is the only phase in which they are                             |
| `green`               | test edits flagged: fix the implementation, not the test                                  |
| `refactor`            | test edits flagged: a refactor that needs a test edit is not a refactor (**T5**)          |
| `rescue`              | test edits allowed — characterisation tests for legacy code have no red phase to speak of |
| `off`                 | guard disabled, for a deliberate session of test-suite maintenance                        |
| unset / anything else | treated as not-red, so the guard is on by default                                         |

**Warn or block.** `$TDD_GUARD_MODE` selects the severity:

| Mode               | Exit code | Behaviour in Claude Code                                                                                            |
| ------------------ | --------- | ------------------------------------------------------------------------------------------------------------------- |
| `warn` _(default)_ | 1         | The message is shown; **the edit still happens.**                                                                   |
| `block`            | 2         | The edit is **blocked** and the message is fed back to the agent, which then has to justify itself or change phase. |

Start in `warn` for a week. The warnings tell you how often the discipline actually slips, which is
usually more often than the team's self-image suggests. Move to `block` once the noise is low.

**Changing phase mid-session.** `echo green > .tdd-phase`. Make this explicit in your rules file so
the agent narrates the transition — the value of the guard is not the blocking, it is that the
phase becomes a thing that is said out loud.

---

## 3. Hook 2 — `PostToolUse` on `Write|Edit`: the truncated suite run

**What it does.** After every write or edit, runs `$TDD_TEST_CMD` (default
`pytest -x -q --tb=short`) and pipes it through `tail -20`.

**Why truncated.** An untruncated pytest run on a suite of any size is thousands of lines. Dumped
into an agent's context it does two harmful things: it evicts the code under test from the window,
and it buries the one line that matters. `-x` stops at the first failure, `--tb=short` gives one
frame, `tail -20` caps the damage. The agent sees the real result, not a summary it invented.

**Exit code discipline.** If the output contains a failure marker, the hook writes the tail to
stderr and exits **2** — in Claude Code that feeds the text back to the agent as something it must
respond to. On green it prints to stdout and exits 0. If the runner is not installed, it exits 0
silently, so the fragment is safe to install in a repo that has not chosen a runner yet.

**The obvious cost.** Running the suite after _every_ edit is only tolerable while the suite is
fast. That is not a bug in the hook, it is **T14** expressed as a constraint you can feel: if this
hook is annoying, your inner-loop budget is already blown. Either fix the budget or point
`$TDD_TEST_CMD` at the fast subset (`pytest -m "not integration"`).

---

## 4. Adapting the command per ecosystem

Set `TDD_TEST_CMD`, or replace the default inside the JSON. Each of these is chosen to fail fast
and print little.

| Ecosystem   | `TDD_TEST_CMD`                                    | Notes                                                                                                |
| ----------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| **pytest**  | `pytest -x -q --tb=short`                         | `-x` first failure, `-q` no per-test dots. Add `-p no:randomly` only if ordering is already handled. |
| **vitest**  | `vitest run --bail=1 --reporter=dot`              | `run` is essential — the default is watch mode and the hook will hang.                               |
| **jest**    | `jest --bail --silent --reporters=summary`        | `--silent` suppresses `console.log` from the code under test.                                        |
| **go test** | `go test ./... -failfast -count=1`                | `-count=1` defeats the result cache, which otherwise reports a stale green.                          |
| **gradle**  | `gradle test --quiet --fail-fast --console=plain` | `--console=plain` removes the progress redraw, which is unreadable when captured.                    |
| **maven**   | `mvn -q -Dsurefire.failFast=true test`            |                                                                                                      |
| **cargo**   | `cargo test --quiet -- --test-threads=1`          |                                                                                                      |
| **dotnet**  | `dotnet test --nologo -v q`                       |                                                                                                      |

**Adapt the failure detection too.** The default matches `failed`/`error` case-insensitively, which
is right for pytest, vitest and jest. `go test` prints `FAIL`; `gradle` prints
`BUILD FAILED`; both are caught by the `*FAILED*`/`*failed*` cases. If your runner announces failure
some other way, edit the `case` arms — a hook that never detects red is worse than no hook, because
it reads as reassurance.

**Monorepos.** Hooks run in the project root, not in the edited file's package. Either make
`TDD_TEST_CMD` a script that derives the package from the changed path, or accept a whole-repo run
and keep it fast.

---

## 5. What hooks cannot do

Be precise about this, because over-trusting the tripwire is how the discipline dies the second
time.

- **They see a path, not an intent.** The phase guard cannot tell a legitimate new red test from
  an assertion being loosened. Both are "an edit to a test file in RED".
- **They cannot see inside the edit.** Nothing in `PreToolUse` inspects the diff. Deleting an
  `assert` while the phase says `red` sails straight through.
- **A path-based rule has false negatives.** A test helper in `src/`, a snapshot file, a fixture
  JSON, a cassette — none match the regex, and all can be tampered with to force green.
- **`warn` mode does not stop anything.** It records. That is its whole job.
- **The agent can change the phase file.** `.tdd-phase` is a plain file in the working directory. If
  your rules file says "the agent sets the phase", the agent can also set it to `red` and edit
  freely. Treat the phase as narration, not as a security control.
- **They do not run in every client.** Another tool, a teammate's editor, or a direct `git` commit
  never touches them. Hooks are local guidance for one agent, not a repository policy.
- **The suite hook can be defeated by a slow suite.** A timeout means no signal, and no signal
  reads exactly like green.

The repository-level enforcement that does not depend on any of this is CI: run
`python scripts/audit_tests.py tests/ --fail-on error` on every pull request, and require the check.

---

## 6. The verification that actually catches tampering

Hooks watch edits as they happen. This watches the _result_, which is what review cares about:

```
git diff --stat -- tests/
git diff -- tests/
```

**Run it at the end of every GREEN and every REFACTOR.** The expected output is empty.

- **After GREEN:** any diff under `tests/` means the test was changed to fit the implementation.
  That is the exact failure mode T10 exists to name. Read every line of it.
- **After REFACTOR:** any diff under `tests/` means behaviour changed, and this was not a refactor
  (**T5**). Split the commit.

The specific things to look for in that diff, none of which a hook can see:

| In the diff                                             | What it means                                                             |
| ------------------------------------------------------- | ------------------------------------------------------------------------- |
| A removed `assert` / `expect` line                      | the assertion was in the way                                              |
| `==` becoming `>=`, `in`, `is not None`, `toBeTruthy`   | the assertion was weakened (`→ AS005`)                                    |
| A changed expected literal                              | either the spec changed, or the value was copied from the output (**T7**) |
| A new `skip`, `xfail`, `only`, `retry`                  | the test was disabled rather than fixed (`→ DS001`, `→ DS002`, `→ DT006`) |
| A regenerated `.snap` / `.approved` / cassette file     | the oracle was re-recorded to match the new behaviour                     |
| A widened tolerance (`places=2` → `places=0`, `delta=`) | the assertion was relaxed                                                 |
| A new `try`/`except` around an assertion                | the failure was swallowed (`→ DS005`)                                     |

Two useful CI forms of the same idea:

```
# Fail a "refactor" commit that touches tests.
git diff --name-only HEAD~1 HEAD -- tests/ | grep -q . && echo "refactor commit touched tests" && exit 1

# Show only removed assertions across a branch.
git diff origin/main... -- tests/ | grep -E '^-\s*(assert|expect|self\.assert|t\.(Error|Fatal))'
```

And the audit harness, which reads the resulting suite rather than the diff:

```
python scripts/audit_tests.py tests/ --fail-on error
python scripts/audit_tests.py tests/ --only assertions,determinism --json
```
