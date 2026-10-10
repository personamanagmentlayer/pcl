# Google Cloud Platform Model

Read this when a decision depends on _where_ a resource sits, _who_ may act on
it, or _which_ managed service fits the workload. The SKILL.md body covers the
day-to-day CLI and client code; this file covers the model underneath.

## Resource hierarchy

```
Organization            <- tied to a Cloud Identity / Workspace domain
└── Folder               <- optional, nestable, usually department or environment
    └── Project          <- the primary boundary: IAM, billing, quota, API enablement
        └── Resource     <- the VM, the bucket, the dataset
```

Consequences worth internalising:

- **IAM policies inherit downwards and are additive.** A role granted at the
  organization applies to every project under it, and a project-level policy
  cannot revoke it. Only an IAM **deny policy** or an **organization policy
  constraint** can subtract. So grant low, and audit the high grants.
- **The project is the real isolation unit.** APIs are enabled per project,
  quota is per project, billing rolls up per project, and deleting a project
  deletes everything in it (after a ~30 day recovery window). "One project per
  application per environment" is the default that scales; a single shared
  project is the structure teams regret.
- **Organization policy constraints are preventive controls**, not IAM: they
  forbid a _configuration_ regardless of permission - no external IP, no
  service account key creation, allowed regions, require OS Login. These are
  the highest-leverage guardrails on the platform.
- **Labels, not names, drive cost reporting.** Export billing to BigQuery and
  label consistently, or cost attribution is guesswork.

## Identity and access

Principals are users, groups, service accounts, and federated identities from a
workload identity pool. Roles come in three kinds:

- **Basic** (`roles/owner`, `roles/editor`, `roles/viewer`) - far too broad;
  `editor` can modify almost anything in the project. Treat their presence as a
  finding.
- **Predefined** (`roles/storage.objectViewer`,
  `roles/cloudsql.client`, …) - the working default. Compose several narrow
  ones instead of reaching for `editor`.
- **Custom** - when a predefined role is still too wide. They need maintenance
  as Google adds permissions, so use them deliberately.

Bindings can carry **conditions** (resource name prefix, request time), which
is how you scope a role to one bucket without creating a new project.

**Service account keys are the thing to eliminate.** The alternatives, in
order of preference:

1. **Attached service account** - a VM, Cloud Run service or Cloud Function
   runs _as_ a service account, and the metadata server mints short-lived
   tokens. No key material exists.
2. **Workload Identity Federation** - GitHub Actions, GitLab, AWS or any OIDC
   provider exchanges its own token for a short-lived Google credential. This
   is how CI should authenticate.
3. **Workload Identity for GKE** - a Kubernetes service account is bound to a
   Google service account, so pods get credentials without a mounted key.
4. **Impersonation** - a human or job with
   `roles/iam.serviceAccountTokenCreator` calls
   `--impersonate-service-account`, leaving an audit trail and no key.

```python
# Application Default Credentials: gcloud credentials locally, the attached
# service account in production. No key file in either case.
from google.cloud import storage

client = storage.Client()          # discovers ADC
bucket = client.bucket("my-bucket")
blob = bucket.blob("reports/latest.csv")
print(blob.download_as_text())
```

Block key creation org-wide with the
`iam.disableServiceAccountKeyCreation` constraint, and prefer Secret Manager
(with a per-secret IAM binding and automatic replication) over any secret in an
environment variable baked at build time.

## Networking primitives

- **VPC networks are global; subnets are regional.** One VPC can span every
  region, which removes most of the peering work other clouds need. Subnet
  ranges can be expanded in place.
- **Firewall rules are stateful, VPC-scoped and priority-ordered**, matched by
  network tags or by service account - the service-account form is stronger,
  because a tag can be added by anyone who can edit the instance. The implied
  rules are: deny all ingress, allow all egress; override egress explicitly if
  you need containment.
- **Cloud NAT** gives private instances outbound access with no external IP,
  which pairs with the org policy that forbids external IPs.
- **Private Google Access** lets a private subnet reach Google APIs;
  **Private Service Connect** goes further and gives a Google or third-party
  service an address inside your VPC.
- **Shared VPC** puts the network in a host project and lets service projects
  attach to its subnets - the standard way to centralise network control
  without centralising everything else.
- **Cloud Load Balancing** - the global external Application Load Balancer gets
  you one anycast IP worldwide with Cloud CDN and **Cloud Armor** (WAF, rate
  limiting, geo rules) in front; regional ALBs and the passthrough network load
  balancer cover the layer-4 and in-region cases.

## Managed services, and when each one fits

**Compute**

| Service                   | Fits when                                                                  | Watch for                                                                               |
| ------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Cloud Run                 | A container serving requests or events; scale to zero; per-request billing | Request-scoped CPU by default - background threads stall unless CPU is always allocated |
| GKE Autopilot             | You need Kubernetes semantics without managing nodes                       | Pod-level billing; some privileged workloads are disallowed                             |
| GKE Standard              | You need node-level control, GPUs, DaemonSets                              | You own node pools, upgrades and surge settings                                         |
| Cloud Functions (2nd gen) | A single event handler; runs on Cloud Run underneath                       | Same container cold-start considerations                                                |
| Compute Engine            | Licensing, kernel or lift-and-shift requirements                           | You own images and patching; use MIGs for health-checked autohealing                    |

**Data** - the choice is usually decided by the access pattern, not by size:

- **Cloud SQL** - managed PostgreSQL, MySQL, SQL Server. Regional HA, read
  replicas, and the Cloud SQL Auth Proxy or the connector library rather than
  an allow-listed IP.
- **AlloyDB** - PostgreSQL-compatible with a columnar engine for mixed
  analytical load.
- **Spanner** - horizontal scale with strong consistency and real SQL; the
  cost is design discipline around the primary key (avoid monotonic keys: they
  hotspot one split).
- **Firestore** - document store with real-time listeners and offline clients;
  queries must be served by an index, and the index set is the schema.
- **Bigtable** - wide-column, single-digit-millisecond, enormous throughput;
  one row key is the only index, so the row key design _is_ the data model.
- **BigQuery** - the analytics warehouse. Three habits decide the bill:
  **partition** tables (ingestion time or a date column) so queries prune,
  **cluster** on the high-cardinality filter columns, and never
  `SELECT *` on a wide table. Set `maximum_bytes_billed` on every job, and
  prefer scheduled queries or materialized views over repeated full scans.

**Messaging** - **Pub/Sub** for decoupled fan-out at scale (at-least-once by
default, exactly-once delivery available, ordering keys when you need it,
dead-letter topics for poison messages); **Cloud Tasks** for per-task rate
control and scheduled HTTP work; **Eventarc** for routing platform and
third-party events to Cloud Run.

**Storage** - Cloud Storage with a class per access pattern (Standard,
Nearline, Coldline, Archive) and a lifecycle rule that moves or deletes objects
automatically. Turn on uniform bucket-level access so object ACLs cannot
quietly make something public, and keep Public Access Prevention enforced.

## Infrastructure as code and deployment

Terraform with the `google` provider is the mainstream choice; the gcloud
commands in SKILL.md are for exploration and incident response, not for
building the estate. Keep state in a GCS backend with versioning enabled, and
one state per project per environment.

```hcl
resource "google_cloud_run_v2_service" "api" {
  name     = "api"
  location = var.region

  template {
    # Run as a dedicated service account, not the default compute one.
    service_account = google_service_account.api.email

    containers {
      image = "${var.region}-docker.pkg.dev/${var.project}/apps/api:${var.image_tag}"

      # The secret is mounted by reference; its value never enters the config.
      env {
        name = "DB_PASSWORD"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.db.secret_id
            version = "latest"
          }
        }
      }
      resources {
        limits = { cpu = "1", memory = "512Mi" }
      }
    }
    scaling {
      min_instance_count = 1
      max_instance_count = 20
    }
  }
}
```

## Observability and cost

- **Cloud Logging** receives platform and application logs; route them with
  **log sinks** to BigQuery for analysis, to Cloud Storage for retention, or to
  Pub/Sub for live processing, and set a retention policy on the `_Default`
  bucket rather than paying to keep everything.
- **Cloud Monitoring** holds metrics, uptime checks, dashboards and alerting
  policies; an alerting policy needs a notification channel or it alerts
  nobody. Define SLOs on the services that matter and alert on burn rate, not
  on raw CPU.
- **Cloud Trace / Profiler** are a few lines of instrumentation and answer
  "where did the latency go" far faster than logs.
- Cost: budgets with threshold alerts per billing account, committed use
  discounts for steady compute, Spot VMs for interruptible batch, and the
  BigQuery billing export as the source of truth.

## Resources

- Google Cloud documentation: https://cloud.google.com/docs
- Architecture Framework: https://cloud.google.com/architecture/framework
- IAM documentation and role reference: https://cloud.google.com/iam/docs
- Organization policy constraints: https://cloud.google.com/resource-manager/docs/organization-policy/org-policy-constraints
- gcloud CLI reference: https://cloud.google.com/sdk/gcloud/reference
- BigQuery best practices for cost and performance: https://cloud.google.com/bigquery/docs/best-practices-costs
- Release notes, all products: https://cloud.google.com/release-notes
- Site Reliability Engineering books: https://sre.google/books/
