# Recovering and repairing

Always start with `gx doctor` (read-only), `gx --text status`, `gx log`.

## Common situations

| Symptom                        | Likely cause                                                           | Action                                                                                                                                   |
| ------------------------------ | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Task is `expired`              | dead agent, or silent for more than an hour                            | nothing: the next `claim` takes it over                                                                                                  |
| Agent dead but not expired yet | session closed                                                         | `gx release TASK --force` if you are sure it has stopped (its work, even uncommitted, is saved), then `claim TASK`                       |
| A whole session has gone       | window closed                                                          | `gx --session ME session adopt THEM` (`--force` if the human says it is closed), then `claim --next`                                     |
| `outside_edits`                | main folder modified, or a session unaware of the tool                 | do not touch it; tell the human                                                                                                          |
| Code 9                         | another agent took over your task                                      | stop writing; your work from before the takeover was handed to it                                                                        |
| `land` keeps waiting           | a landing was cut short                                                | the slot frees itself within 150 s                                                                                                       |
| Leftover `_land-*` folder      | same                                                                   | `git worktree remove --force` on that folder, when no `land` is running                                                                  |
| `index.lock` / `File exists`   | git killed while writing, or still running                             | check that no git is running, then delete that file                                                                                      |
| Code 10                        | local changes in the main folder conflict with the task, or are staged | the human commits or puts them away, then `land`; if absent, `block`                                                                     |
| `gc` keeps a worktree          | uncommitted work, or work that has not landed                          | read it before deleting anything                                                                                                         |
| Task is `blocked`              | a question, or three failures                                          | answer, adjust the task (`plan --update`), then `gx reopen TASK` (`--fresh` to start over). Waiting for approval: `gx approve` is enough |

## How a takeover works

At takeover, the tool snapshots the old worktree (committed, modified and new files, ignored files excluded) into a
commit, without touching it. The new agent starts from that commit in **another** worktree and another branch. If the
old agent wakes up, it only writes in its own place and its commands answer 9.

If you take over work (`previous` in the reply to `claim`): `gx sync`, then read `git log` and the diff before going
on. The last `wip:` commit may hold a half-written state. Do not assume its tests passed.

In `remote` mode, an agent on another machine only gets what was committed with `gx commit`, which pushes the branch.
One more reason to commit often.

## Finding lost work

- Saves made by the tool: `git log refs/git-expert/saved/TASK`
- History of a branch or of HEAD: `git reflog BRANCH`; in a worktree, HEAD has its own log.
- Orphan commits: `git fsck --no-reflogs --lost-found`, then `git show SHA`.

Always recover onto a new branch (`git branch recovered SHA`), never with `reset --hard`. Do not run
`git gc --prune=now` or `git reflog expire` until everything has been found.

## A collision that already happened, without this skill

Several agents wrote in the same folder:

1. Stop them all. Do not run `stash`, `checkout` or `reset`.
2. Snapshot: `git switch -c rescue`, `git add -A`, `git commit -m "rescue: before sorting"`.
3. Sort with `git diff main...rescue --stat` and group the files by intent.
4. Make a plan where each task matches one intent. In each worktree: `git checkout rescue -- PATHS`, tests,
   `gx commit`, `gx land`.
5. Keep `rescue` until `git diff main rescue` shows nothing useful any more.

## Windows

- `git config core.longpaths true`: `node_modules` in a worktree quickly exceeds 260 characters.
- A folder open in an editor, a terminal or a server cannot be deleted: close it, then `gx gc`.
- Fix line endings with `.gitattributes` (`* text=auto eol=lf`): otherwise two agents with different settings produce
  conflicts on whole files.
- Do not share one repository between Git for Windows and WSL: worktrees record absolute paths that are incompatible.
