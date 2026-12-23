## Working with several agents

This repository uses git-expert (`python SKILL_PATH/scripts/git_expert.py`, written `gx`).

- When opening a session: `gx session start NAME --goal "..."`. Other sessions may be active.
- Before writing code: `gx --session NAME claim --next --agent NAME`, then work in the worktree it returns.
- Never write in the main folder or outside your task's scope (`gx scope --add` extends it).
- To land: `gx commit -m "..."`, then `gx land`. No `git merge`, `push` or commit on the target branch.
- Forbidden: `push --force`, `reset --hard`, `clean -fdx`, `stash`, `checkout .`, `gx approve`.
- Every reply contains `next`: follow it. Blocked? `gx block --reason "precise question"`.
