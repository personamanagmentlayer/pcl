# Landing

Contents: what land does · conflicts · clean but wrong merges · protected files · breaking changes · environment · PR mode · undoing

## What `land` does

1. Refuses if the worktree has uncommitted changes, or if a file is out of scope, contains conflict markers, looks
   like a secret, or is protected and not approved.
2. Takes the landing slot. It avoids wasted work; it is not what guarantees correctness.
3. Creates a disposable worktree on the current target, merges your branch into it (`--no-ff`), and runs `setup`,
   the `gates`, then the task's `checks` there.
4. Moves the target **only if it has not changed** since step 3. Otherwise it starts again. The published commit is
   therefore exactly the one that was tested.
5. If the target is checked out somewhere, it moves the files too, without ever overwriting a local change. A file
   changed on both sides is combined when there is no conflict: the local change stays uncommitted
   (`local_edits_kept`, with a copy in `backup`). Tell the human to reload the file if it is open in an editor.
   Otherwise: code 10, nothing changed.

## Resolving a conflict (code 6)

`gx sync` merges the target into your branch and leaves three-part markers: yours, the ancestor (`|||||||`),
theirs. The ancestor shows what each side meant to change.

1. Understand the other side: `git log -5 --format="%h %s%n%b" MERGE_HEAD -- FILE`. The commit body carries the
   task id.
2. Keep both intents. Picking one side wholesale (`--ours`, `--theirs`) erases someone's work: only do it for files
   that can be regenerated.
3. Generated file or lockfile: take the target's version (`git checkout --theirs -- FILE` during a `sync`), resolve
   the manifest first, then regenerate.
4. A file deleted on one side and changed on the other has no markers. Decide with `git add` or `git rm`.
5. `git add` each resolved file, rerun the tests, `gx commit -m "merge: ..."`, `gx land`.

Incompatible intents: do not pick at random. `gx block --reason "..."` with both options.
`git merge --abort` returns to the state before `sync`.

## Clean but wrong merge (code 7)

Git compares lines, not meaning. Usual causes, to look for in this order:

- a symbol renamed or a signature changed on one side, a new call to the old form on the other;
- a changed unit, default or return shape;
- two migrations with the same number, two identical routes, a duplicate in a registry;
- a test that relied on data that has since changed.

`gx sync` brings the other change into your worktree, where the failure reproduces. Fix **your** side if theirs has
already landed. The `tail` field gives the end of the log, `log` the full file.

Failure unrelated to your task? Run the same gate on the target alone. If it fails there too, the target is broken:
`block` with that evidence. If the test is flaky, say so and show two runs; do not rerun `land` until it goes green.

Does a class of error keep coming back? Add a gate that detects it. It is the most profitable investment.

## Protected file (code 8)

1. Commit, then `gx show TASK`: it gives `protected` and the `review` command to read.
2. Human present: they read and run `gx approve TASK --by NAME`, then you run `land` again.
3. Human absent: `gx block --reason "approval needed: ..."`. Later, their `approve` reopens the task; `claim TASK`,
   `sync`, `land` finish it. Changing one of these files cancels the approval.

## Working alongside a breaking change

One task changes `price()`, another calls it, and the human wants both at once. Write the **same** contract in both,
put `after: ["the-change"]` on the caller, and test the caller against the real function, without a test double. Its
tests stay red until `gx sync --wait-for the-change`: that is expected, do not adapt them.

## Shared environment

A worktree isolates files, not the machine: ports, local database, Redis, cache and browser stay shared. `claim`
gives `GIT_EXPERT_SLOT` (a small integer, unique among active agents) and `PORT`. Export them and derive the
database name from the slot (`app_test_$GIT_EXPERT_SLOT`). The `gates` receive them automatically. A `.env` copied
through `.worktreeinclude` points everyone at the same database: plan for an override. Temporary files: `mktemp -d`,
never a fixed name in `/tmp`, another agent would have picked the same one.

## PR mode

If the target is protected on the server, set `"remote": "origin", "land": "pr"`. `land` runs the same checks,
pushes the branch and moves the task to `review`; its scope stays claimed. Open the PR
(`gh pr create --base main --head BRANCH`) if you were asked to. Once merged: `gx complete TASK --merged-as SHA`,
which checks that this commit really is in the target (squash accepted).

With GitHub's merge queue, required workflows must also trigger on `merge_group`, otherwise the check is never
reported and the merge fails.

## Undoing a landed task

Each task is one merge commit: `git revert -m 1 SHA` undoes all of it. Do it in a new task with the same scope, so
that the undo also goes through the gates. To bring the work back later, revert the revert: merging the old branch
again would bring back nothing.
