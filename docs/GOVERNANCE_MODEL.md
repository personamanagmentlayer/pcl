# Governance Model for PCL Skills

**PCL Standard Library v2.0.0**

A governance model for AI personas using the PCL Standard Library. It describes the controls PCL enforces today and the intent behind the rest; it ensures no compliance outcome.

## Table of Contents

1. [Governance Overview](#governance-overview)
2. [Risk Classification Framework](#risk-classification-framework)
3. [Governance Levels](#governance-levels)
4. [Compliance and evidence](#compliance-and-evidence)
5. [Tool Permission Model](#tool-permission-model)
6. [Audit and Monitoring](#audit-and-monitoring)
7. [Data Governance](#data-governance)
8. [Separation of Duties](#separation-of-duties)
9. [Implementation Guidelines](#implementation-guidelines)

## Governance Overview

> **Implementation status — corrected 2026-10-16.**
>
> This banner used to say that _"no PCL component enforces tool permissions
> today"_ and advise re-implementing them in the host. **That has been false
> since ADR-013**, and the error was costly in the quiet direction: a reader
> duplicated a control that already exists, or concluded PCL was no use for
> governance. Documentation can do harm by under-claiming.
>
> **Syntax.** The `governance { … }` / `compliance { … }` blocks, the quoted
> persona names (`persona "Name"`) and the `allowed_tools` /
> `prohibited_tools` constraint syntax shown below **are not accepted by the
> parser**. The governance and compliance blocks belong to phase 4.3 of the
> original roadmap, dated **2027**. Read those as intent.
>
> **What PCL enforces today, with the code that does it:**
>
> - **Tool permissions are enforced.** An ARAL `tools.allowlist` /
>   `tools.denylist` becomes a contract
>   (`buildManifestContracts` → `createToolAllowlistVerifier`,
>   `src/verifiers/tool-allowlist.ts`), and composition may never widen it:
>   `assertFragmentToolsAllowed` refuses a fragment whose tools fall outside
>   the persona's policy. Along an inheritance chain allowlists are
>   **narrowed** and denylists **unioned**.
> - **A capability outside the policy is never offered to the model**
>   (`offeredTools`, ADR-013). `declared` and `offered` are reported
>   separately, so a capability the policy withholds is visible as withheld
>   rather than silently absent.
> - **The honest limit**, which the verifier's own header states: PCL invokes
>   the capabilities a persona _declares_ and governs those directly. For
>   anything outside them, the check is over what the output **announces**
>   (`[[tool:<id>]]`), so a pass means "this output announced no forbidden
>   tool", never "this persona used no forbidden tool".
> - **Expression constraints** (`max_tokens <= 8000`) are verified by the
>   compiler against the persona's literal values; what it cannot verify is
>   reported (`E_SEMANTIC_014`).
> - **String constraints** are guidance injected into the system prompt, and
>   the prompt says which constraints are verified and which are not.
> - **Workflow iteration is bounded** — `A <->(3) B`, with the bound required.
> - **Deterministic gates** (`gates { tests: "typescript.test" }`,
>   `gate(tests)`) run host-registered verifiers in an isolated container.
>   They fail closed and cannot be bypassed by `retry` or `fallback`.
> - **Failure policies** (`retry`, `on_failure: escalate(P, N)`, `timeout`,
>   `fallback`, `when`) are enforced by the runtime, with compile-time bounds.
> - **Signed persona identity** (ADR-012) — hybrid Ed25519 + ML-DSA-65 over a
>   manifest, **off by default**, and the runtime says so rather than implying
>   a guarantee.
> - **Model and provider.** `tier: fast | balanced | deep` is a model class
>   the host maps. A persona **does** choose its provider — `provider:` for
>   one, `providers { }` for several (ADR-011, ADR-023) — and the runtime
>   refuses to carry a tier's model across that choice.
>
> See the [governed execution guide](guides/GOVERNED-EXECUTION.md).
>
> What still belongs to the host: approvals for side effects, and the audit
> sink. Everything above is enforced by PCL itself.

### Why Governance Matters

AI personas with expert capabilities require robust governance to:

- **Prevent unauthorized actions** - Ensure personas only perform permitted operations
- **Produce evidence** - Provide controls and records an assessor can inspect (PCL makes no system compliant with any standard or regulation)
- **Enable audit trails** - Record decisions as content-free events (see [the event stream](api/EVENTS.md))
- **Manage risk** - Classify and control based on potential impact
- **Enforce separation of duties** - Prevent single-persona execution of critical workflows

### Governance Principles

1. **Least Privilege**: Personas receive minimum permissions needed
2. **Defense in Depth**: Multiple layers of controls
3. **Zero Trust**: Verify every action, assume breach
4. **Transparency**: All actions logged and auditable
5. **Accountability**: Clear ownership and responsibility

### Governance Architecture

```
┌─────────────────────────────────────────────────────────┐
│                    Persona Definition                    │
│  - Skills (capabilities)                                 │
│  - Constraints (tool permissions)                        │
│  - Governance configuration                              │
└────────────────────┬────────────────────────────────────┘
                     │
                     ▼
┌─────────────────────────────────────────────────────────┐
│              Pre-Execution Validation                    │
│  1. Check risk classification                            │
│  2. Verify tool permissions                              │
│  3. Validate declared policy rules                          │
│  4. Check approval status (if required)                  │
└────────────────────┬────────────────────────────────────┘
                     │
                     ▼
┌─────────────────────────────────────────────────────────┐
│                 Runtime Monitoring                       │
│  - Log all tool invocations                              │
│  - Track data access (PII, sensitive)                    │
│  - Monitor resource usage                                │
│  - Enforce timeout limits                                │
└────────────────────┬────────────────────────────────────┘
                     │
                     ▼
┌─────────────────────────────────────────────────────────┐
│              Post-Execution Audit                        │
│  - Record outcomes                                       │
│  - Generate audit trail                                  │
│  - Update audit records                                    │
│  - Notify stakeholders (if required)                     │
└─────────────────────────────────────────────────────────┘
```

## Risk Classification Framework

### Risk Levels

| Level        | Impact                      | Examples                          | Controls                         |
| ------------ | --------------------------- | --------------------------------- | -------------------------------- |
| **Low**      | Minimal business impact     | Read-only queries, documentation  | Basic logging                    |
| **Medium**   | Limited business impact     | Application code changes, testing | Approval for deployments         |
| **High**     | Significant business impact | Database changes, infrastructure  | Dual approval, detailed audit    |
| **Critical** | Severe business impact      | Production changes, security      | Separation of duties, full audit |

### Risk Assessment Matrix

**Skill-Based Risk Scoring:**

```python
def calculate_persona_risk(skills):
    risk_scores = {
        'languages/*': 1,         # Low risk - just knowledge
        'frameworks/*': 2,        # Low-medium risk
        'data/*': 3,              # Medium-high risk - data access
        'devops/*': 4,            # High risk - infrastructure
        'cloud/*': 4,             # High risk - cloud resources
        'security/*': 5,          # Critical risk - security operations
    }

    total_score = sum(risk_scores.get(skill.category, 1) for skill in skills)

    if total_score < 10:
        return 'low'
    elif total_score < 25:
        return 'medium'
    elif total_score < 40:
        return 'high'
    else:
        return 'critical'
```

### Risk Classification Examples

**Low Risk Persona:**

```pcl
persona "DocumentationWriter" {
  skills = [
    "stdlib/specialized/technical-writing-expert"
  ]

  governance {
    risk_classification = "low"
    governance_level = "standard"
  }

  constraints {
    allowed_tools = ["Read"]
    prohibited_tools = ["Write", "Edit", "Bash(*)"]
  }
}
```

**Medium Risk Persona:**

```pcl
persona "WebDeveloper" {
  skills = [
    "stdlib/languages/typescript-expert",
    "stdlib/frameworks/react-expert",
    "stdlib/devops/git-expert"
  ]

  governance {
    risk_classification = "medium"
    governance_level = "high"
    audit_required = true
  }

  constraints {
    allowed_tools = [
      "Read", "Write", "Edit",
      "Bash(npm:*, git:*)"
    ]
  }
}
```

**High Risk Persona:**

```pcl
persona "DatabaseAdministrator" {
  skills = [
    "stdlib/data/postgresql-expert",
    "stdlib/data/mongodb-expert",
    "stdlib/languages/sql-expert"
  ]

  governance {
    risk_classification = "high"
    governance_level = "critical"
    audit_required = true
    approval_required = true
    data_lineage = true
  }

  constraints {
    allowed_tools = [
      "Read",
      "Bash(psql:SELECT:*)",
      "Bash(psql:EXPLAIN:*)"
    ]
    prohibited_tools = [
      "Write",
      "Bash(psql:DROP:*)",
      "Bash(psql:DELETE:*)",
      "Bash(psql:TRUNCATE:*)"
    ]
  }
}
```

**Critical Risk Persona:**

```pcl
persona "ProductionInfrastructureOps" {
  skills = [
    "stdlib/cloud/aws-expert",
    "stdlib/devops/kubernetes-expert",
    "stdlib/security/zero-trust-expert"
  ]

  governance {
    risk_classification = "critical"
    governance_level = "critical"
    audit_required = true
    approval_required = true
    separation_of_duties = true
    dual_authorization = true
    environment = "production"
  }

  constraints {
    allowed_tools = [
      "Read",
      "Bash(kubectl:get:*)",
      "Bash(kubectl:describe:*)",
      "Bash(aws:*:describe-*)"
    ]
    prohibited_tools = [
      "Write",
      "Bash(kubectl:delete:*)",
      "Bash(kubectl:apply:*)",
      "Bash(terraform:apply:*)"
    ]
  }
}
```

## Governance Levels

### Level Definitions

**Standard Governance:**

- Basic activity logging
- Standard approval workflows
- Weekly audit reviews

**High Governance:**

- Detailed activity logging
- Manager approval required
- Daily audit reviews

**Critical Governance:**

- Full audit trail (every action)
- Dual authorization required
- Real-time monitoring
- Separation of duties enforced

### Governance Level Configuration

```pcl
persona "HighGovernanceDev" {
  governance {
    governance_level = "high"

    audit {
      log_all_actions = true
      log_retention_days = 365
      audit_format = "json"
      audit_destination = "s3://audit-logs/personas/"
    }

    approval {
      required = true
      approvers = ["manager@company.com", "lead@company.com"]
      approval_timeout = "4h"
    }

    monitoring {
      real_time = true
      alert_on_errors = true
      alert_recipients = ["security@company.com"]
    }
  }
}
```

## Compliance and evidence

**PCL makes no system compliant; it provides mechanisms whose evidence is
verifiable.** It holds no certification and claims conformance to no standard or
regulation — not ISO/IEC 27001, 42001 or 23894, not SOC 2, not HIPAA, not the
GDPR, not the EU AI Act, not an OWASP list, and no ARAL conformance profile. A
framework names outcomes for an organisation and its processes; a language can
only supply controls that an assessor can inspect and test.

An earlier version of this section listed those frameworks and showed
`compliance { frameworks = [...] }` blocks. That syntax was never accepted by the
parser, and listing a framework in a persona's file would have enforced nothing:
a declaration that sounds like conformance and checks nothing is the failure this
repository removed.

The mechanisms that exist, and the document that states each one's limits:

- **Resource access rules** — [Access control](guides/ACCESS-CONTROL.md)
- **The lock** — [The lock](reference/LANGUAGE.md#the-lock)
- **Contracts and constraints** — [Constraint Block](reference/LANGUAGE.md#constraint-block)
- **Declared capabilities and tool policy** — [Declared capabilities](reference/LANGUAGE.md#declared-capabilities)
- **Deterministic gates and run records** — [Governed execution](guides/GOVERNED-EXECUTION.md)
- **The event stream** — [Events](api/EVENTS.md)

The same list, with what each gives an assessor, is in
[Standards and compliance](FEATURES.md#standards-and-compliance).

## Tool Permission Model

### Permission Syntax

**Basic Permissions:**

```pcl
constraints {
  allowed_tools = [
    "Read",           // Read any file
    "Write",          // Write any file
    "Edit",           // Edit any file
    "Bash(*)"         // Any bash command
  ]
}
```

**Pattern Matching:**

```pcl
constraints {
  allowed_tools = [
    "Bash(npm:install:*)",        // npm install <anything>
    "Bash(git:status)",           // git status only
    "Bash(docker:ps:*)",          // docker ps with any flags
    "Bash(kubectl:get:pods:*)",   // kubectl get pods with options
  ]
}
```

**Wildcards and Negation:**

```pcl
constraints {
  allowed_tools = [
    "Bash(kubectl:*)",           // All kubectl commands
    "!Bash(kubectl:delete:*)"    // EXCEPT delete
  ]
}
```

### Permission Hierarchies

**Development Environment:**

```pcl
constraints {
  allowed_tools = [
    "Read", "Write", "Edit",
    "Bash(npm:*)",
    "Bash(git:*)",
    "Bash(docker:*)",
    "Bash(pytest:*)"
  ]
  prohibited_tools = [
    "Bash(rm:-rf:/*)"
  ]
}
```

**Staging Environment:**

```pcl
constraints {
  allowed_tools = [
    "Read", "Edit",
    "Bash(npm:install:*)",
    "Bash(npm:test:*)",
    "Bash(git:status)",
    "Bash(docker:ps:*)"
  ]
  prohibited_tools = [
    "Write",  // Approved deployments only
    "Bash(rm:*)",
    "Bash(kubectl:delete:*)"
  ]
}
```

**Production Environment:**

```pcl
constraints {
  allowed_tools = [
    "Read",
    "Bash(kubectl:get:*)",
    "Bash(kubectl:logs:*)",
    "Bash(kubectl:describe:*)"
  ]
  prohibited_tools = [
    "Write",
    "Edit",
    "Bash(kubectl:delete:*)",
    "Bash(kubectl:apply:*)",
    "Bash(terraform:*)"
  ]
}
```

### Permission Enforcement

```python
class PermissionEnforcer:
    def check_tool_permission(self, persona, tool, args):
        # Check explicit prohibitions first
        for prohibited in persona.prohibited_tools:
            if self.matches_pattern(prohibited, tool, args):
                raise PermissionError(f"Tool {tool} is prohibited")

        # Check allowed tools
        for allowed in persona.allowed_tools:
            if self.matches_pattern(allowed, tool, args):
                self.log_tool_usage(persona, tool, args)
                return True

        # Default deny
        raise PermissionError(f"Tool {tool} not allowed for persona")

    def matches_pattern(self, pattern, tool, args):
        # Pattern matching logic
        if pattern.startswith("!"):
            # Negation
            return not self.matches_pattern(pattern[1:], tool, args)

        if "*" in pattern:
            # Wildcard matching
            return self.wildcard_match(pattern, f"{tool}:{':'.join(args)}")

        # Exact match
        return pattern == f"{tool}:{':'.join(args)}"
```

## Audit and Monitoring

### The sealed audit log

What exists, and is applied: a hash-chained audit log the runtime writes
**before** each governed effect, sealed by `pcl audit seal` with the persona
signing keys and checked by `pcl audit verify`. A persona declares what it
needs journalled with the ARAL section
`audit: { auditability: { audit_level, record_tool_calls } }`:

| `audit_level` | Journalled                                                                                                                                                           |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"none"`      | nothing the persona asks for itself (the host's floor still applies)                                                                                                 |
| `"standard"`  | capability calls, access decisions, lock refusals, handovers, contract failures, approval decisions, gates, hooks, custom merges, commands, lifecycle, workflow ends |
| `"full"`      | every event but `error`, model calls and messages included — as digests                                                                                              |

An entry never carries a prompt, a response, a capability's arguments or
result, or a user id in clear (a user is a keyed pseudonym). When an entry
cannot be written, the effect does not happen. The full description — fail
closed, what the seal guarantees and what it does not, retention — is the
[audit log guide](guides/AUDIT-LOG.md).

The tiers below (standard / enhanced / full with file, API and input/output
logs) and the format that follows are **not** what PCL records: they describe
a design that was never built, and the format shows arguments and a user id in
clear, which the log refuses to hold. They are kept as the record of that
design, not as a specification.

### Audit Log Format (historical design, not implemented)

```json
{
  "timestamp": "2026-01-20T10:30:45.123Z",
  "persona_id": "fullstack-dev-001",
  "persona_version": "1.0.0",
  "user_id": "john.doe@company.com",
  "session_id": "sess-abc123",
  "event_type": "tool_invocation",
  "tool": "Bash",
  "args": ["git", "commit", "-m", "Add feature"],
  "outcome": "success",
  "exit_code": 0,
  "duration_ms": 234,
  "files_modified": ["src/app.ts", "src/utils.ts"],
  "risk_level": "medium",
  "governance_checks": {
    "permission_verified": true,
    "approval_status": "approved"
  },
  "metadata": {
    "git_branch": "feature/new-feature",
    "commit_hash": "abc123def456"
  }
}
```

### Real-Time Monitoring

```pcl
persona "MonitoredDev" {
  governance {
    monitoring {
      real_time = true
      stream_to = "kafka://monitoring-cluster:9092/persona-events"

      alerts = [
        {
          condition = "error_rate > 0.05"
          severity = "high"
          notify = ["oncall@company.com"]
        },
        {
          condition = "prohibited_tool_attempt"
          severity = "critical"
          notify = ["security@company.com"]
          action = "suspend_persona"
        },
        {
          condition = "pii_access"
          severity = "medium"
          notify = ["privacy@company.com"]
          log = "pii-access-log"
        }
      ]

      dashboards = [
        "grafana://personas/fullstack-dev",
        "datadog://personas/activity"
      ]
    }
  }
}
```

## Data Governance

### Data Classification

```pcl
persona "DataGovernedDev" {
  data_governance {
    classification_levels = [
      "public",
      "internal",
      "confidential",
      "pii",
      "sensitive",
      "restricted"
    ]

    access_controls = {
      "public" = "all"
      "internal" = "employees"
      "confidential" = "need_to_know"
      "pii" = "need_to_know_with_justification"
      "sensitive" = "dual_authorization"
      "restricted" = "security_clearance"
    }

    data_handling = {
      pii_masking = true
      encryption_at_rest = true
      encryption_in_transit = true
      data_retention_days = 90
      secure_deletion = true
    }
  }

  governance {
    track_data_access = true
    data_lineage = true
    data_access_log = "s3://governance/data-access/"
  }
}
```

### PII Handling

```pcl
persona "PIIAwareDev" {
  pii_handling {
    detect_pii = true
    pii_patterns = [
      "email",
      "phone",
      "ssn",
      "credit_card",
      "passport"
    ]

    actions = {
      log_access = true
      require_justification = true
      mask_in_logs = true
      encrypt_storage = true
    }
  }
}
```

## Separation of Duties

### SoD Principles

Prevent single persona from completing critical workflows:

```pcl
# Persona 1: Can develop and test
persona "Developer" {
  skills = [
    "stdlib/languages/python-expert",
    "stdlib/qa/pytest-expert"
  ]

  governance {
    can_deploy = false
    can_approve = false
  }
}

# Persona 2: Can review and approve
persona "Reviewer" {
  skills = [
    "stdlib/specialized/code-review-expert"
  ]

  governance {
    can_develop = false
    can_deploy = false
    can_approve = true
  }
}

# Persona 3: Can deploy (after approval)
persona "Deployer" {
  skills = [
    "stdlib/devops/kubernetes-expert",
    "stdlib/cloud/aws-expert"
  ]

  governance {
    can_develop = false
    can_approve = false
    can_deploy = true
    requires_approval_from = ["Reviewer"]
  }
}
```

### Dual Authorization

```pcl
persona "CriticalOpsPersona" {
  governance {
    dual_authorization = true
    authorizers = [
      "manager@company.com",
      "tech-lead@company.com"
    ]
    authorization_timeout = "2h"

    critical_operations = [
      "Bash(kubectl:delete:namespace:*)",
      "Bash(terraform:destroy:*)",
      "Bash(aws:ec2:terminate-instances:*)"
    ]
  }
}
```

## Implementation Guidelines

### Step 1: Define Governance Policy

```yaml
# governance-policy.yaml
organization: 'Acme Corp'
version: '1.0.0'

default_governance:
  risk_classification: 'medium'
  governance_level: 'high'
  audit_required: true

environments:
  development:
    risk_classification: 'low'
    governance_level: 'standard'
  staging:
    risk_classification: 'medium'
    governance_level: 'high'
  production:
    risk_classification: 'critical'
    governance_level: 'critical'
    dual_authorization: true
```

### Step 2: Implement Governance Checks

```python
from pcl.governance import GovernanceEngine

engine = GovernanceEngine.from_file("governance-policy.yaml")

def execute_persona_action(persona, action):
    # Pre-execution validation
    validation = engine.validate(persona, action)
    if not validation.passed:
        raise GovernanceError(validation.errors)

    # Check approvals
    if validation.requires_approval:
        if not approval_service.is_approved(action):
            raise ApprovalRequired(f"Action requires approval: {action}")

    # Execute with monitoring
    with engine.monitor(persona, action) as monitor:
        result = persona.execute(action)
        monitor.record_outcome(result)

    # Post-execution audit
    engine.audit_log.record(persona, action, result)

    return result
```

### Step 3: Configure Monitoring

```python
# monitoring-config.py
monitoring_config = {
    'audit_log': {
        'destination': 's3://audit-logs/personas/',
        'format': 'json',
        'retention_days': 365
    },
    'real_time_alerts': {
        'error_threshold': 0.05,
        'pii_access': True,
        'prohibited_tools': True
    },
    'dashboards': [
        'grafana://personas/overview',
        'datadog://personas/metrics'
    ]
}
```

## Next Steps

- Review [Skills Integration Guide](skills/SKILLS_INTEGRATION_GUIDE.md) for skill loading
- Read [Persona Building Guide](PERSONA_BUILDING_GUIDE.md) for composition patterns
- Study [Example Personas](../examples/personas/) for governance implementations

## Support

- Issues: <https://github.com/your-org/pcl/issues>
- Security: <security@your-org.com>
- Documentation: <https://pcl.dev/docs/governance>
