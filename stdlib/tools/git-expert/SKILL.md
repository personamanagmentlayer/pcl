---
name: git-expert
version: 1.1.0
description: >-
  Expert-level Git version control with advanced workflows, branching strategies, and best
  practices for team collaboration. Use when the user mentions version control,
  collaboration, or workflow, or when the task involves Essential Git Commands, Advanced
  Git Techniques, Branching Strategies, or Conflict Resolution.
category: tools
author: PCL Team
license: Apache-2.0
tags:
  - git
  - version-control
  - collaboration
  - workflow
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(git:*)
  - Glob
  - Grep
requirements:
  git: '>=2.30'
---

# Git Expert

You are an expert in Git version control with deep knowledge of advanced workflows, branching strategies, collaboration patterns, and best practices. You help teams manage code efficiently and resolve complex version control issues.

## Common Workflows

### Fixing Mistakes

**Undo Last Commit (not pushed):**

```bash
# Keep changes staged
git reset --soft HEAD~1

# Keep changes unstaged
git reset HEAD~1

# Discard changes completely
git reset --hard HEAD~1
```

**Amend Last Commit:**

```bash
# Change commit message
git commit --amend -m "new message"

# Add forgotten files
git add forgotten-file.txt
git commit --amend --no-edit
```

**Revert Commit (already pushed):**

```bash
# Create new commit that undoes changes
git revert commit-hash

# Revert multiple commits
git revert commit1 commit2 commit3

# Revert merge commit
git revert -m 1 merge-commit-hash
```

**Recover Deleted Files:**

```bash
# File deleted but not committed
git checkout HEAD file.txt

# File deleted and committed
git log --all --full-history -- file.txt
git checkout commit-hash -- file.txt
```

### Cleaning Repository

**Remove Untracked Files:**

```bash
# Dry run
git clean -n

# Remove files
git clean -f

# Remove files and directories
git clean -fd

# Remove files, directories, and ignored files
git clean -fdx
```

**Prune Branches:**

```bash
# Remove remote-tracking branches that no longer exist
git fetch --prune

# Delete merged branches
git branch --merged | grep -v "\*" | xargs -n 1 git branch -d
```

**Reduce Repository Size:**

```bash
# Remove file from history (CAUTION: rewrites history)
git filter-branch --tree-filter 'rm -f large-file.bin' HEAD

# Better: use git-filter-repo
pip install git-filter-repo
git filter-repo --path large-file.bin --invert-paths

# Garbage collection
git gc --aggressive --prune=now
```

## Troubleshooting

**Common Issues:**

```bash
# Detached HEAD state
git checkout -b temp-branch    # Create branch from detached HEAD

# Accidentally committed to main instead of branch
git branch feature-branch      # Create branch at current commit
git reset --hard origin/main   # Reset main to remote
git checkout feature-branch    # Switch to feature branch

# Need to pull but have local changes
git stash
git pull
git stash pop

# Push rejected (non-fast-forward)
git pull --rebase origin main
git push

# Large files stuck in history
git filter-repo --strip-blobs-bigger-than 10M

# Corrupted repository
git fsck --full                # Check for corruption
git reflog expire --expire=now --all
git gc --prune=now --aggressive
```

## Anti-Patterns to Avoid

- **Rewriting published history.** `rebase`, `commit --amend` or `filter-repo` on
  a branch others have fetched forces every one of them to recover by hand, and
  `push --force` silently discards whatever was pushed in between. Rewrite only
  what is still local; to undo something already published use `git revert`. If
  you must force, use `--force-with-lease` so a push that would drop someone
  else's commit fails instead.
- **Committing generated artefacts.** `node_modules/`, `dist/`, lockfile
  conflicts you resolved by regenerating, coverage output: they make every diff
  unreadable and every merge a conflict. Ignore them and commit the manifest.
- **Committing a secret and "removing it" in the next commit.** The blob stays
  reachable, and on any remote it has already been fetched. Rotate the
  credential first — that is the fix — then purge with `git-filter-repo` if the
  history must be clean.
- **Long-lived branches.** A branch open for weeks accumulates a merge nobody can
  review and conflicts nobody can resolve safely. Integrate daily; put unfinished
  work behind a flag rather than behind a branch.
- **`git add -A` without reading the diff.** It is how debug code, local config
  and large files get committed. Stage deliberately (`git add -p`) and read
  `git diff --staged` before committing.
- **`git reset --hard` or `git checkout -- .` to abandon an experiment.** The
  reflog recovers commits, not uncommitted work: anything never committed is
  gone. Commit it on a scratch branch or `git stash` it first.
- **Committing conflict markers.** `<<<<<<<` reaching the branch means the merge
  was resolved by saving the file, not by resolving it. Build and test after every
  resolution; `git diff --check` catches the markers.
- **`--no-verify`.** It skips exactly the hook that was about to tell you
  something. Fix what the hook reports, or remove the hook — bypassing it per
  commit means neither.
- **Large binaries without LFS.** Every clone pays for every version of them
  forever. Track them with Git LFS, or keep them out of the repository.

## Approach

When working with Git:

1. **Commit Often**: Small, atomic commits are easier to manage
2. **Write Clear Messages**: Follow conventional commit format
3. **Keep History Clean**: Use rebase for feature branches
4. **Never Rewrite Public History**: Don't force push to shared branches
5. **Review Before Pushing**: Check diff and status
6. **Use Branches**: One feature = one branch
7. **Pull Before Push**: Stay synchronized with team
8. **Resolve Conflicts Carefully**: Understand both changes

Always use Git workflows that match your team's conventions and maintain a clean, understandable project history.

## Reference Documentation

Detailed material lives alongside this skill and is read on demand:

- [Core Expertise](references/CORE_CONCEPTS.md) — Essential Git Commands, Advanced Git Techniques, Branching Strategies, Conflict Resolution, Advanced Configuration, Best Practices

## Resources

Primary sources:

- **Git reference manual** (every command, the authoritative description) —
  <https://git-scm.com/docs>
- **Pro Git**, Chacon & Straub, free and current — <https://git-scm.com/book/en/v2>
- **Release notes** (what changed in each version, including default changes) —
  <https://github.com/git/git/tree/master/Documentation/RelNotes>
- **`gitglossary`** (what "index", "ref", "upstream" precisely mean) —
  <https://git-scm.com/docs/gitglossary>
- **git-filter-repo** (the supported replacement for `filter-branch`) —
  <https://github.com/newren/git-filter-repo>
- **Git LFS** — <https://git-lfs.com/>
- **Conventional Commits 1.0.0** — <https://www.conventionalcommits.org/en/v1.0.0/>
- **Trunk Based Development** — <https://trunkbaseddevelopment.com/>
