# Protocol

Contents: guarantees and limits · configuration · task · states · commands · storage · host tools

## Guarantees and limits

| Guaranteed                                               | By                                                   |
| -------------------------------------------------------- | ---------------------------------------------------- |
| Two agents never get the same task, or scopes that touch | compare-and-swap on `refs/git-expert/state`          |
| The published commit is the one that was tested          | the target only moves if it is still the tested base |
| A replaced agent can no longer land                      | a token checked on every command                     |
| A killed process does not corrupt the state              | the state is a commit, published in one step         |
| An agent does not loosen its own gates                   | configuration read from the target                   |
| Two sessions do not change each other's tasks            | recorded owner, explicit `adopt`                     |

| Not guaranteed                                  | Why                                                                                                                                                  |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| That an agent never writes out of scope on disk | detected at `commit` and `land`, not prevented                                                                                                       |
| That a hostile agent follows the rules          | it has access to the repository and can call `git` or `approve`. These are guardrails, not a security boundary: use a sandbox and a protected branch |
| That a session without the tool is stopped      | it is reported (`outside_edits`), not prevented                                                                                                      |
| That the code is right                          | only what your gates verify                                                                                                                          |
| Isolation of ports, databases and caches        | only a slot number is provided                                                                                                                       |
| Exact timing between machines                   | expiry follows the local clock: keep the machines on time                                                                                            |

## `.git-expert.json`

| Key                 | Default                                       | Role                                                                                               |
| ------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `target`            | current branch at init                        | integration branch                                                                                 |
| `remote`            | `null`                                        | name of the remote: the state and the target are shared there between machines                     |
| `land`              | `direct`                                      | `direct`, or `pr` (requires `remote`)                                                              |
| `gates`             | detected                                      | checks: a string, or `{"name", "run", "timeout"}`                                                  |
| `setup`             | `[]`                                          | preparation, run at every `claim` and every `land`                                                 |
| `gate_timeout`      | 1800                                          | seconds per command                                                                                |
| `allow_no_gates`    | `false`                                       | allows `land` without any gate (avoid)                                                             |
| `worktrees`         | `.worktrees`                                  | worktree folder, relative to the repository or absolute                                            |
| `branch_prefix`     | `agent/`                                      | branch prefix                                                                                      |
| `lease_minutes`     | 60                                            | length of a claim, extended by any command from the agent                                          |
| `max_failures`      | 3                                             | failed landings before the task blocks                                                             |
| `protected`         | its own configuration, `.github/workflows/**` | requires `approve`; add migrations, permissions, billing                                           |
| `deny`              | `.env*`, private keys                         | never committed (`*.example`, `*.sample`, `*.template` accepted)                                   |
| `max_file_mb`       | 10                                            | maximum size of a file                                                                             |
| `carry_local_edits` | `true`                                        | `land` combines uncommitted changes in the main folder when there is no conflict; `false`: code 10 |
| `port_base`         | 4100                                          | `PORT` = base + 10 × slot                                                                          |

Worktrees sit inside the repository by default because many tools forbid writing elsewhere. If your linter or tests
walk through `.worktrees`, exclude it, or choose `"../project.worktrees"`.

In `remote` mode, `land` pushes to the target. Only enable it if the human accepts that agents push. Every other
machine runs `gx init --remote origin` to join.

## Task

`id` (lowercase, digits, hyphens), `title` and `scope` are required. `deps`, `contracts`, `accept`, `checks`,
`priority` and `after` are optional. Reapplying a plan adds the new tasks. Changing an existing task requires
`plan --update`, and only works if it is `todo` or `blocked` and belongs to your session.

## States

```
todo ──claim──> active ──land──> landed
  ^               │ │ └─land (pr)─> review ──complete──> landed
  │  release, or  │ └─block, or max_failures──> blocked ──reopen──> todo
  └── expiry ─────┘
```

`status` also shows computed views: `ready`, `waiting` (dependency, or scope held), `expired`.

## Commands

`init` `session` `plan` `claim` `scope` `check` `commit` `sync` `land` `show` `msg` `inbox` `approve` `complete`
`release` `block` `reopen` `heartbeat` `status` `log` `gc` `doctor`. Help: `gx COMMAND --help`. Global options, before
the command: `--repo FOLDER`, `--session NAME` (or the `GIT_EXPERT_SESSION` variable), `--text`.

Plain `git commit` is allowed in your worktree: `land` checks everything again. `gx commit` adds the `Agent` and
`Agent-Task` trailers, checks the scope and, in remote mode, pushes the branch.

During long work without a commit, `gx heartbeat` every 30 minutes prevents expiry.

## Storage

- `refs/git-expert/state`: one commit per event. `gx log` reads it. Never pushed in local mode.
- `refs/git-expert/saved/TASK`: last save.
- `.git/git-expert/logs/`: logs of failed commands, kept for 14 days.
- To remove everything: `gx gc`, then delete these refs, `.git-expert.json` and the `git-expert` section of
  `.git/config`.

## Host tools

- **The tool creates the worktree itself** (for example a Claude Code subagent with `isolation: worktree`): in that
  worktree, `gx claim --next --here`. The host tool stays responsible for removing it.
- **Claude Code** puts its worktrees in `.claude/worktrees/` and isolates its subagents there. Without host isolation,
  set `"worktrees": ".claude/worktrees"` to reduce permission prompts.
- **Agent without skill support**: paste [../assets/AGENTS.snippet.md](../assets/AGENTS.snippet.md) into `AGENTS.md` or
  its equivalent.
- **Sandbox**: git commands in a worktree write to the main repository's `.git`. It must be writable.
