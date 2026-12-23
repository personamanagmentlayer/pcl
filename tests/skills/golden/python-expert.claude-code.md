---
name: python-expert
description: 'Python help: review, refactor and explain "idiomatic" code'
allowed-tools:
  - Read
  - Grep
  - Bash(git add:*)
model: claude-opus-5-5
context: fork
agent: reviewer
hooks:
  PreToolUse:
    - matcher: Bash
      hooks:
        - type: command
          command: ./scripts/check.sh
user-invocable: false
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

---

<!-- PCL Metadata
version: 1.2.0
category: language
complexity: advanced
compatibility: Python 3.11+
author: Jane Doe
license: MIT
dependencies: code-review, testing
conflicts: python2-expert
metadata.team: core
pcl.exact: {"instructions":{"read":"bcd463bc1089e946","keep":201,"lead":"","trail":""}}
-->