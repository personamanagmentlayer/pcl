---
name: gcp-expert
version: 1.1.0
description: >-
  Expert-level Google Cloud Platform, services, and cloud architecture. Use when the user
  mentions Google Cloud, Cloud Functions, BigQuery, or Firestore.
category: cloud
license: Apache-2.0
tags: [gcp, google-cloud, cloud-functions, bigquery, firestore]
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(gcloud:*)
---

# Google Cloud Platform Expert

Expert guidance for Google Cloud Platform services and cloud-native architecture.

## Core Concepts

- Compute Engine, App Engine, Cloud Run
- Cloud Functions (serverless)
- Cloud Storage
- BigQuery (data warehouse)
- Firestore (NoSQL database)
- Pub/Sub (messaging)
- Google Kubernetes Engine (GKE)

## gcloud CLI

```bash
# Initialize
gcloud init

# Create Compute Engine instance
gcloud compute instances create my-instance \
  --zone=us-central1-a \
  --machine-type=e2-medium \
  --image-family=ubuntu-2004-lts \
  --image-project=ubuntu-os-cloud

# Deploy App Engine
gcloud app deploy

# Create Cloud Storage bucket
gsutil mb gs://my-bucket-name/

# Upload file
gsutil cp myfile.txt gs://my-bucket-name/
```

## Cloud Functions

```python
import functions_framework
from google.cloud import firestore

@functions_framework.http
def hello_http(request):
    request_json = request.get_json(silent=True)
    name = request_json.get('name') if request_json else 'World'

    return f'Hello {name}!'

@functions_framework.cloud_event
def hello_pubsub(cloud_event):
    import base64
    data = base64.b64decode(cloud_event.data["message"]["data"]).decode()
    print(f'Received: {data}')
```

## BigQuery

```python
from google.cloud import bigquery

client = bigquery.Client()

# Query
query = """
    SELECT name, COUNT(*) as count
    FROM `project.dataset.table`
    WHERE date >= '2024-01-01'
    GROUP BY name
    ORDER BY count DESC
    LIMIT 10
"""

query_job = client.query(query)
results = query_job.result()

for row in results:
    print(f"{row.name}: {row.count}")

# Load data
dataset_id = 'my_dataset'
table_id = 'my_table'
table_ref = client.dataset(dataset_id).table(table_id)

job_config = bigquery.LoadJobConfig(
    source_format=bigquery.SourceFormat.CSV,
    skip_leading_rows=1,
    autodetect=True
)

with open('data.csv', 'rb') as source_file:
    job = client.load_table_from_file(source_file, table_ref, job_config=job_config)

job.result()
```

## Firestore

```python
from google.cloud import firestore

db = firestore.Client()

# Create document
doc_ref = db.collection('users').document('user1')
doc_ref.set({
    'name': 'John Doe',
    'email': 'john@example.com',
    'age': 30
})

# Query
users_ref = db.collection('users')
query = users_ref.where('age', '>=', 18).limit(10)

for doc in query.stream():
    print(f'{doc.id} => {doc.to_dict()}')

# Real-time listener
def on_snapshot(doc_snapshot, changes, read_time):
    for doc in doc_snapshot:
        print(f'Received document: {doc.id}')

doc_ref.on_snapshot(on_snapshot)
```

## Pub/Sub

```python
from google.cloud import pubsub_v1

# Publisher
publisher = pubsub_v1.PublisherClient()
topic_path = publisher.topic_path('project-id', 'topic-name')

data = "Hello World".encode('utf-8')
future = publisher.publish(topic_path, data)
print(f'Published message ID: {future.result()}')

# Subscriber
subscriber = pubsub_v1.SubscriberClient()
subscription_path = subscriber.subscription_path('project-id', 'subscription-name')

def callback(message):
    print(f'Received: {message.data.decode("utf-8")}')
    message.ack()

streaming_pull_future = subscriber.subscribe(subscription_path, callback=callback)
```

## Best Practices

- Use service accounts
- Implement IAM properly
- Use Cloud Storage lifecycle policies
- Monitor with Cloud Monitoring
- Use managed services
- Implement auto-scaling
- Optimize BigQuery costs

## Anti-Patterns

- **Service account keys in files, secrets or CI variables.** A downloaded key
  is a permanent credential. Attach a service account to the workload (Compute
  Engine, Cloud Run, Cloud Functions), use **Workload Identity** for GKE pods
  and **Workload Identity Federation** for GitHub Actions or any OIDC provider,
  and impersonate (`--impersonate-service-account`) for ad-hoc human access.
  Block key creation org-wide with the
  `iam.disableServiceAccountKeyCreation` constraint.
- **`roles/editor` as the default grant.** Basic roles cover thousands of
  permissions across every service, and IAM is additive - a project-level
  policy cannot take back an organization-level grant. Compose predefined
  roles, add IAM conditions to scope a binding to one resource, and reserve
  custom roles for the cases where even a predefined role is too wide.
- **Everything in one project.** The project is the isolation, quota, billing
  and deletion boundary. One project per application per environment keeps a
  mistake in staging out of production; a single shared project means every
  IAM grant is effectively global.
- **No organization policy constraints.** IAM says who _may_; org policy says
  what is _possible_. The high-leverage ones: no external IPs, no service
  account keys, allowed regions, uniform bucket-level access, require OS Login.
  Set them once and a whole class of mistake stops happening.
- **Buckets made public by an object ACL.** Enable **uniform bucket-level
  access** and keep **Public Access Prevention** enforced; serve public content
  through a load balancer with Cloud CDN, and hand out signed URLs for
  per-user objects.
- **No lifecycle rules on Cloud Storage.** Storage you never transition or
  expire only grows. Add rules that move objects to Nearline/Coldline/Archive
  and delete what has aged out, including incomplete multipart uploads.
- **`SELECT *` in BigQuery, on an unpartitioned table.** You are billed for
  bytes scanned, and a wide full scan costs hundreds of times a pruned one.
  Partition on the date column, cluster on the high-cardinality filters, select
  the columns you need, and set `maximum_bytes_billed` on every job so a
  mistake fails instead of invoicing.
- **A monotonic primary key in Spanner or a monotonic row key in Bigtable.**
  Sequential keys concentrate every write on one split or tablet. Use a UUID,
  a hashed prefix, or a field order that spreads writes while keeping the reads
  you need contiguous.
- **A single zone for anything that matters.** Zonal resources die with their
  zone. Use regional managed instance groups, regional Cloud SQL HA, multi-zone
  GKE node pools, and the global external Application Load Balancer with Cloud
  Armor in front of it.
- **Alerting policies with no notification channel, and no SLOs.** An alert
  that reaches nobody protects nothing. Attach channels, define SLOs on the
  services users touch, and alert on error-budget burn rate rather than on raw
  CPU.
- **No budget or quota awareness.** Set budgets with threshold alerts per
  billing account, export billing to BigQuery for real attribution, and use
  committed use discounts and Spot VMs where the workload tolerates them.

## Reference Documentation

Detailed material lives alongside this skill and is read on demand:

- [Google Cloud Platform Model](references/PLATFORM_MODEL.md) - the resource
  hierarchy and how IAM inherits through it, identity without keys, VPC and
  firewall primitives, which managed compute and data service fits which
  access pattern, Terraform, observability and cost controls.

## Resources

- Google Cloud documentation: https://cloud.google.com/docs
- Architecture Framework: https://cloud.google.com/architecture/framework
- IAM documentation and role reference: https://cloud.google.com/iam/docs
- Organization policy constraints: https://cloud.google.com/resource-manager/docs/organization-policy/org-policy-constraints
- gcloud CLI reference: https://cloud.google.com/sdk/gcloud/reference
- BigQuery cost and performance best practices: https://cloud.google.com/bigquery/docs/best-practices-costs
- Release notes, all products: https://cloud.google.com/release-notes
