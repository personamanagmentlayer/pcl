# Azure Platform Model

Read this when a decision depends on _where_ a resource sits, _who_ may act on
it, or _which_ managed service fits the workload. The SKILL.md body covers the
day-to-day CLI and code; this file covers the model those commands operate on.

## Resource hierarchy

Azure nests four scopes, and almost every governance feature attaches to one of
them:

```
Management group (tenant root)
└── Management group (e.g. "corp", "sandbox")
    └── Subscription            <- billing, quota and policy boundary
        └── Resource group      <- lifecycle and deletion boundary
            └── Resource        <- the VM, the database, the storage account
```

What follows from the shape:

- **RBAC assignments and Azure Policy inherit downwards.** A `Reader`
  assignment at a management group is a `Reader` on every subscription under
  it. There is no deny-by-default at a lower scope that can take it back -
  only an explicit deny assignment, which is rare and blunt. Grant at the
  narrowest scope that works.
- **A subscription is the quota unit.** Core counts, public IP counts and
  per-service limits apply per subscription per region, so "we ran out of
  quota" is usually an argument for a new subscription rather than a support
  ticket.
- **A resource group is a deletion boundary.** Deleting it deletes everything
  inside, which makes it the right unit for "one application, one environment"
  and the wrong unit for "everything in Western Europe".
- **A resource group has a region, but its contents need not.** The region
  stores the group's metadata only. Resources inside can live anywhere, which
  is why a group's region matters mainly for metadata residency.

Naming and tagging are not cosmetic here: cost reporting, policy targeting and
automation all key off them. Enforce the tags you depend on with Azure Policy
in `deny` mode rather than hoping.

## Identity

Microsoft Entra ID (the former Azure AD) holds the directory; Azure RBAC holds
the authorisation to Azure resources. They are two systems and confusing them
is the usual cause of "I am an admin but access is denied".

- **Entra roles** (Global Administrator, User Administrator, Application
  Administrator) govern the _directory_: users, groups, app registrations,
  consent.
- **Azure RBAC roles** (Owner, Contributor, Reader, plus hundreds of
  service-specific built-ins) govern _resources_. `Contributor` can create and
  delete a key vault but cannot grant anyone access to it - that is
  `User Access Administrator` or `Owner`.
- **Data plane is separate again.** Being `Owner` on a storage account does
  not by itself let you read a blob: that needs a data role such as
  `Storage Blob Data Reader`, or the account key. The same split exists for
  Key Vault (RBAC data roles, or the legacy access policies) and for Cosmos DB.

For workload identity, the ladder from worst to best:

1. A client secret or certificate in configuration - avoid; it expires and it
   leaks.
2. A service principal with a certificate in Key Vault - acceptable for
   non-Azure callers.
3. **A managed identity** - no credential at all. System-assigned identities
   live and die with the resource; user-assigned identities are standalone and
   can be shared by a scale set or several apps, which makes the RBAC
   assignment survive a redeploy.
4. **Workload identity federation** for CI and for Kubernetes: the pipeline or
   pod presents its own OIDC token and Entra exchanges it, so no secret exists
   to rotate.

```python
# One credential chain covers local development (az login) and production
# (managed identity) with no code change and no secret in configuration.
from azure.identity import DefaultAzureCredential
from azure.keyvault.secrets import SecretClient

credential = DefaultAzureCredential()
secrets = SecretClient(
    vault_url="https://my-vault.vault.azure.net/",
    credential=credential,
)
connection_string = secrets.get_secret("db-connection-string").value
```

Use Privileged Identity Management to make standing admin access temporary:
an eligible assignment that must be activated, with justification and an
expiry, removes the permanent Owner that audits always find.

## Networking primitives

- **Virtual network (VNet)** - a regional address space, divided into
  **subnets**. A VNet does not span regions; connect regions with peering.
- **Network security group (NSG)** - stateful allow/deny rules evaluated by
  priority, attached to a subnet or a NIC. Rules can reference an
  **application security group** (a tag for a set of NICs) or a **service tag**
  (`Storage`, `AzureMonitor`, `Internet`), which is how you avoid maintaining
  Microsoft's IP ranges by hand.
- **Route table (UDR)** - overrides system routing, typically a `0.0.0.0/0`
  route to an Azure Firewall or NVA so egress is inspected.
- **Private Endpoint vs Service Endpoint** - both keep traffic to a PaaS
  service off the public internet, but they differ in kind. A service endpoint
  keeps the service's _public_ address and restricts it to your subnet; a
  private endpoint gives the service a _private IP inside your VNet_ and needs
  a private DNS zone so the service's hostname resolves to it. Private
  endpoints are the default choice, and the DNS zone is the step people forget.
- **Peering** - non-transitive. A hub-and-spoke topology therefore needs either
  UDRs through a hub firewall or Virtual WAN; two spokes do not talk just
  because both peer with the hub.
- **Load balancing** - `Load Balancer` is layer 4 and regional;
  `Application Gateway` is layer 7, regional, and carries the WAF;
  `Front Door` is layer 7 and global, with WAF and caching at the edge. Pick by
  layer and scope, and do not stack all three without a reason.

## Managed services, and when each one fits

**Compute**

| Service        | Fits when                                                    | Watch for                                                           |
| -------------- | ------------------------------------------------------------ | ------------------------------------------------------------------- |
| App Service    | A web app or API, platform-managed OS, slots for blue/green  | Scale unit is the plan, shared by every app on it                   |
| Container Apps | Containers with scale-to-zero, KEDA-driven scaling, Dapr     | Less control than AKS; no DaemonSet-style access                    |
| AKS            | You need Kubernetes itself - operators, CRDs, a service mesh | You now own upgrades, node pools and the cluster's security posture |
| Functions      | Event-driven, short work, per-execution billing              | Cold start on Consumption; the Premium plan buys warm instances     |
| VM / Scale Set | Lift-and-shift, licensing or kernel requirements             | You own patching, images and availability design                    |

**Data**

- **Azure SQL Database** - managed SQL Server engine. Pick DTU for simplicity
  or vCore for predictability; Hyperscale for large or fast-growing databases;
  Managed Instance when you need SQL Agent, cross-database queries or CLR.
- **Azure Database for PostgreSQL / MySQL Flexible Server** - the open-source
  engines with zone-redundant HA and a maintenance window you control.
- **Cosmos DB** - globally distributed, multi-model. The two decisions that
  determine whether it works are the **partition key** (high cardinality, even
  write distribution, and present in your hottest query so it can be a
  single-partition read) and the **consistency level** (Session by default;
  Strong costs latency and restricts multi-region writes). It is billed in
  Request Units: provisioned throughput wastes money on a spiky workload,
  serverless caps out, autoscale sits between.
- **Storage account** - Blob, File, Queue and Table behind one resource.
  Choose the redundancy explicitly (LRS, ZRS, GRS, GZRS: zone-redundant is the
  one that survives a datacentre), set an access tier with a lifecycle rule to
  move cold data down, and turn on soft delete and versioning for anything you
  would miss.

**Messaging** - four services that are not interchangeable: **Storage Queue**
for simple work items; **Service Bus** for ordered sessions, transactions,
dead-letter queues and topics; **Event Hubs** for high-throughput telemetry
streams with partitions and consumer groups (and a Kafka-protocol endpoint);
**Event Grid** for reactive notifications about resource and custom events.

**Secrets and configuration** - Key Vault for secrets, keys and certificates
(with RBAC data roles, purge protection and soft delete on); App
Configuration for feature flags and non-secret settings, referencing Key Vault
for the secret ones.

## Infrastructure as code

Prefer Bicep to raw ARM JSON: it compiles to the same template, so nothing is
lost, and it is readable.

```bicep
param location string = resourceGroup().location
param appName string

resource plan 'Microsoft.Web/serverfarms@2023-01-01' = {
  name: '${appName}-plan'
  location: location
  sku: { name: 'P1v3', tier: 'PremiumV3' }
}

resource site 'Microsoft.Web/sites@2023-01-01' = {
  name: appName
  location: location
  // A system-assigned identity means no credential is stored anywhere.
  identity: { type: 'SystemAssigned' }
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    siteConfig: {
      minTlsVersion: '1.2'
      ftpsState: 'Disabled'
      appSettings: [
        // Key Vault reference: the app setting holds a pointer, not a secret.
        {
          name: 'DB_CONNECTION'
          value: '@Microsoft.KeyVault(SecretUri=${dbSecretUri})'
        }
      ]
    }
  }
}

param dbSecretUri string
output principalId string = site.identity.principalId
```

Deploy with `az deployment group create --template-file main.bicep`, and run
`--what-if` first - it is Azure's plan step and it is the only way to see a
replacement coming.

## Observability and cost

- Every resource needs a **diagnostic setting** to send its platform logs and
  metrics somewhere; without one, the data is simply not retained. Point them
  at a Log Analytics workspace and query with KQL.
- Metric alerts and log alerts must have an **action group** attached, or they
  fire into nothing.
- Cost: budgets with alerts at the subscription, Azure Advisor for
  right-sizing, reservations or savings plans for steady-state compute, and
  auto-shutdown on non-production VMs. Cost analysis is only as good as your
  tags, which is the practical reason to enforce them with policy.

## Resources

- Azure documentation: https://learn.microsoft.com/azure/
- Azure Well-Architected Framework: https://learn.microsoft.com/azure/well-architected/
- Cloud Adoption Framework, landing zones: https://learn.microsoft.com/azure/cloud-adoption-framework/
- Azure RBAC built-in roles: https://learn.microsoft.com/azure/role-based-access-control/built-in-roles
- Bicep language reference: https://learn.microsoft.com/azure/azure-resource-manager/bicep/
- Azure CLI reference: https://learn.microsoft.com/cli/azure/
- Architecture centre, reference architectures: https://learn.microsoft.com/azure/architecture/
- Service updates and release notes: https://azure.microsoft.com/updates/
