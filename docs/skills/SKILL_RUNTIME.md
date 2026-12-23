# The skills library API (`@pcl/sdk/skills`)

Guide to the modules of `src/skills` — loading, compiling and resolving skill
documents from a host's own code. A persona does not need any of it: to
compose a skill into a persona, see the
[Skills Integration Guide](SKILLS_INTEGRATION_GUIDE.md).

## Table of Contents

1. [Overview](#overview)
2. [Architecture](#architecture)
3. [Skill Lifecycle](#skill-lifecycle)
4. [Core Components](#core-components)
5. [Usage Examples](#usage-examples)
6. [Best Practices](#best-practices)
7. [API Reference](#api-reference)

---

## Overview

The modules in `src/skills` load, compile and resolve skills (`SKILL.md` documents). A skill's prose reaches a persona's system prompt in exactly one way: the program composes the skill as a fragment — `requires(...)`, or a `skills: [ … ]` reference, which the loader desugars into `skill … from` plus `requires(...)` (ADR-081) — and the fragment's instructions are composed into the prompt that the one prompt builder writes (`src/runtime/system-prompt.ts`, ADR-045). That path is the loader's (`src/loader/skill-source.ts`), not this directory's. Nothing in `src/skills` writes, rewrites or formats a system prompt.

> **Import path.** These modules are the package subpath `@pcl/sdk/skills` (`package.json` `"exports"` → `./skills`, built from `src/skills/index.ts`). Every name the examples below import is exported there; `tests/skills/skills-subpath.test.ts` checks this page's imports against the subpath.

> **Removed by ADR-045.** `SkillMerger` (`ConflictStrategy`, `ProviderFormat`), `PromptIntegration` (`PromptProvider`, `PromptSection`) and `SkillRuntimeIntegration` (`createSkillRuntime`, `extractSkillRefs`, `enhancePersonaConfig`) are deleted. They formed a third prompt builder that no runtime or CLI path called; a compiled prompt is now the prompt the runtime sends. `SkillContext` (`createSkillContext`, `LoadingStrategy`, `SkillEvent`) went in the same pass: its only consumer was the deleted runtime integration.

### Key Features

- **Skill Compilation**: Validates, hashes, and generates metadata
- **Skill Resolution**: Resolves @org/package/skill references

---

## Architecture

```
┌─────────────────────────────────────────┐
│               src/skills                │
├─────────────────────────────────────────┤
│  ┌──────────────┐   ┌───────────────┐   │
│  │   Loader     │──▶│   Compiler    │   │
│  │ (SKILL.md)   │   │ (Validate)    │   │
│  └──────────────┘   └───────────────┘   │
│         ▲                               │
│  ┌──────────────┐                       │
│  │   Resolver   │                       │
│  │ (@org/skill) │                       │
│  └──────────────┘                       │
└─────────────────────────────────────────┘
```

A skill reaches a persona's prompt through `requires(...)`, not through this directory.

---

## Skill Lifecycle

### 1. Loading

Skills are loaded from various sources:

- **Local files**: `.claude/skills/skill-name.md`
- **Registry**: `@org/package/skill@version`
- **Standard library**: `stdlib/skills/skill-name.md`
- **Remote URLs**: `https://example.com/skill.md` — only with `new SkillResolver({ allowRemote: true })`; https only, no redirect followed, 10 s and 1 MiB at most

```typescript
import { SkillResolver } from '@pcl/sdk/skills';

const resolver = new SkillResolver({
  baseDir: process.cwd(),
  claudeSkillsDir: '.claude/skills',
  allowRemote: false,
});

const result = await resolver.resolve('code-review');
```

### 2. Compilation

Skills are validated and compiled with metadata:

```typescript
import { SkillCompiler } from '@pcl/sdk/skills';

const compiler = new SkillCompiler();
const result = compiler.compile(skill);

if (result.success) {
  console.log('Hash:', result.skill.hash);
  console.log('Tokens:', result.skill.metadata.tokenCount);
}
```

### 3. Reaching a persona's prompt

A persona names a skill with `requires(...)`; the compiler composes the skill's instructions (and its verified constraints) into the persona's configuration, and the one prompt builder writes them into the system prompt. `pcl gen -t prompt` prints that same text, byte for byte. There is no merge step, no provider format and no token-budgeted splice: the runtime does not truncate a system prompt (it counts it as fixed and refuses a request that cannot fit the window).

---

## Core Components

### SkillLoader

Parses Claude Code SKILL.md format:

```typescript
import { parseSkillMd, toSkillMd } from '@pcl/sdk/skills';

// Parse SKILL.md
const skill = parseSkillMd(mdContent);

// Convert back to SKILL.md
const mdOutput = toSkillMd(skill);
```

**SKILL.md Format:**

```markdown
---
name: skill-name
description: Skill description
allowed-tools:
  - Read
  - Write
user-invocable: true
---

# Skill Instructions

Your detailed instructions here.

## Examples

### Example 1

\`\`\`typescript
// Example code
\`\`\`
```

### SkillCompiler

Validates and compiles skills:

```typescript
import { SkillCompiler } from '@pcl/sdk/skills';

const compiler = new SkillCompiler();

// Compile single skill
const result = compiler.compile(skill);

// Compile multiple skills
const results = compiler.compileMany(skills);
```

**Validation Rules:**

- Name: required, must match `^[a-zA-Z][a-zA-Z0-9-_]*$`
- Description: required
- Instructions: required, minimum 50 characters (warning)

**Compilation Output:**

```typescript
interface CompiledSkill {
  skill: PCLSkill;
  hash: string; // SHA-256 hash (16 chars)
  metadata: {
    compiledAt: Date;
    tokenCount: number;
    instructionsLength: number;
    exampleCount: number;
    toolCount: number;
    dependencyCount: number;
  };
  resolvedDependencies: string[];
}
```

### SkillResolver

Resolves skill references:

```typescript
import { SkillResolver, SkillRefType } from '@pcl/sdk/skills';

const resolver = new SkillResolver({
  baseDir: process.cwd(),
  claudeSkillsDir: '.claude/skills',
  stdlibDir: 'stdlib/skills',
  cache: true,
  allowRemote: false,
});

// Resolve single skill
const result = await resolver.resolve('@acme/dev/code-review');

// Resolve multiple skills
const results = await resolver.resolveMany([
  'skill-1',
  '@org/package/skill-2',
  'https://example.com/skill-3.md',
]);
```

**Reference Types:**

- **Local**: `./skills/my-skill.md`
- **Registry**: `@org/package/skill@1.0.0`
- **Stdlib**: `code-review`
- **Remote**: `https://example.com/skill.md`

---

## Usage Examples

### Example 1: Load and Compile a Skill

```typescript
import { loadSkillFromFile, SkillCompiler } from '@pcl/sdk/skills';

// Load skill
const skill = await loadSkillFromFile('.claude/skills/code-review.md');

// Compile skill
const compiler = new SkillCompiler();
const result = compiler.compile(skill);

if (result.success) {
  console.log('✓ Skill compiled successfully');
  console.log('  Hash:', result.skill!.hash);
  console.log('  Tokens:', result.skill!.metadata.tokenCount);
  console.log('  Tools:', result.skill!.skill.tools?.join(', ') || 'none');
} else {
  console.error('✗ Compilation failed:', result.errors);
}
```

### Example 2: Resolve Registry Skills

```typescript
import { SkillResolver } from '@pcl/sdk/skills';

const resolver = new SkillResolver({
  registry: registryManager,
  cache: true,
});

// Resolve from registry
const result = await resolver.resolve('@acme/dev/code-review@1.0.0');

if (result.ok) {
  console.log('✓ Resolved skill:', result.value.skill.name);
  console.log('  Source:', result.value.source);
  console.log('  Cached:', result.value.cached);
} else {
  console.error('✗ Resolution failed:', result.error.message);
}
```

---

## Best Practices

### 1. Skill Organization

**Structure skills by domain:**

```
.claude/
├── skills/
│   ├── coding/
│   │   ├── code-review.md
│   │   ├── testing.md
│   │   └── debugging.md
│   ├── analysis/
│   │   ├── data-analysis.md
│   │   └── research.md
│   └── writing/
│       ├── documentation.md
│       └── content-creation.md
```

### 2. Skill Naming

**Follow naming conventions:**

- Use lowercase with hyphens: `code-review`, `data-analysis`
- Be descriptive: `python-testing` not `test`
- Namespace complex skills: `@company/team/skill-name`

### 3. Error Handling

**Always check results:**

```typescript
const result = await resolver.resolve('skill-name');

if (!result.ok) {
  console.error('Failed to resolve skill:', result.error.message);
  // Fallback to default skill or skip
  return;
}

const skill = result.value.skill;
```

### 4. Version Management

**Use explicit versions for stability:**

```typescript
// Good: Explicit version
await resolver.resolve('@acme/dev/code-review@1.2.0');

// Risky: Latest version (may break)
await resolver.resolve('@acme/dev/code-review');
```

---

## API Reference

### Types

```typescript
// Skill definition (abridged; the full type is `PCLSkill` in src/skills/skill-loader.ts)
interface PCLSkill {
  name: string;
  version?: string;
  description: string;
  category?: string;
  instructions: string;
  examples?: Array<{ description: string; code: string }>;
  tools?: string[];
  dependencies?: string[];
  metadata?: Record<string, any>;
  config?: Record<string, any>;
}

// Compiled skill
interface CompiledSkill {
  skill: PCLSkill;
  hash: string;
  metadata: SkillCompilationMetadata;
  resolvedDependencies: string[];
}

// Resolution result
interface SkillResolutionResult {
  skill: PCLSkill;
  source: string;
  type: SkillRefType;
  cached: boolean;
}
```

---

## Related Documentation

- [Skills Integration Guide](SKILLS_INTEGRATION_GUIDE.md)
- [Skills CLI](CLI-USAGE.md) — the commands built on these modules
- [Registry System](../api/REGISTRY-SYSTEM.md)

---

**Last Updated**: 2026-12-08 (ADR-045: prompt integration, merger and runtime integration removed)
