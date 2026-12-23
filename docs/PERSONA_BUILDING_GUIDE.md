# Persona Building Guide

**Last verified against the compiler:** 2026-12-20

How to decide what a persona should be — its purpose, the few skills it needs
from the standard library's **203** (counted under `stdlib/`, 2026-12-20), and
the controls its work calls for — and how to write that down. Every `pcl` block
on this page compiles.

This page is about choosing. How a skill reaches a persona — the spellings,
the lookup order, the pins — is the
[Skills Integration Guide](skills/SKILLS_INTEGRATION_GUIDE.md); what each
control enforces is the [Governance Model](GOVERNANCE_MODEL.md).

## Table of Contents

1. [What a persona looks like](#what-a-persona-looks-like)
2. [Persona Design Philosophy](#persona-design-philosophy)
3. [Skill Selection Strategies](#skill-selection-strategies)
4. [How many skills](#how-many-skills)
5. [Common Persona Archetypes](#common-persona-archetypes)
6. [Sharing between personas](#sharing-between-personas)
7. [Choosing the controls](#choosing-the-controls)
8. [Testing and Validation](#testing-and-validation)
9. [Evolution and Maintenance](#evolution-and-maintenance)
10. [Real-World Examples](#real-world-examples)

## What a persona looks like

```pcl
// A reusable contract fragment: instructions and a checked constraint.
skill EvidenceFirst {
  category: "discipline"
  instructions: "Cite a file and a line for every claim about the codebase."

  constraints {
    "never assert a behaviour without naming where it is implemented"
  }
}

persona DataPlatformEngineer requires(EvidenceFirst) {
  intent: "build and operate data platforms and pipelines"
  tone: pragmatic
  depth: thorough
  output_format: markdown
  temperature: 0.2
  max_tokens: 8000

  // Standard library skills, composed into the prompt
  skills: [python-expert, sql-expert, dbt-expert, airflow-expert]

  // Descriptions, written into the prompt as they are
  skills {
    "Kafka streaming"
  }

  constraints {
    "never move personal data outside the declared region"
  }

  tags {
    data
  }
}
```

Four parts, each with its own job: the **intent** and settings say what the
persona is for; **`skills: [ … ]`** gives it knowledge to read; **`skills { }`**
describes expertise it has no skill file for; **constraints and contracts**
(`requires(EvidenceFirst)`, `constraints { }`) say what it must hold to.

## Persona Design Philosophy

### What Makes a Good Persona?

1. **Focused**: one purpose, and the skills that serve it
2. **Governed**: the controls its work calls for, declared on it
3. **Practical**: skills that match the tasks it is given
4. **Maintainable**: shared parts written once (`requires`, `extends`)
5. **Least privilege**: it may invoke only the capabilities it declares

### The Skill Selection Framework

```
┌─────────────────────────────────────────────┐
│         Define Use Case & Requirements      │
│  - What tasks will this persona perform?    │
│  - What domain knowledge is needed?         │
│  - What may it do, not only know?           │
└──────────────────┬──────────────────────────┘
                   │
                   ▼
┌─────────────────────────────────────────────┐
│         Identify Core Skills (3-5)          │
│  - Primary language(s)                      │
│  - Main framework(s)                        │
│  - Key domain expertise                     │
└──────────────────┬──────────────────────────┘
                   │
                   ▼
┌─────────────────────────────────────────────┐
│   Add a skill only when a task needs it     │
│  - Data layer, integration, infrastructure  │
│  - Large and occasional → on demand         │
└──────────────────┬──────────────────────────┘
                   │
                   ▼
┌─────────────────────────────────────────────┐
│    Declare the controls                     │
│  - Capabilities and tool policy             │
│  - Resource access, risk, approval          │
└──────────────────┬──────────────────────────┘
                   │
                   ▼
┌─────────────────────────────────────────────┐
│         Test & Refine                       │
│  - Read the compiled prompt                 │
│  - Remove what the work does not use        │
│  - Pin expected answers with pcl eval       │
└─────────────────────────────────────────────┘
```

## Skill Selection Strategies

Each strategy ends in the same thing: a short `skills: [ … ]` list. Names are
looked up in the project, then the standard library (`ls stdlib/<category>/`,
or the catalog `stdlib/catalog/skill-index.json`).

### Strategy 1: Bottom-Up (Task-Driven)

Start with a task, and take one skill per thing it needs:

```pcl
// Task: "Build a REST API for user authentication"
persona AuthApiBuilder {
  intent: "Build a REST API for user authentication"
  skills: [
    python-expert,        // the implementation language
    django-expert,        // the API framework
    postgresql-expert,    // where the users live
    api-design-expert,    // the API's shape
    cryptography-expert,  // passwords and tokens
  ]
}
```

### Strategy 2: Top-Down (Architecture-Driven)

Start with the architecture, one skill per layer:

```pcl
// Architecture: microservices on Kubernetes
persona MicroservicesArchitect {
  intent: "Design Go microservices on Kubernetes"
  skills: [
    go-expert,          // application
    postgresql-expert,  // data
    kafka-expert,       // messaging
    kubernetes-expert,  // orchestration
    istio-expert,       // service mesh
    prometheus-expert,  // observability
  ]
}
```

### Strategy 3: Domain-First

Start with the domain, then add the technical skills it runs on:

```pcl
// Domain: healthcare data processing
persona HealthcareDataProcessor {
  intent: "Build pipelines for clinical data"
  risk: high because "it processes patient records"
  skills: [
    healthcare-expert,  // the domain, first
    gdpr-expert,
    python-expert,
    snowflake-expert,
    airflow-expert,
  ]
}
```

A domain skill gives knowledge about a regulation; it makes nothing compliant.
The persona's `risk:` is what brings required controls — see
[Choosing the controls](#choosing-the-controls).

### Strategy 4: Role-Based

Match the skills to a job role:

```pcl
// Role: DevOps engineer
persona DevOpsEngineer {
  intent: "Run CI/CD and infrastructure for the platform team"
  skills: [kubernetes-expert, terraform-expert, cicd-expert, aws-expert, prometheus-expert]
}
```

## How many skills

Every composed skill's whole text is in the system prompt, on every request. A
stdlib skill is about 4 to 41 KB of text, and the prompt is bounded, so the
count is a cost before it is a feature:

- **3 to 5 core skills** cover most personas. Three that cover the work beat
  twenty that cover everything: the model reads all of them, every time.
- **Measure** what you compose: `pcl gen persona.pcl -t prompt --persona Name`
  prints the exact prompt the runtime sends.
- **A large skill used now and then** is better declared `on_demand`: only its
  name, description and file list stay in the prompt, and the model loads the
  rest when it needs it
  ([On-demand skills](skills/SKILLS_INTEGRATION_GUIDE.md#on-demand-skills)).
- **Overlapping skills** are not merged for you: both texts are composed. Pick
  one.

## Common Persona Archetypes

Starting points. Each list is short on purpose; add a skill when a task needs
it, not because the role might.

| Archetype                 | Core skills                                                                             | Typical `risk:`           |
| ------------------------- | --------------------------------------------------------------------------------------- | ------------------------- |
| Full-stack web developer  | `typescript-expert`, `react-expert`, `nodejs-expert`, `postgresql-expert`               | `medium`                  |
| Data engineer             | `python-expert`, `sql-expert`, `dbt-expert`, `airflow-expert`                           | `high` with personal data |
| Security engineer         | `security-expert`, `threat-modeling-expert`, `secrets-management-expert`                | `high`                    |
| Mobile developer          | `react-native-expert` (or `ios-expert`, `android-expert`), `typescript-expert`          | `medium`                  |
| Cloud architect           | `aws-expert` (or `azure-expert`, `gcp-expert`), `terraform-expert`, `kubernetes-expert` | `high`                    |
| Machine learning engineer | `python-expert`, `ml-expert`, `data-science-expert`                                     | `medium`                  |

The risk column is a judgement about the work, not something PCL infers: a
level is declared, and only the declared level brings requirements.

```pcl
persona FullStackWebDev {
  intent: "Build and ship full-stack TypeScript web applications"
  risk: medium
  skills: [typescript-expert, react-expert, nodejs-expert, postgresql-expert]
}
```

## Sharing between personas

### A shared base, with `extends`

```pcl
persona BaseDeveloper {
  intent: "Write and review application code"
  skills: [git-expert, jest-expert]
}

persona JavaScriptDeveloper extends BaseDeveloper {
  intent: "Build TypeScript front-ends and Node services"
  skills: [typescript-expert, react-expert, nodejs-expert]
}
```

The child inherits the parent's composition and adds its own; composing one
skill twice along the chain is refused (`E_SEMANTIC_227`). There is no skill
"preset" or list variable to reuse: a shared list is a shared base persona.

### Shared checks, with `requires`

What several personas must hold to — not only know — is a `skill` fragment,
composed with `requires(...)`, like `EvidenceFirst` above. Its constraints and
`verify { }` contracts come with it, and it can only add.

### One persona per context

What a persona composes is decided when the file is checked: there is no
conditional skill list (`let`, `if` and `a ? b : c` are refused as imperative
constructs,
[E_SEMANTIC_063](reference/ERROR-CODES.md#e_semantic_063-imperative-construct-refused)).
Write one persona per context and let a `router` choose between them from the
request's metadata:

```pcl
persona WebDeveloper {
  intent: "build web front ends"
  skills: [typescript-expert, react-expert]
}

persona MobileDeveloper {
  intent: "build mobile apps"
  skills: [typescript-expert, react-native-expert]
}

persona BackendDeveloper {
  intent: "build services and data stores"
  skills: [typescript-expert, nodejs-expert, postgresql-expert]
}

router Developers {
  rules: [
    { tags: ["web"],    route: WebDeveloper },
    { tags: ["mobile"], route: MobileDeveloper }
  ]
  fallback: BackendDeveloper
}
```

See [Routers](reference/LANGUAGE.md#routers).

## Choosing the controls

Skills give knowledge; controls decide what the persona may do. They are
declared on the persona, and each is enforced — by `pcl check`, by the runtime,
or both:

| Need                                       | Declare                                                    | Checked                  |
| ------------------------------------------ | ---------------------------------------------------------- | ------------------------ |
| It may call some host functions only       | `capabilities: [...]` and `tools: { allowlist, denylist }` | compile time and runtime |
| Its calls touch certain paths or URLs only | `access { path { … } url { … } }`                          | runtime, fail closed     |
| A person decides before an action          | `approval { capability X within 30m role("…") }`           | runtime                  |
| Its work is high-stakes                    | `risk: high because "…"` — then the controls it requires   | `pcl check`, then load   |
| Its answers must pass a check              | `verify { secrets: "output.no-secrets" }`                  | runtime                  |
| Nobody reconfigures it while it runs       | `lock: "…"`                                                | runtime                  |

An environment is a persona: a development persona and a production one differ
in what they may invoke and who approves it, not in a setting.

```pcl
capability Deploy {
  input { target: String }
  output { ok: Bool }
}

persona ProductionDeployer {
  intent: "deploy reviewed changes to production"
  risk: high because "deploys to production"
  skills: [kubernetes-expert]
  capabilities: [Deploy]
  approval {
    capability Deploy within 30m role("release-manager")
  }
}
```

What each level requires, and what only the host can supply (an audit log, a
signature), is in the [Governance Model](GOVERNANCE_MODEL.md#risk-classification-framework).

## Testing and Validation

There is no PCL library for Python: a persona is tested with the `pcl`
commands, or from TypeScript.

- **It compiles, and you have read every warning**: `pcl check persona.pcl`.
  A skill path in braces that was not read is a warning (`E_SEMANTIC_201`), as
  is a SKILL.md field that is not applied (`E_SEMANTIC_168`). `--strict` turns
  every warning into an error — and the standard library's skills raise
  `E_SEMANTIC_168` (extra frontmatter such as `tags`, a `LICENSE.txt` beside
  them; checked 2026-12-20), so `--strict` fails on a persona that composes
  them.
- **It composes what you think**: `pcl gen persona.pcl -t prompt --persona
Name` — each composed skill appears under `From the … skill:`;
  `pcl cmd "/persona explain Name" --file persona.pcl` lists, per reference,
  the file it was composed from and its SHA-256.
- **It answers as it should**: `pcl eval suite.json` runs scripted cases
  offline — no provider, no cost, the same result every run — to pin what the
  persona must and must not say (see `examples/eval/`).
- **Its controls hold**: run it under the host settings its controls need
  (`--audit`, `--approver-role`, `--verifiers`), as in
  [Governed execution](guides/GOVERNED-EXECUTION.md).

## Evolution and Maintenance

### Pinning what a persona reads

- A **`stdlib/…` skill** is the one shipped with the PCL that runs the
  program: upgrading PCL can change its text.
- A skill **installed into the project** (`pcl skill install python-expert`)
  is a copy with an install pin; an edited copy is refused until reinstalled.
- A **registry skill** is fetched at an exact version and pinned by SHA-256 in
  `pcl-lock.json`; commit the lock, and use `--locked` in CI.

### Changing a persona

Keep the `.pcl` file under version control; a change is a diff to review. A
signed persona (`pcl sign`) stops verifying as soon as it, its parents, its
fragments or the text of a skill it composes changes — re-sign after review.

## Real-World Examples

See the [examples/personas/](../examples/personas/) directory. Every file there
compiles — `tests/examples/examples-compile.test.ts` holds all of them to
`pcl check` on every suite run — and its
[README](../examples/personas/README.md) says what each one is written to teach
and which constructs PCL applies:

- **fullstack-developer.pcl** — a declared `capability` with
  `max_capability_rounds`, and a tool policy that decides what runs
- **data-platform-engineer.pcl** — a host-registered verifier beside a shipped
  one, and a `requires(...)` fragment that contributes its own `verify` bindings
- **cloud-security-architect.pcl** — a strict allowlist/denylist, applied ARAL
  constraint keys, and both shipped verifiers bound by the arrow
- **devops-sre-engineer.pcl** — `extends` as a narrowing, plus a workflow with
  deterministic `gates`
- **enterprise-integration-specialist.pcl** — resilience where the runtime
  applies it: `retry`, `on_failure: escalate(P, N)`, `timeout`, `fallback`

What is **not** declarable is a compliance **framework list** (SOC 2, HIPAA,
…): PCL carries those only as ARAL manifest sections and applies none of them.
`aral-manifest.pcl` writes a complete manifest and `pcl check` reports, once
per persona, exactly which sections are carried versus applied.

## Best Practices Checklist

- [ ] One clear purpose, in the `intent`
- [ ] 3 to 5 core skills, each there for a task the persona does
- [ ] Large, occasional skills declared `on_demand`
- [ ] Capabilities and tool policy limited to what the work needs
- [ ] `risk:` declared when the work is high-stakes, with the controls it requires
- [ ] `pcl check` passes, its warnings are understood, and the compiled prompt has been read
- [ ] `pcl eval` cases for what the persona must and must not say
- [ ] Registry skills pinned in a committed `pcl-lock.json`

## Next Steps

- [Skills Integration Guide](skills/SKILLS_INTEGRATION_GUIDE.md) — how a skill reaches a persona
- [Governance Model](GOVERNANCE_MODEL.md) — what each control enforces
- [Skill Catalog](../stdlib/catalog/README.md) — the standard library's skills
- [Example Personas](../examples/personas/) — complete, compiling personas
