#!/usr/bin/env bash
# PreToolUse hook: refuse agent writes to the artefacts that define correctness.
# Prompt instructions are suggestions; this is deterministic.
set -euo pipefail
target="${1:-}"
for guarded in "specs/" "contracts/" ".github/workflows/" "k8s/" "migrations/" "policy/"; do
  case "$target" in "$guarded"*) echo "refused: $target is a protected path" >&2; exit 2 ;; esac
done
exit 0
