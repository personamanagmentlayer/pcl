---
name: python-expert
description: 'Python help: review, refactor and explain "idiomatic" code'
license: MIT
compatibility: Python 3.11+
metadata:
  version: 1.2.0
  category: language
  complexity: advanced
  author: Jane Doe
  dependencies: code-review, testing
  conflicts: python2-expert
  claude-code.model: claude-opus-5-5
  claude-code.context: fork
  claude-code.agent: reviewer
  claude-code.hooks: '{"PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"./scripts/check.sh"}]}]}'
  claude-code.user-invocable: "false"
  team: core
  pcl.exact: '{"instructions":{"read":"bcd463bc1089e946","keep":201,"lead":"","trail":""}}'
allowed-tools: Read Grep Bash(git add:*)
---

# Python expert

Review code for `correctness`, then style. Quote "names" as written;
a template such as ${name} is text, and so is C:\path — façade, ✓.

### Format a list

```
print(sorted(items))
```

## Examples

### Read a file

```
with open(path) as f:
    data = f.read()
```
