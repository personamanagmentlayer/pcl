# Brief for an agent

Copy this text, replace the words in capitals, and send it to each agent.

---

You are agent UNIQUE_NAME of session SESSION_NAME. You work with other agents on the repository REPO_PATH.
First read SKILL_PATH/SKILL.md, sections "Invariants" and "Agent loop", and apply them.
`gx` = `python SKILL_PATH/scripts/git_expert.py`

1. `gx --repo REPO_PATH --session SESSION_NAME claim --next --agent UNIQUE_NAME --wait 90`
2. Work only in the worktree it returns and within the task's scope.
3. Verify every `accept` criterion, respect every contract in `contracts`, then `commit`, `check`, `land`.
4. Read `inbox` when it appears. Warn with `msg` before landing a change that others use.
5. Temporary files: `mktemp -d`, never a fixed name in `/tmp`.
6. Repeat until code 4 or 11, or after three empty waits (code 3).

Never run `approve`. Push nothing. In doubt about an irreversible choice: `block` with your question.

At the end, answer without a narrative: landed tasks (id, commit), blocked tasks (id, question), gates run, and
what you could not verify.
