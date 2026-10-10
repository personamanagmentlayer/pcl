# CodeQL Query Cookbook

Reference material for the `codeql-expert` skill. See [SKILL.md](../SKILL.md).

Every query here uses the **module-based data-flow API** (`DataFlow::ConfigSig`,
`TaintTracking::Global`, `isBarrier`, `Flow::PathGraph`). The deprecated `Configuration`
classes and `isSanitizer` are never used. All queries compile against current standard
libraries (CodeQL ≥ 2.13).

## Contents

- [JavaScript — SQL injection (path query)](#javascript--sql-injection-path-query)
- [Python — SSRF (path query)](#python--ssrf-path-query)
- [Java — path traversal with a custom sanitizer barrier](#java--path-traversal-with-a-custom-sanitizer-barrier)
- [Hardcoded credentials with library predicates (problem query)](#hardcoded-credentials-with-library-predicates-problem-query)
- [Models-as-data: teaching the standard queries a custom sink](#models-as-data-teaching-the-standard-queries-a-custom-sink)
- [Query tests with codeql test run](#query-tests-with-codeql-test-run)

## JavaScript — SQL injection (path query)

Reuses the standard SQL-injection sink concept rather than re-listing database APIs.

```ql
/**
 * @name SQL injection from remote input
 * @description Building a SQL query from user-controlled data allows injection.
 * @kind path-problem
 * @problem.severity error
 * @security-severity 8.8
 * @precision high
 * @id js/example-sql-injection
 * @tags security external/cwe/cwe-089
 */

import javascript
import semmle.javascript.security.dataflow.SqlInjectionCustomizations
import semmle.javascript.dataflow.DataFlow

module SqlInjConfig implements DataFlow::ConfigSig {
  predicate isSource(DataFlow::Node source) {
    source instanceof SqlInjection::Source
  }

  predicate isSink(DataFlow::Node sink) {
    sink instanceof SqlInjection::Sink
  }

  predicate isBarrier(DataFlow::Node node) {
    node instanceof SqlInjection::Sanitizer
  }
}

module SqlFlow = TaintTracking::Global<SqlInjConfig>;
import SqlFlow::PathGraph

from SqlFlow::PathNode source, SqlFlow::PathNode sink
where SqlFlow::flowPath(source, sink)
select sink.getNode(), source, sink,
  "This SQL query depends on a $@.", source.getNode(), "user-provided value"
```

Using `SqlInjection::Source`/`Sink`/`Sanitizer` from the customizations module means the
query inherits every source, sink and sanitizer the library (and any models-as-data rows)
already knows, including additions you make later.

## Python — SSRF (path query)

```ql
/**
 * @name Server-side request forgery
 * @description A network request whose target is user-controlled allows SSRF.
 * @kind path-problem
 * @problem.severity error
 * @security-severity 9.1
 * @precision high
 * @id py/example-ssrf
 * @tags security external/cwe/cwe-918
 */

import python
import semmle.python.dataflow.new.DataFlow
import semmle.python.dataflow.new.RemoteFlowSources
import semmle.python.Concepts

module SsrfConfig implements DataFlow::ConfigSig {
  predicate isSource(DataFlow::Node source) { source instanceof RemoteFlowSource }

  predicate isSink(DataFlow::Node sink) {
    exists(Http::Client::Request req | sink = req.getAUrlPart())
  }

  predicate isBarrier(DataFlow::Node node) {
    // Treat an allowlist membership check as a sanitizer.
    node = DataFlow::BarrierGuard<allowlistGuard/3>::getABarrierNode()
  }
}

module SsrfFlow = TaintTracking::Global<SsrfConfig>;
import SsrfFlow::PathGraph

from SsrfFlow::PathNode source, SsrfFlow::PathNode sink
where SsrfFlow::flowPath(source, sink)
select sink.getNode(), source, sink,
  "The target of this request depends on a $@.", source.getNode(), "user-provided value"

// Barrier guard predicate: a comparison that gates flow on an allowlist.
predicate allowlistGuard(DataFlow::GuardNode g, ControlFlowNode node, boolean branch) {
  exists(CompareNode cmp | cmp = g | node = cmp.getAChild() and branch = true)
}
```

The `Http::Client::Request` concept from `semmle.python.Concepts` resolves `requests`,
`urllib`, `httpx` and others without naming each library.

## Java — path traversal with a custom sanitizer barrier

Shows a barrier that is not in the standard library: a call to an in-house
`PathValidator.normalizeWithinRoot(...)` the team uses to confine paths.

```ql
/**
 * @name Path traversal from request parameter
 * @description Constructing a file path from user input without confinement allows traversal.
 * @kind path-problem
 * @problem.severity error
 * @security-severity 7.5
 * @precision high
 * @id java/example-path-traversal
 * @tags security external/cwe/cwe-022
 */

import java
import semmle.code.java.dataflow.FlowSources
import semmle.code.java.security.PathSanitizer
import semmle.code.java.dataflow.TaintTracking

module PathConfig implements DataFlow::ConfigSig {
  predicate isSource(DataFlow::Node source) { source instanceof RemoteFlowSource }

  predicate isSink(DataFlow::Node sink) {
    exists(Call c |
      c.getCallee().hasQualifiedName("java.io", "File", "File") and
      sink.asExpr() = c.getAnArgument()
    )
  }

  predicate isBarrier(DataFlow::Node node) {
    node instanceof PathTraversalSanitizer
    or
    // Custom confinement helper recognised as a sanitizer.
    exists(MethodCall mc |
      mc.getMethod().hasName("normalizeWithinRoot") and
      node.asExpr() = mc
    )
  }
}

module PathFlow = TaintTracking::Global<PathConfig>;
import PathFlow::PathGraph

from PathFlow::PathNode source, PathFlow::PathNode sink
where PathFlow::flowPath(source, sink)
select sink.getNode(), source, sink,
  "This path depends on a $@.", source.getNode(), "user-provided value"
```

Adding the in-house helper as a barrier removes the false positives that would otherwise
appear wherever the team already confines a path correctly.

## Hardcoded credentials with library predicates (problem query)

Name heuristics (`matches("%password%")`) are noisy and miss real cases. The standard
library exposes credential _concepts_ (`HardcodedCredentials::Source`/`Sink`); wrap them in a
`ConfigSig` module so the query uses the modern API and inherits every library source/sink.

```ql
/**
 * @name Hardcoded credential passed to a sensitive sink
 * @description A string literal flows into a credential/authentication parameter.
 * @kind path-problem
 * @problem.severity error
 * @security-severity 9.8
 * @precision high
 * @id js/example-hardcoded-credentials
 * @tags security external/cwe/cwe-798
 */

import javascript
import semmle.javascript.security.dataflow.HardcodedCredentialsQuery as HC
import semmle.javascript.dataflow.DataFlow

module CredConfig implements DataFlow::ConfigSig {
  predicate isSource(DataFlow::Node source) { source instanceof HC::Source }
  predicate isSink(DataFlow::Node sink) { sink instanceof HC::Sink }
  predicate isBarrier(DataFlow::Node node) { node instanceof HC::Sanitizer }
}

module CredFlow = DataFlow::Global<CredConfig>;
import CredFlow::PathGraph

from CredFlow::PathNode source, CredFlow::PathNode sink
where CredFlow::flowPath(source, sink)
select sink.getNode(), source, sink,
  "Hardcoded $@ reaches a credential sink.", source.getNode(), "value"
```

Value flow (`DataFlow::Global`) is used rather than taint here: a credential must arrive at
the sink unmodified to be the credential. Gating on the library's `Sink` concept — not on a
variable name — is what keeps precision high. If a library you target does not yet expose
these concepts, add them with a models-as-data `sourceModel`/`sinkModel` row (below) rather
than reverting to a name heuristic.

## Models-as-data: teaching the standard queries a custom sink

A model pack carries only extension rows. One row makes _every_ injection query treat a
custom API as a sink — no `.ql` edits, applied across the whole suite.

```yaml
# models/acme-sinks.model.yml
extensions:
  - addsTo:
      pack: codeql/java-all
      extensible: sinkModel
    data:
      # package, type, subtypes, name, signature, ext, input, kind, provenance
      - [
          'com.acme.db',
          'QueryRunner',
          true,
          'rawQuery',
          '(String)',
          '',
          'Argument[0]',
          'sql-injection',
          'manual',
        ]
  - addsTo:
      pack: codeql/java-all
      extensible: sourceModel
    data:
      - [
          'com.acme.web',
          'Request',
          true,
          'rawBody',
          '()',
          '',
          'ReturnValue',
          'remote',
          'manual',
        ]
  - addsTo:
      pack: codeql/java-all
      extensible: summaryModel
    data:
      # taint passes through a wrapper: value -> return
      - [
          'com.acme.util',
          'Sanitizers',
          true,
          'unsafePassthrough',
          '(String)',
          '',
          'Argument[0]',
          'ReturnValue',
          'taint',
          'manual',
        ]
```

```yaml
# qlpack.yml for the model pack
name: acme/java-models
version: 1.0.0
library: true
extensionTargets:
  codeql/java-all: '*'
dataExtensions:
  - models/**/*.model.yml
```

Supply it to analysis with `--model-packs acme/java-models@1.0.0` or list it under `packs:`
in the Action. The `kind` column (`sql-injection`, `remote`, `path-injection`, …) ties the
row to the queries that consume that kind.

## Query tests with codeql test run

Each test is a tiny source tree, a `.qlref` pointing at the query, and a `.expected` file of
the exact results. `codeql test run` fails if output drifts — the regression guard for a
library or query change.

```
test/query-tests/CmdInjection/
├── CmdInjection.qlref          # one line: path to the .ql under test
├── test.js                     # minimal source exercising source->sink
└── CmdInjection.expected       # recorded expected results
```

```
# CmdInjection.qlref
queries/security/CmdInjection.ql
```

```bash
# Run; on first authoring, accept output to create .expected:
codeql test run test/query-tests/CmdInjection/ --learn
# Thereafter, run as a gate (non-zero exit on any diff):
codeql test run test/query-tests/ --threads=0
```

`--learn` writes/updates `.expected`; review that diff like code. In CI, run without
`--learn` so an unexpected change in results breaks the build rather than being absorbed.
