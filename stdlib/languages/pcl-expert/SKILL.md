---
name: pcl-expert
version: 1.2.1
description: >-
  Expert in Persona Control Language (PCL) - language design, compiler architecture,
  runtime systems, and ecosystem development. Use when the user mentions persona control
  language, compiler design, language design, DSL, runtime systems, or lexer, or when the
  task involves Language Design & Specification, Compiler Architecture, Language Server
  Protocol, or Model Context Protocol.
category: languages
license: Apache-2.0
tags:
  [
    pcl,
    persona-control-language,
    compiler-design,
    language-design,
    dsl,
    runtime-systems,
    lexer,
    parser,
    semantic-analysis,
    codegen,
    type-systems,
    ast,
    lsp,
    mcp,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Execute
  - Debug
  - Test
---

# PCL Expert

Master expert in **Persona Control Language (PCL)** - a domain-specific programming language and compiler for AI persona management. Comprehensive expertise in language design, compiler architecture, runtime execution, tooling ecosystem, and standards compliance.

## Core Concepts

PCL is a declarative configuration language for AI personas, compiled in strict
phases — lexer → parser → semantic analyzer → codegen — to five targets: system
prompt, TypeScript, JSON, YAML, Markdown. It **mediates** a model invocation it
never performs, and names nothing to execute: there is no syntax for it (ADR-013).
The host registers the verifiers, providers, skill fragments and capabilities.

- **A persona is eleven properties and three blocks**: `intent`, `tone`,
  `depth`, `verbosity`, `output_format`, `tier`, `temperature`, `max_tokens`,
  `prompt_cache`, `max_capability_rounds` and `provider`, plus `skills`,
  `constraints` and `tags`. That is everything the runtime applies.
  `provider:` names the **single** source the persona runs on; `providers { }`
  declares several — a chain, a route or an ensemble. Declaring both is
  refused (ADR-023).
  `model:` is **not** applied: a model id in a file pins the persona to one
  vendor's catalogue, so the host maps a `tier` instead. A persona may also be written as an ARAL `aral.persona.v1`
  manifest: PCL validates every section and acts on few, and
  `/persona explain <Name>` prints per key whether PCL **applies** a key or
  merely **carries** it. (It is a session command — `pcl cmd "/persona
explain P"` or the REPL — not a `pcl explain` sub-command, which does not
  exist.) PCL claims **no
  ARAL conformance profile** (ADR-004 + Amendment A1).
- **A constraint is guidance until an author writes the arrow.** `"never leak a
credential" -> secrets` binds the sentence to a contract — a name in `verify { }`
  bound to a host verifier (E_SEMANTIC_025 if unbound) — which refuses the output.
  PCL never infers a verifier from prose. Expression constraints are checked by the
  compiler against literals; what it cannot check is reported as not enforced
  (E_SEMANTIC_014) instead of presented as a rule.
- **Iteration is bounded at compile time.** `A <->(N) B` and `loop Step times N`
  take N in 1..100 — missing is E_SEMANTIC_011, out of range E_SEMANTIC_012 — so
  the worst-case number of model calls is readable before the run.
- **Composition and inheritance are separate.** `requires(...)` unions skill
  fragments with attribution, monotonically on checks: a fragment adds a contract
  binding, never replaces one (E_SEMANTIC_028), and never widens a tool policy.
  `extends` takes a single parent and inherits values but **never the contract**:
  every contract name the parent binds, the child must bind itself
  (E_SEMANTIC_033) — a child of a governed persona cannot be ungoverned.
  `implements` requires a shape and provides nothing (E_SEMANTIC_035).
- **A capability carries a shape, never an implementation.** Arguments and results
  are validated against `input`/`output` in both directions with no coercion, an
  unknown field refuses, a result re-enters the prompt sanitized as data, the audit
  records digests only, and `max_capability_rounds` (1-10, default 1) bounds the
  loop; reaching it while the model is still asking **fails closed**.
- **Failure is declarative and fail-closed**: retry with backoff, `on_failure:
escalate`, `fallback`, `timeout`, `when`, over a seven-class error taxonomy; a
  gate failure is never retried nor fallen back.
- **Execution is reproducible**: the cast is fixed at start, provider routing
  breaks ties by declaration order, and `pcl eval` replays offline with no key.

## Advanced Features

### What the runtime does for cost, quality and resilience

PCL has no adaptive-intelligence layer, and the choice is deliberate rather than
pending. An earlier design described one — learned routing, dynamic weight
adjustment, confidence-driven decisions — and it was **removed on 2026-10-07**:
behaviour that changes with accumulated history is non-reproducible by
construction, and reproducibility is the property the whole governed-execution
design rests on. A run's cast is fixed at start, `pcl eval` replays offline with
no key, gates produce SHA-256 evidence, and ADR-011 refused weighted traffic
splitting for exactly this reason. ADR-012 then made a persona's identity
signable — a signature over an artefact whose effective behaviour drifts would
attest to nothing.

What exists instead, declared in the file and enforced:

```pcl
persona Auditor {
  intent: "review a diff"
  prompt_cache: true        // cache the system prompt; priced read vs write

  providers {               // ADR-011: one of three mechanisms
    anthropic, openai       // a fallback chain — resilience, x1
    order: fastest          // or route: cost | quality | latency
    retries: 2              // or fuse: judge(P) / weighted_vote(...)
  }

  verify { secrets: "output.no-secrets" }   // a contract, fail-closed
}
```

`tier` (the host's model-and-provider pairing) and `providers { }` (a
declared provider choice) are mutually exclusive on the same persona —
`E_SEMANTIC_046` refuses the combination, because it is a decidable conflict
about who picks the provider, not a precedence to resolve silently at load.

- **Cost**: `tier`, `prompt_cache` with read/write pricing, per-persona cost and
  token analytics on the event stream, and `tokenBudget` on the runtime —
  cumulative, fail-closed, refusing a call on its worst case **before** the
  provider is reached.
- **Quality**: a `verify { }` contract decided by a verifier, not by a score;
  `weighted_vote` for a multi-model decision whose tally is recorded and
  checkable; a judge persona under its own contract.
- **Resilience**: a declared fallback chain, `retry` with backoff and jitter,
  `on_failure: escalate(P, N)`, `timeout`, and a 7-class failure taxonomy whose
  matrix decides retry / escalate / fallback.
- **Measurement** rather than adaptation: `pcl eval` is the offline harness, and
  comparing two strategies belongs there — between runs, not per request.

### HTTP Registry Server

```typescript
// REST API for remote artifact management
class HTTPRegistryServer {
  // Express-based HTTP server
  // OpenAPI/Swagger documentation
  // JWT authentication
  // Rate limiting
  // CORS support
  // Compression (gzip, brotli)
  // Security headers (Helmet)

  routes: {
    // Authentication
    'POST /auth/register': RegisterHandler;
    'POST /auth/login': LoginHandler;
    'POST /auth/refresh': RefreshTokenHandler;
    'POST /auth/logout': LogoutHandler;

    // Artifacts
    'GET /artifacts': ListArtifactsHandler;
    'GET /artifacts/:name': GetArtifactHandler;
    'POST /artifacts': PublishArtifactHandler;
    'PUT /artifacts/:name': UpdateArtifactHandler;
    'DELETE /artifacts/:name': DeleteArtifactHandler;

    // Versions
    'GET /artifacts/:name/versions': ListVersionsHandler;
    'GET /artifacts/:name/versions/:version': GetVersionHandler;

    // Search
    'GET /search': SearchHandler;
    'GET /search/suggestions': SuggestionsHandler;

    // Metrics & Health
    'GET /metrics': MetricsHandler;
    'GET /health': HealthCheckHandler;
    'GET /profiler': ProfilerHandler;
  };
}
```

### CLI Tools

```typescript
// Command-line interface for PCL development
const cli = {
  // Compilation
  'pcl build': 'Compile PCL to JavaScript/TypeScript',
  'pcl watch': 'Watch mode for development',

  // Execution
  'pcl run': 'Execute a PCL program',
  'pcl repl': 'Interactive REPL',

  // Skills management
  'pcl skills list': 'List installed skills',
  'pcl skills search': 'Search skill registry',
  'pcl skills install': 'Install a skill',
  'pcl skills create': 'Create a new skill',
  'pcl skills publish': 'Publish to registry',
  'pcl skills validate': 'Validate skill format',

  // Registry
  'pcl registry export': 'Export registry',
  'pcl registry import': 'Import registry',
  'pcl registry search': 'Search remote registry',

  // Initialization
  'pcl init': 'Initialize PCL project',
  'pcl completion': 'Shell completion scripts',

  // Language server
  'pcl lsp': 'Start language server',

  // MCP server
  'pcl mcp': 'Start MCP server',

  // HTTP server
  'pcl serve': 'Start HTTP registry server',
};
```

## PCL Language Examples

### Basic Persona Declaration

```pcl
persona TYPESCRIPT_EXPERT {
  intent: "Review TypeScript changes"
  description: "Expert in TypeScript development"
  skills {
    "typescript-advanced"
    "type-system-design"
    "compiler-api"
    "testing-frameworks"
  }
  tier: deep              // a model class the host maps: createRuntime({ tierModels })
  temperature: 0.7
  max_tokens: 4096
}

persona SECURITY_EXPERT { intent: "Find security defects" }
persona PERFORMANCE_EXPERT { intent: "Find performance defects" }
```

A persona property is one something reads (`E_SEMANTIC_138`): `model:` is
refused — declare `tier` and let the host map it.

### Team Composition

```pcl
team CODE_REVIEW_TEAM {
  members: [TYPESCRIPT_EXPERT, SECURITY_EXPERT, PERFORMANCE_EXPERT]
  merge: weighted
  weights {
    TYPESCRIPT_EXPERT: 0.5
    SECURITY_EXPERT: 0.3
    PERFORMANCE_EXPERT: 0.2
  }
}
```

A team has no properties (`E_SEMANTIC_139`): it is `members`, `primary`,
`merge`, `quorum`, `conflict`, `delegate { }`, `weights { }`, `topic` and
`timeout`, each written once. `personas:`, `mergeMode:`, `description:` and a
`weights: { … }` property are refused, naming the clause that works.

### Workflow Orchestration

```pcl
workflow CODE_REVIEW_WORKFLOW {
  description: "Automated code review process"
  steps: TYPESCRIPT_EXPERT -> SECURITY_EXPERT -> CODE_REVIEW_TEAM
  timeout: 5m
}
```

### Skill Declaration

```pcl
skill RUST_EXPERT {
  description: "Expert in Rust programming"
  category: "languages"
  items: [
    "memory-safety",
    "concurrency",
    "zero-cost-abstractions",
    "trait-system"
  ]
  instructions: "Prefer ownership over shared state; justify every unsafe block."
  tools: ["Read", "Write", "Execute", "Debug"]
}

persona RUST_REVIEWER requires(RUST_EXPERT) { intent: "Review Rust changes" }
```

A skill is its members and one property, `description` (`E_SEMANTIC_140`).
`name` is the identifier; `version`, `author` and `license` are SKILL.md
frontmatter, with no `.pcl` spelling.

## Anti-Patterns

### ❌ Global State

```typescript
// BAD
let currentPersona: Persona | null = null;

// GOOD
class Parser {
  private currentPersona: Persona | null = null;
}
```

### ❌ Throwing Exceptions

```typescript
// BAD
function parse(source: string): AST {
  throw new Error('Parse failed');
}

// GOOD
function parse(source: string): Result<AST, Error[]> {
  const errors: Error[] = [];
  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, value: ast };
}
```

### ❌ Mutable AST

```typescript
// BAD
function transform(node: PersonaDeclaration) {
  node.skills.push(newSkill);
}

// GOOD
function transform(node: PersonaDeclaration): PersonaDeclaration {
  return {
    ...node,
    skills: [...node.skills, newSkill],
  };
}
```

### ❌ Missing Type Safety

```typescript
// BAD
function processNode(node: any) {
  if (node.type === 'PersonaDecl') {
    // Typo - should be PersonaDeclaration
  }
}

// GOOD
type ASTNode =
  | { type: 'PersonaDeclaration' /* ... */ }
  | { type: 'SkillDeclaration' /* ... */ };

function processNode(node: ASTNode) {
  switch (
    node.type
    // TypeScript enforces correct types
  ) {
  }
}
```

## Performance Optimization

### Caching Strategies

```typescript
// Memoize expensive computations
const typeCache = new Map<ASTNode, Type>();

function inferType(node: ASTNode): Type {
  if (typeCache.has(node)) {
    return typeCache.get(node)!;
  }
  const type = computeType(node);
  typeCache.set(node, type);
  return type;
}
```

### String Interning

```typescript
// Deduplicate identical strings
class StringPool {
  private pool = new Map<string, string>();

  intern(str: string): string {
    if (this.pool.has(str)) {
      return this.pool.get(str)!;
    }
    this.pool.set(str, str);
    return str;
  }
}
```

### Stream Processing

```typescript
// Process large files in chunks
async function* parseStream(stream: ReadableStream): AsyncGenerator<ASTNode> {
  const lexer = new StreamingLexer(stream);
  const parser = new IncrementalParser(lexer);

  for await (const node of parser.parseNodes()) {
    yield node;
  }
}
```

## Reference Documentation

Detailed material lives alongside this skill and is read on demand:

- [Core Competencies](references/CORE_CONCEPTS.md) — Language Design & Specification, Compiler Architecture, Runtime Systems, Language Server Protocol (LSP), Model Context Protocol (MCP), Standard Library (stdlib), Registry & Package Management, Observability & Telemetry
- [Best Practices](references/BEST_PRACTICES.md) — Compiler Development, Runtime Design, Language Design, Testing Strategy

## Resources

### Official Documentation

- **GitHub Repository**: <https://github.com/personamanagmentlayer/pcl>
- **Language Specification**: [docs/reference/LANGUAGE.md](../../../docs/reference/LANGUAGE.md)
- **Compiler Design**: [docs/HOW_PCL_WORKS.md](../../../docs/HOW_PCL_WORKS.md)
- **Runtime Systems**: [docs/SKILL_RUNTIME.md](../../../docs/SKILL_RUNTIME.md)
- **LSP Implementation**: [docs/guides/VSCODE-SETUP.md](../../../docs/guides/VSCODE-SETUP.md)

### Learning Resources

- **Crafting Interpreters**: <https://craftinginterpreters.com/>
- **Modern Compiler Implementation**: <https://www.cs.princeton.edu/~appel/modern/>
- **TypeScript Deep Dive**: <https://basarat.gitbook.io/typescript/>
- **Language Server Protocol**: <https://microsoft.github.io/language-server-protocol/>
- **Model Context Protocol**: <https://modelcontextprotocol.io/>

### Standards & Specifications

- **ISO 5218**: Gender Representation
- **ISO 639-1**: Language Codes
- **IEEE 2410**: Biometric Open Protocol
- **W3C**: Web Standards
- **OpenTelemetry**: Observability Standards
- **OpenAPI**: API Specification

### Community

- **Discord**: PCL Developer Community
- **Stack Overflow**: Tag `persona-control-language`
- **GitHub Discussions**: Q&A and feature requests
- **Newsletter**: Monthly PCL updates

---

## Version History

- **v1.2.1** (2026-10-08): corrects the count in the v1.2.0 note below.
  **Five** named types never existed — `IntelligentRouter`, `SignalCollector`,
  `CalibrationEngine`, `ContextWindowManager`, `EscalationTriggers` — and
  `TrendAnalyzer` **did** exist (`src/runtime/analytics/trend-analyzer.ts`, a
  class with 26 tests); it went with the analytics module. The earlier note
  listed six names under the word "five" and put `TrendAnalyzer` among them: the
  existence check had been run against the tree _after_ the module was already
  deleted, so it reported absent what was merely gone.
- **v1.2.0** (2026-10-07): corrected the adaptive-intelligence section. It
  described an `AdaptiveIntelligence` interface of nine sub-systems in which
  several named types never existed (see v1.2.1 for the exact list), and four of
  the modules behind it were removed the same day because adaptive behaviour is
  non-reproducible by construction. Replaced by what the runtime actually does
  for cost, quality and resilience — `tier`, `prompt_cache`, `tokenBudget`, the
  `providers { }` mechanisms of ADR-011, the `verify { }` contract, and
  `pcl eval` as the place where strategies are compared.
- **v1.0.0** (2026-01-31): Initial PCL Expert skill
  - Comprehensive compiler architecture coverage
  - Runtime systems and execution engine
  - LSP and MCP integration
  - Adaptive intelligence features
  - HTTP registry server
  - CLI tooling
  - Standard library overview
  - Best practices and anti-patterns
  - Performance optimization techniques

## Maintenance

**Last Updated**: 2026-10-10
**Maintainer**: PCL Core Team
**License**: Apache-2.0
