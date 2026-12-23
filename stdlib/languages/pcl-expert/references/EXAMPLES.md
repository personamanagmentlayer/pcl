# PCL Expert — Language Examples

Reference material for the `pcl-expert` skill. See [SKILL.md](../SKILL.md).

## Basic Persona Declaration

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

## Team Composition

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

## Workflow Orchestration

```pcl
workflow CODE_REVIEW_WORKFLOW {
  description: "Automated code review process"
  steps: TYPESCRIPT_EXPERT -> SECURITY_EXPERT -> CODE_REVIEW_TEAM
  timeout: 5m
}
```

## Skill Declaration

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
