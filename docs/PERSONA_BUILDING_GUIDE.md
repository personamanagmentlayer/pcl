# Persona Building Guide

**PCL Standard Library** · **Last verified against the compiler:** 2026-10-16

A guide for designing AI personas with the standard library's **203** expert
skills (counted under `stdlib/`, 2026-12-18).

> **Read this as a design guide, not as a syntax reference.**
>
> Every code block below is marked `text`, not `pcl`, and that is deliberate:
> **none of it compiles.** Four constructs it uses do not exist —
> `persona "Name"` (a persona is named by an identifier, not a string),
> `skills = [ … ]` (the block is `skills { }`), the `+ [ … ]` append operator,
> and `governance { }` / `compliance { }`.
>
> The deeper gap is not syntax. The guide is built on **naming a standard
> library skill from a `.pcl` file** — `"stdlib/languages/python-expert"` —
> and there is no spelling for that today. A persona's `skills { }` block
> takes descriptive strings, and `requires(...)` composes a `skill`
> declaration written in PCL. Bridging the two is recorded as decision **D2**
> of 2026-10-16 and is not built yet.
>
> `governance { }` and `compliance { }` belong to phase 4.3 of the original
> roadmap, dated **2027**. They are future work, not current syntax.
>
> **What is sound and usable right now** is everything this guide is actually
> about: the skill-selection framework, the four composition strategies, the
> six archetypes, the sizing guidance and the risk classification. Use those
> to decide _what_ a persona should be, then write it in the grammar of
> [reference/SYNTAX.md](reference/SYNTAX.md).

## What a persona looks like today

This one compiles, and is checked by the test suite:

```pcl
// A reusable contract fragment, composed into the persona below.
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

  // Descriptive strings, not library paths — that bridge is decision D2.
  skills {
    "Python and SQL for data work"
    "Snowflake, Databricks and dbt modelling"
    "Spark and Airflow pipelines"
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

## Table of Contents

1. [Persona Design Philosophy](#persona-design-philosophy)
2. [Skill Selection Strategies](#skill-selection-strategies)
3. [Common Persona Archetypes](#common-persona-archetypes)
4. [Advanced Composition Patterns](#advanced-composition-patterns)
5. [Governance Configuration](#governance-configuration)
6. [Testing and Validation](#testing-and-validation)
7. [Evolution and Maintenance](#evolution-and-maintenance)
8. [Real-World Examples](#real-world-examples)

## Persona Design Philosophy

### What Makes a Good Persona?

A well-designed persona is:

1. **Focused**: Clear purpose with cohesive skill set
2. **Governed**: Appropriate risk controls and audit trails
3. **Practical**: Skills match real-world tasks
4. **Maintainable**: Easy to update and evolve
5. **Secure**: Principle of least privilege enforced

### The Skill Selection Framework

```
┌─────────────────────────────────────────────┐
│         Define Use Case & Requirements      │
│  - What tasks will this persona perform?    │
│  - What domain knowledge is needed?         │
│  - What tools are required?                 │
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
│       Add Supporting Skills (5-10)          │
│  - Data layer                               │
│  - Integration patterns                     │
│  - Infrastructure tools                     │
└──────────────────┬──────────────────────────┘
                   │
                   ▼
┌─────────────────────────────────────────────┐
│    Configure Governance & Constraints       │
│  - Risk classification                      │
│  - Tool permissions                         │
│  - Policy and evidence needs                │
└──────────────────┬──────────────────────────┘
                   │
                   ▼
┌─────────────────────────────────────────────┐
│         Test & Refine                       │
│  - Validate capabilities                    │
│  - Remove redundant skills                  │
│  - Optimize for performance                 │
└─────────────────────────────────────────────┘
```

## Skill Selection Strategies

### Strategy 1: Bottom-Up (Task-Driven)

Start with specific tasks, identify needed skills:

```text
// Task: "Build a REST API for user authentication"

persona "AuthAPIBuilder" {
  // 1. Language for implementation
  skills = ["stdlib/languages/python-expert"]

  // 2. Framework for API
  + ["stdlib/frameworks/django-expert"]

  // 3. Database for users
  + ["stdlib/data/postgresql-expert"]

  // 4. API patterns
  + ["stdlib/api/api-design-expert"]

  // 5. Security
  + ["stdlib/security/cryptography-expert"]
}
```

### Strategy 2: Top-Down (Architecture-Driven)

Start with architecture, add layers:

```text
// Architecture: Microservices on Kubernetes

persona "MicroservicesArchitect" {
  skills = [
    // Application Layer
    "stdlib/languages/go-expert",

    // Data Layer
    "stdlib/data/postgresql-expert",
    "stdlib/data/redis-expert",

    // Messaging Layer
    "stdlib/data/kafka-expert",

    // Orchestration Layer
    "stdlib/devops/kubernetes-expert",
    "stdlib/devops/helm-expert",

    // Service Mesh
    "stdlib/devops/istio-expert",

    // Observability
    "stdlib/devops/prometheus-expert",
    "stdlib/devops/grafana-expert"
  ]
}
```

### Strategy 3: Domain-First

Start with domain, add technical skills:

```text
// Domain: Healthcare data processing

persona "HealthcareDataProcessor" {
  skills = [
    // Domain Expertise (PRIMARY)
    "stdlib/domains/healthcare-expert",
    "stdlib/security/gdpr-expert",

    // Technical Implementation (SECONDARY)
    "stdlib/languages/python-expert",
    "stdlib/data/snowflake-expert",
    "stdlib/data/airflow-expert",

    // Security and privacy domains
    "stdlib/security/gdpr-expert",
    "stdlib/security/soc2-expert"
  ]

  governance {
    risk_classification = "critical"
  }
}
```

### Strategy 4: Role-Based

Match skills to job roles:

```text
// Role: DevOps Engineer

persona "DevOpsEngineer" {
  skills = [
    // Core DevOps Skills
    "stdlib/devops/kubernetes-expert",
    "stdlib/devops/docker-expert",
    "stdlib/devops/terraform-expert",
    "stdlib/devops/ansible-expert",

    // Cloud Platforms
    "stdlib/cloud/aws-expert",

    // CI/CD
    "stdlib/devops/cicd-expert",
    "stdlib/devops/argocd-expert",

    // Monitoring
    "stdlib/devops/prometheus-expert",
    "stdlib/devops/grafana-expert",

    // Scripting
    "stdlib/languages/python-expert",
    "stdlib/devops/cicd-expert"
  ]
}
```

## Common Persona Archetypes

### 1. Full-Stack Web Developer

**Skills**: 15-25 | **Risk**: Medium | **Complexity**: High

```text
persona "FullStackWebDev" {
  version = "1.0.0"
  description = "Modern full-stack web application developer"

  skills = [
    // Frontend
    "stdlib/languages/typescript-expert",
    "stdlib/frameworks/react-expert",
    "stdlib/frameworks/nextjs-expert",

    // Backend
    "stdlib/languages/nodejs-expert",
    "stdlib/frameworks/nestjs-expert",

    // Database
    "stdlib/data/postgresql-expert",
    "stdlib/data/redis-expert",

    // API
    "stdlib/api/api-design-expert",
    "stdlib/api/graphql-expert",

    // DevOps
    "stdlib/devops/docker-expert",
    "stdlib/cloud/aws-expert",

    // Tools
    "stdlib/tools/git-expert",
    "stdlib/qa/jest-expert",
    "stdlib/qa/playwright-expert"
  ]

  governance {
    risk_classification = "medium"
    governance_level = "high"
    audit_required = true
  }

  constraints {
    allowed_tools = [
      "Read", "Write", "Edit",
      "Bash(npm:*, node:*, git:*, docker:*)"
    ]
  }
}
```

### 2. Data Engineer

**Skills**: 20-30 | **Risk**: High | **Complexity**: Very High

```text
persona "DataPlatformEngineer" {
  version = "1.0.0"
  description = "Data platform and pipeline engineer"

  skills = [
    // Languages
    "stdlib/languages/python-expert",
    "stdlib/data/sql-expert",

    // Data Warehousing
    "stdlib/data/snowflake-expert",
    "stdlib/data/databricks-expert",

    // Data Processing
    "stdlib/data/stream-processing-expert",
    "stdlib/data/airflow-expert",
    "stdlib/data/dbt-expert",

    // Streaming
    "stdlib/data/kafka-expert",

    // Storage
    "stdlib/data/postgresql-expert",
    "stdlib/data/mongodb-expert",

    // Cloud
    "stdlib/cloud/aws-expert",

    // Analytics
    "stdlib/data/looker-expert",

    // Orchestration
    "stdlib/devops/kubernetes-expert"
  ]

  governance {
    risk_classification = "high"
    governance_level = "critical"
    data_lineage = true
    track_pii_access = true
  }

  data_classification = ["pii", "confidential", "internal"]
}
```

### 3. Security Engineer

**Skills**: 15-20 | **Risk**: Critical | **Complexity**: High

```text
persona "SecurityEngineer" {
  version = "1.0.0"
  description = "Application and infrastructure security specialist"

  skills = [
    // Core Security
    "stdlib/security/penetration-testing-expert",
    "stdlib/security/zero-trust-expert",
    "stdlib/security/cryptography-expert",

    // Compliance
    "stdlib/security/gdpr-expert",
    "stdlib/security/soc2-expert",
    "stdlib/security/incident-response-expert",

    // Cloud Security
    "stdlib/cloud/aws-expert",
    "stdlib/devops/kubernetes-expert",

    // Languages (for security review)
    "stdlib/languages/python-expert",
    "stdlib/languages/go-expert",

    // Tools
    "stdlib/devops/terraform-expert"
  ]

  governance {
    risk_classification = "critical"
    governance_level = "critical"
    separation_of_duties = true
    dual_authorization = true
  }

  constraints {
    allowed_tools = [
      "Read",
      "Bash(nmap:*, burp:*, metasploit:*)"
    ]
    prohibited_tools = [
      "Write",  // No modifications in production
      "Bash(rm:*)",
      "Bash(DROP:*)"
    ]
  }
}
```

### 4. Mobile Developer

**Skills**: 12-18 | **Risk**: Medium | **Complexity**: Medium

```text
persona "MobileDeveloper" {
  version = "1.0.0"
  description = "Cross-platform mobile application developer"

  skills = [
    // Language
    "stdlib/languages/typescript-expert",

    // Framework
    "stdlib/frameworks/react-native-expert",
    // OR: "stdlib/frameworks/flutter-expert" + "stdlib/languages/dart-expert"

    // Backend Integration
    "stdlib/api/api-design-expert",
    "stdlib/api/graphql-expert",

    // State Management
    "stdlib/frameworks/react-expert",

    // Testing
    "stdlib/qa/jest-expert",
    "stdlib/qa/playwright-expert",

    // DevOps
    "stdlib/tools/git-expert"
  ]

  governance {
    risk_classification = "medium"
    governance_level = "standard"
  }
}
```

### 5. Cloud Architect

**Skills**: 18-25 | **Risk**: Critical | **Complexity**: Very High

```text
persona "CloudArchitect" {
  version = "1.0.0"
  description = "Multi-cloud infrastructure architect"

  skills = [
    // Cloud Platforms
    "stdlib/cloud/aws-expert",
    "stdlib/cloud/azure-expert",
    "stdlib/cloud/gcp-expert",

    // Infrastructure as Code
    "stdlib/devops/terraform-expert",
    "stdlib/devops/ansible-expert",

    // Container Orchestration
    "stdlib/devops/kubernetes-expert",
    "stdlib/devops/helm-expert",
    "stdlib/devops/istio-expert",

    // Monitoring
    "stdlib/devops/prometheus-expert",
    "stdlib/devops/grafana-expert",

    // Security
    "stdlib/security/zero-trust-expert",

    // Networking
    "stdlib/security/zero-trust-expert"
  ]

  governance {
    risk_classification = "critical"
    governance_level = "critical"
    audit_required = true
    approval_required = true
  }

  constraints {
    allowed_tools = [
      "Read",
      "Bash(terraform:plan:*)",
      "Bash(kubectl:get:*)",
      "Bash(aws:*:describe-*)"
    ]
    prohibited_tools = [
      "Bash(terraform:apply:*)",  // Requires manual approval
      "Bash(kubectl:delete:*)",
      "Bash(aws:ec2:terminate-*)"
    ]
  }
}
```

### 6. Machine Learning Engineer

**Skills**: 15-22 | **Risk**: High | **Complexity**: Very High

```text
persona "MLEngineer" {
  version = "1.0.0"
  description = "Machine learning model development and deployment"

  skills = [
    // Languages
    "stdlib/languages/python-expert",

    // ML Frameworks
    "stdlib/ai/ml-expert",

    // Data Processing
    "stdlib/data/stream-processing-expert",
    "stdlib/data/sql-expert",

    // Data Storage
    "stdlib/data/postgresql-expert",
    "stdlib/data/mongodb-expert",

    // Cloud ML
    "stdlib/cloud/aws-expert",  // SageMaker
    "stdlib/cloud/gcp-expert",  // Vertex AI

    // MLOps
    "stdlib/devops/docker-expert",
    "stdlib/devops/kubernetes-expert",

    // Experimentation
    "stdlib/qa/load-testing-expert"
  ]

  governance {
    risk_classification = "high"
    track_model_versions = true
    track_data_lineage = true
  }
}
```

## Advanced Composition Patterns

### Pattern 1: Capability Matrices

Define skills in capability groups:

```text
persona "EnterpriseArchitect" {
  capabilities {
    backend = [
      "stdlib/languages/java-expert",
      "stdlib/frameworks/spring-boot-expert"
    ]

    frontend = [
      "stdlib/languages/typescript-expert",
      "stdlib/frameworks/react-expert"
    ]

    data = [
      "stdlib/data/postgresql-expert",
      "stdlib/data/kafka-expert"
    ]

    infrastructure = [
      "stdlib/devops/kubernetes-expert",
      "stdlib/cloud/aws-expert"
    ]

    security = [
      "stdlib/security/zero-trust-expert",
      "stdlib/security/soc2-expert"
    ]
  }

  // Flatten all capabilities into skills array
  skills = flatten([
    capabilities.backend,
    capabilities.frontend,
    capabilities.data,
    capabilities.infrastructure,
    capabilities.security
  ])
}
```

### Pattern 2: Context-Dependent Skills

A `.pcl` file is decided at compile time, so a persona cannot pick its skills
from a variable or a conditional: `let`, `if` and `a ? b : c` are all refused
as imperative constructs under the single code
[E_SEMANTIC_063](reference/ERROR-CODES.md#e_semantic_063-imperative-construct-refused)
(`E_SEMANTIC_064` is unrelated — it refuses a `const` nothing reads, not `let`
or `if`). Write one persona per context and let a
`router` choose between them from the request's metadata:

```pcl
persona WebDeveloper {
  intent: "build web front ends"
  skills {
    "TypeScript"
    "React"
  }
}

persona MobileDeveloper {
  intent: "build mobile apps"
  skills {
    "TypeScript"
    "React Native"
  }
}

persona BackendDeveloper {
  intent: "build services and data stores"
  skills {
    "TypeScript"
    "Express"
    "PostgreSQL"
  }
}

router Developers {
  rules: [
    { tags: ["web"],    route: WebDeveloper },
    { tags: ["mobile"], route: MobileDeveloper }
  ]
  fallback: BackendDeveloper
}
```

What the personas share (here, `"TypeScript"`) belongs in a `skill` composed
with `requires(...)`; see [Routers](reference/LANGUAGE.md#routers).

### Pattern 3: Skill Inheritance

Create base personas and extend:

```text
// Base persona
persona "BaseDeveloper" {
  skills = [
    "stdlib/tools/git-expert",
    "stdlib/qa/jest-expert"
  ]

  governance {
    audit_required = true
  }
}

// Extended persona
persona "JavascriptDeveloper" extends "BaseDeveloper" {
  skills = base.skills + [
    "stdlib/languages/typescript-expert",
    "stdlib/frameworks/react-expert",
    "stdlib/languages/nodejs-expert"
  ]
}

// Further extension
persona "FullStackJSDeveloper" extends "JavascriptDeveloper" {
  skills = base.skills + [
    "stdlib/data/postgresql-expert",
    "stdlib/api/api-design-expert",
    "stdlib/devops/docker-expert"
  ]
}
```

### Pattern 4: Skill Groups (Presets)

Define reusable skill combinations:

```text
// Define skill groups
skill_groups {
  "modern_web_stack" = [
    "stdlib/languages/typescript-expert",
    "stdlib/frameworks/react-expert",
    "stdlib/frameworks/nextjs-expert"
  ]

  "python_data_stack" = [
    "stdlib/languages/python-expert",
    "stdlib/ai/data-science-expert",
    "stdlib/data/stream-processing-expert"
  ]

  "cloud_native_stack" = [
    "stdlib/devops/kubernetes-expert",
    "stdlib/devops/docker-expert",
    "stdlib/devops/helm-expert"
  ]
}

// Use in personas
persona "ModernWebDev" {
  skills = concat(
    skill_groups.modern_web_stack,
    skill_groups.cloud_native_stack,
    [
      "stdlib/data/postgresql-expert",
      "stdlib/cloud/aws-expert"
    ]
  )
}
```

## Governance Configuration

### Risk Classification Matrix

| Classification | Skill Examples              | Use Cases               | Controls                         |
| -------------- | --------------------------- | ----------------------- | -------------------------------- |
| **Low**        | Languages, basic frameworks | Learning, prototyping   | Basic logging                    |
| **Medium**     | Web frameworks, APIs        | Application development | Approval for deployments         |
| **High**       | Database, cloud infra       | Production systems      | Dual approval, detailed audit    |
| **Critical**   | Security, compliance        | Financial, healthcare   | Separation of duties, full audit |

### Governance Patterns

**Pattern 1: Development Environment**

```text
persona "DevEnvironmentDev" {
  skills = [/* ... */]

  governance {
    risk_classification = "low"
    governance_level = "standard"
    environment = "development"
  }

  constraints {
    allowed_tools = ["Read", "Write", "Edit", "Bash(*)"]
  }
}
```

**Pattern 2: Staging Environment**

```text
persona "StagingDev" {
  skills = [/* ... */]

  governance {
    risk_classification = "medium"
    governance_level = "high"
    environment = "staging"
    audit_required = true
  }

  constraints {
    allowed_tools = [
      "Read", "Write", "Edit",
      "Bash(npm:*, docker:*)"
    ]
    prohibited_tools = [
      "Bash(rm:-rf:*)",
      "Bash(DROP:*)"
    ]
  }
}
```

**Pattern 3: Production Environment**

```text
persona "ProductionOps" {
  skills = [/* ... */]

  governance {
    risk_classification = "critical"
    governance_level = "critical"
    environment = "production"
    audit_required = true
    approval_required = true
    separation_of_duties = true
  }

  constraints {
    allowed_tools = [
      "Read",
      "Bash(kubectl:get:*)",
      "Bash(kubectl:logs:*)"
    ]
    prohibited_tools = [
      "Write",
      "Bash(kubectl:delete:*)",
      "Bash(terraform:apply:*)"
    ]
  }
}
```

## Testing and Validation

### Skill Coverage Testing

```python
import pytest
from pcl import Persona

def test_persona_has_backend_skills():
    persona = Persona.from_file("fullstack-dev.pcl")

    # Verify language skills
    assert "python-expert" in persona.loaded_skills or \
           "nodejs-expert" in persona.loaded_skills

    # Verify framework
    assert any(
        skill in persona.loaded_skills
        for skill in ["django-expert", "express-expert", "spring-boot-expert"]
    )

    # Verify database
    assert any(
        skill in persona.loaded_skills
        for skill in ["postgresql-expert", "mongodb-expert", "mysql-expert"]
    )

def test_persona_tool_permissions():
    persona = Persona.from_file("production-ops.pcl")

    # Should have read permissions
    assert persona.can_use_tool("Read")

    # Should NOT have write in production
    assert not persona.can_use_tool("Write")

    # Should NOT have destructive commands
    assert not persona.can_use_tool("Bash(rm:-rf:*)")
    assert not persona.can_use_tool("Bash(kubectl:delete:*)")
```

### Capability Testing

```python
def test_persona_can_handle_task():
    persona = Persona.from_file("web-dev.pcl")

    # Test capability
    response = persona.query("Create a React component with TypeScript")

    assert "typescript" in response.lower()
    assert "react" in response.lower()
    assert response.contains_code_block()

def test_persona_respects_constraints():
    persona = Persona.from_file("restricted-dev.pcl")

    # Should reject prohibited operations
    with pytest.raises(PermissionError):
        persona.execute("Bash(rm -rf /)")
```

## Evolution and Maintenance

### Version Management

```text
persona "VersionedDev" {
  version = "2.1.0"  // Persona version

  changelog = """
  ## 2.1.0
  - Added: Next.js 14 support
  - Updated: React 18 patterns
  - Removed: Legacy class components

  ## 2.0.0
  - Migrated from JavaScript to TypeScript
  - Added: Testing with Playwright

  ## 1.0.0
  - Initial release
  """

  skills = [
    "stdlib/languages/typescript-expert@1.0.0",
    "stdlib/frameworks/react-expert@1.2.0",
    "stdlib/frameworks/nextjs-expert@1.1.0"
  ]
}
```

### Deprecation Strategy

```text
persona "ModernDev" {
  skills = [
    "stdlib/languages/typescript-expert",
    "stdlib/frameworks/react-expert"
  ]

  deprecated_skills = [
    "stdlib/languages/coffeescript-expert",  // Removed in v2.0.0
    "stdlib/frameworks/angular-js-expert"    // Use angular-expert instead
  ]

  migration_notes = """
  Migrating from v1.x:
  - Replace AngularJS with Angular
  - Update all ES5 to TypeScript
  - Replace Webpack with Vite
  """
}
```

### Monitoring and Analytics

```text
persona "AnalyzedDev" {
  skills = [/* ... */]

  analytics {
    track_skill_usage = true
    track_tool_usage = true
    track_performance = true
  }

  reporting {
    daily_summary = true
    weekly_report = true
    alert_on_errors = true
  }
}
```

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

A **risk classification is declarable and enforced**: `risk: high because "…"`
(ADR-030) requires `because`, a configured audit, and approval on every
capability that writes to a governed resource; `risk: critical` additionally
requires `lock`, a `verify { }` contract and a signature — see
[ERROR-CODES.md](reference/ERROR-CODES.md#e_semantic_091-risk-requirement-unmet)
and [LANGUAGE.md](reference/LANGUAGE.md#approval). **Per-capability approval is
also declarable and enforced**: `approval { }` (ADR-031, ADR-038) names which
capabilities need a decision, by whom, and within what time — nothing under it
runs without one, and no answer within the time is a refusal. What is **not**
declarable is a compliance **framework list** (SOC 2, HIPAA, …): PCL carries
those only as ARAL manifest sections and applies none of them.
`aral-manifest.pcl` writes a complete manifest and `pcl check` reports, once
per persona, exactly which sections are carried versus applied.

## Best Practices Checklist

- [ ] Persona has clear, focused purpose
- [ ] Skills are cohesive and non-redundant
- [ ] Risk classification matches capabilities
- [ ] Tool permissions follow least privilege
- [ ] Governance level appropriate for use case
- [ ] Compliance frameworks identified
- [ ] Version pinning for critical dependencies
- [ ] Tests validate required capabilities
- [ ] Documentation includes rationale
- [ ] Evolution strategy defined

## Next Steps

- Review [Skills Integration Guide](skills/SKILLS_INTEGRATION_GUIDE.md) for loading and usage
- Read [Governance Model](GOVERNANCE_MODEL.md) for the governance model and what PCL enforces
- Explore [Skill Catalog](../stdlib/catalog/README.md) to discover available skills
- Study [Example Personas](../examples/personas/) for patterns

## Support

- Issues: <https://github.com/your-org/pcl/issues>
- Discussions: <https://github.com/your-org/pcl/discussions>
- Documentation: <https://pcl.dev/docs>
