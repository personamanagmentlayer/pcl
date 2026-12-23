# Migration Guide: Bounded Feedback Loops and Verified Constraints

**Applies to:** PCL SDK releases after 26.2.2

This release makes two guarantees explicit that PCL previously implied without
enforcing them:

1. **Every iterative workflow construct is bounded.** A workflow's worst-case
   number of persona invocations is known before it runs.
2. **Expression constraints are either verified or reported as unverified.**
   The compiler no longer accepts a persona that contradicts its own
   constraints without saying so.

Most projects migrate mechanically. This guide lists every change that can
affect existing sources, runtime integrations and CI pipelines.

## Summary

| Change                                           | Before                                         | After                                                         | Action                           |
| ------------------------------------------------ | ---------------------------------------------- | ------------------------------------------------------------- | -------------------------------- |
| `A <-> B` without a bound                        | Ran 3 rounds silently                          | Compile error `E_SEMANTIC_011`; the runtime refuses to run it | Add a bound                      |
| `A <-> B (N)`                                    | Worked only for all-caps names                 | Accepted with warning `E_PARSE_006`                           | Move the bound onto the operator |
| `A <->(N) B`, `(A ~> B) <->(3) (C -> D)`         | Parse error: the workflow was silently dropped | Supported, canonical form                                     | None                             |
| `A <-> B <-> C`, `A <->(until: x) B`             | Parse error: the workflow was silently dropped | Explicit parse error with a fix                               | Parenthesize or bound            |
| `loop X times N` with N > 100                    | Truncated to 100 silently                      | Compile error `E_SEMANTIC_012`                                | Use 1–100                        |
| Constraint contradicted by a declared literal    | Accepted                                       | Compile error `E_SEMANTIC_013`                                | Fix the value or the constraint  |
| Constraint that cannot be verified               | Accepted silently                              | Warning `E_SEMANTIC_014`                                      | Decide how it is enforced        |
| `name matches "…"` constraint                    | Parse error: the persona was dropped           | Parsed, reported as not enforced                              | None                             |
| `pcl check`                                      | Ignored parse errors, no semantic analysis     | Full analysis, non-zero exit on errors                        | Fix reported errors              |
| `pcl gen`, `pcl run` on a file with parse errors | Proceeded with the partial program             | Exit with status 1                                            | Fix parse errors                 |

## 1. Add a bound to every feedback loop

A feedback loop now declares the maximum number of rounds on the operator. The
bound is an integer between 1 and 100.

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
// Before: ran exactly as if the bound were 3
workflow Review {
  steps: Developer <-> Reviewer
}

// After
workflow Review {
  steps: Developer <->(3) Reviewer
}
```

A bound of **3 reproduces the previous behavior exactly**, because earlier
runtime versions applied that default. Choose a different bound when the loop
needs more or fewer rounds; the loop still stops early when both sides return
the same output.

To find every feedback loop in a project:

```bash
grep -rn --include=*.pcl -- "<->" .
```

## 2. Move postfix bounds onto the operator

```pcl
// Deprecated (warning E_PARSE_006)
steps: Buyer <-> Seller (20)

// Canonical
steps: Buyer <->(20) Seller
```

The postfix form is ambiguous with call syntax. In previous versions, a bound
written after a name such as `Seller` was parsed as the call `Seller(20)`: the
bound was lost and the workflow failed at runtime with
`Unknown workflow expression: WorkflowCallExpr`. Both spellings now produce the
same bounded loop, but the postfix form will be removed in the next major
version.

## 3. Parenthesize chained loops and remove convergence conditions

These forms were always parse errors, but the error removed the whole
workflow declaration and most tools did not report it. They now fail with an
explicit message:

```pcl
// Rejected: which loop runs inside which?
steps: A <-> B <-> C

// Accepted
steps: (A <->(3) B) <->(2) C
```

```pcl
// Rejected: convergence conditions are not supported
steps: Writer <->(until: approved) Editor

// Accepted: bound the loop; it stops early when outputs converge
steps: Writer <->(5) Editor
```

## 4. Keep loop counts within 1–100

The runtime has always capped loops at 100 iterations. A larger count is now a
compile error instead of a silent truncation:

```pcl
// Before: ran 100 times, not 1000
steps: loop ProcessItem times 1000

// After: batch larger inputs upstream
steps: loop ProcessItem times 100
```

## 5. Resolve constraint diagnostics

The runtime does not evaluate expression constraints, so the compiler is the
only place where they are checked.

**`E_SEMANTIC_013` — constraint violated (error).** The declared literal value
contradicts the constraint:

```pcl
// ⛔ this block demonstrates the problem; it is not meant to compile
persona Assistant {
  temperature: 1.5
  constraints {
    temperature <= 1.0   // error: declared as 1.5
  }
}
```

Fix the value, or relax the constraint if the value is intended.

**`E_SEMANTIC_014` — constraint not enforced (warning).** The compiler cannot
verify the constraint: the field has no literal value, the bound is not a
literal, or the operator is `matches` or `in`. Nothing else enforces it. Choose
one of:

- declare a literal value so the compiler verifies it:
  `maxTokens: Int = 4096`;
- enforce the rule where the value is supplied (configuration validation,
  provider settings), and keep the constraint as documentation;
- if the rule is guidance for the model rather than a hard limit, write it as
  a string constraint: `"Keep answers under 8000 tokens"`.

**`E_SEMANTIC_015` — contradictory constraints (warning).** No value can
satisfy all numeric constraints on a field. Remove or relax one of them.

String constraints are unchanged: they are injected into the system prompt as
guidance for the model and are not verified.

## 6. Runtime API integrations

These changes only affect code that uses the TypeScript runtime directly.

- `WorkflowExecutor.execute()` returns an `Err` result, and emits
  `workflow:failed`, when a feedback loop has no bound or a bound outside
  1–100. This covers ASTs built programmatically or loaded without semantic
  analysis.
- `RuntimeEvent` has a new member:

  ```typescript
  {
    type: 'workflow:iteration-limit';
    workflow: WorkflowState;
    operator: '<->' | 'loop';
    limit: number;
  }
  ```

  It is emitted when a feedback loop or a loop stops because it reached its
  bound. An exhaustive `switch` over `RuntimeEvent['type']` needs a new case.

- `WORKFLOW_ITERATION_LIMITS` (`{ min: 1, max: 100 }`) is exported from the
  types module for integrations that validate workflows themselves.

## 7. CLI and CI pipelines

- `pcl check` now reports parse errors and runs semantic analysis. It exits
  with status 1 when errors are present. With `--strict`, warnings also make it
  fail.
- `pcl gen` and `pcl run` exit with status 1 when the file contains parse
  errors, instead of generating from or loading a partial program.

Pipelines that relied on `pcl check` always succeeding will start reporting
problems that were previously hidden. Run it locally first:

```bash
pcl check path/to/file.pcl
```

## Checklist

- [ ] Every `<->` declares a bound: `A <->(N) B`
- [ ] No postfix bounds remain (`E_PARSE_006`)
- [ ] Chained feedback loops are parenthesized
- [ ] `loop … times N` counts are between 1 and 100
- [ ] `E_SEMANTIC_013` errors are fixed
- [ ] Every `E_SEMANTIC_014` warning has an explicit enforcement decision
- [ ] Exhaustive handlers of `RuntimeEvent` handle `workflow:iteration-limit`
- [ ] `pcl check` passes in CI
