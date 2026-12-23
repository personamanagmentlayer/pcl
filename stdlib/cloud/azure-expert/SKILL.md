---
name: azure-expert
version: 1.1.0
description: >-
  Expert-level Microsoft Azure cloud platform, services, and architecture. Use when the
  user mentions cloud, Microsoft platforms, Azure Functions, or Cosmos DB.
category: cloud
license: Apache-2.0
tags: [azure, cloud, microsoft, azure-functions, cosmos-db]
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(az:*)
---

# Microsoft Azure Expert

Expert guidance for Microsoft Azure cloud platform, services, and cloud-native architecture.

## Core Concepts

- Azure Resource Manager (ARM)
- Virtual Machines and App Services
- Azure Functions (serverless)
- Azure Storage (Blob, Queue, Table)
- Azure SQL Database
- Cosmos DB
- Azure Kubernetes Service (AKS)
- Azure Active Directory

## Azure CLI

```bash
# Login
az login

# Create resource group
az group create --name myResourceGroup --location eastus

# Create VM
az vm create \
  --resource-group myResourceGroup \
  --name myVM \
  --image UbuntuLTS \
  --admin-username azureuser \
  --generate-ssh-keys

# Create App Service
az webapp create \
  --resource-group myResourceGroup \
  --plan myAppServicePlan \
  --name myWebApp \
  --runtime "NODE|14-lts"

# Create storage account
az storage account create \
  --name mystorageaccount \
  --resource-group myResourceGroup \
  --location eastus \
  --sku Standard_LRS
```

## Azure Functions

```python
import azure.functions as func
import logging

app = func.FunctionApp()

@app.function_name(name="HttpTrigger")
@app.route(route="hello")
def main(req: func.HttpRequest) -> func.HttpResponse:
    logging.info('Python HTTP trigger function processed a request.')

    name = req.params.get('name')
    if not name:
        try:
            req_body = req.get_json()
            name = req_body.get('name')
        except ValueError:
            pass

    if name:
        return func.HttpResponse(f"Hello, {name}!")
    else:
        return func.HttpResponse(
            "Please pass a name",
            status_code=400
        )

@app.function_name(name="QueueTrigger")
@app.queue_trigger(arg_name="msg", queue_name="myqueue",
                   connection="AzureWebJobsStorage")
def queue_trigger(msg: func.QueueMessage):
    logging.info(f'Python queue trigger function processed: {msg.get_body().decode("utf-8")}')
```

## Cosmos DB

```python
import os

from azure.cosmos import CosmosClient, PartitionKey
from azure.identity import DefaultAzureCredential

endpoint = os.environ["COSMOS_ENDPOINT"]

# Entra ID auth: no account key exists to leak or rotate. The identity needs a
# Cosmos DB data-plane role assignment (e.g. Built-in Data Contributor).
client = CosmosClient(endpoint, credential=DefaultAzureCredential())
database = client.create_database_if_not_exists(id="myDatabase")
container = database.create_container_if_not_exists(
    id="myContainer",
    partition_key=PartitionKey(path="/userId")
)

# Create item
item = {
    "id": "1",
    "userId": "user123",
    "name": "John Doe"
}
container.create_item(body=item)

# Query items
query = "SELECT * FROM c WHERE c.userId = @userId"
items = container.query_items(
    query=query,
    parameters=[{"name": "@userId", "value": "user123"}],
    enable_cross_partition_query=True
)

for item in items:
    print(item)
```

## ARM Templates

```json
{
  "$schema": "https://schema.management.azure.com/schemas/2019-04-01/deploymentTemplate.json#",
  "contentVersion": "1.0.0.0",
  "resources": [
    {
      "type": "Microsoft.Web/sites",
      "apiVersion": "2021-02-01",
      "name": "[parameters('webAppName')]",
      "location": "[parameters('location')]",
      "properties": {
        "serverFarmId": "[resourceId('Microsoft.Web/serverfarms', parameters('appServicePlanName'))]"
      }
    }
  ]
}
```

## Best Practices

- Use managed identities
- Implement Azure Key Vault
- Tag resources properly
- Use ARM templates or Bicep
- Monitor with Azure Monitor
- Implement auto-scaling
- Use availability zones

## Anti-Patterns

- **A client secret or connection string in app settings.** It expires, it
  leaks, and nobody rotates it. Give the resource a **managed identity** and
  grant that identity an RBAC role; where a secret is unavoidable, store it in
  Key Vault and reference it from the app setting
  (`@Microsoft.KeyVault(SecretUri=...)`) so the value never sits in
  configuration. For CI, use workload identity federation instead of a
  service-principal secret.
- **`Contributor` or `Owner` at the subscription for everyday work.** RBAC
  inherits downwards and nothing at a lower scope takes it back. Assign the
  narrowest built-in role at the narrowest scope, and make admin access
  temporary with Privileged Identity Management rather than standing.
- **Untagged resources.** Cost analysis, policy targeting and automation all
  key off tags, so a missing tag is unattributable spend. Enforce the tags you
  depend on with Azure Policy in `deny` mode, and inherit them from the
  resource group where that is appropriate.
- **A single region with no zone redundancy.** Choose a region with
  availability zones, deploy zone-redundant SKUs (zone-redundant App Service
  plans, ZRS/GZRS storage, zone-redundant HA on Flexible Server), and front
  multi-region deployments with Front Door or Traffic Manager. "Multi-region"
  without a tested failover is a diagram, not a capability.
- **Backups assumed rather than configured and restored.** Enable the
  service's own backup (Azure Backup, SQL long-term retention, blob soft delete
  and versioning), turn on Key Vault soft delete and purge protection, and
  restore on a schedule - an untested backup is a hypothesis.
- **A PaaS service left on its public endpoint.** Put a **private endpoint**
  into the VNet and create the matching private DNS zone, or the hostname still
  resolves to the public address and the endpoint does nothing. Disable public
  network access on the resource once the private path works.
- **Raw ARM JSON written by hand, applied without a preview.** Write Bicep and
  run `az deployment group create --what-if` first: it is the plan step, and
  the only way to see a resource replacement coming.
- **No diagnostic settings.** Platform logs and metrics are not retained unless
  a diagnostic setting routes them to a Log Analytics workspace, and an alert
  rule with no action group notifies nobody. Configure both, and alert on
  user-visible symptoms rather than only on CPU.
- **Cosmos DB with a partition key chosen for convenience.** A low-cardinality
  or monotonic key creates a hot partition and a hard 20 GB-per-logical-
  partition ceiling. Pick a high-cardinality key that appears in the hottest
  query, and set the consistency level deliberately instead of leaving Strong
  on out of caution.
- **Ignoring the pricing model until the invoice.** Set budgets with alerts,
  buy reservations or savings plans for steady-state compute, auto-shutdown
  non-production VMs, and lifecycle-tier cold blob data.

## Reference Documentation

Detailed material lives alongside this skill and is read on demand:

- [Azure Platform Model](references/PLATFORM_MODEL.md) - resource hierarchy and
  governance scopes, Entra ID versus Azure RBAC versus data-plane roles,
  networking primitives, the managed services most used and when each fits,
  Bicep, observability and cost controls.

## Resources

- Azure documentation: https://learn.microsoft.com/azure/
- Azure Well-Architected Framework: https://learn.microsoft.com/azure/well-architected/
- Cloud Adoption Framework and landing zones: https://learn.microsoft.com/azure/cloud-adoption-framework/
- Azure RBAC built-in roles: https://learn.microsoft.com/azure/role-based-access-control/built-in-roles
- Bicep language reference: https://learn.microsoft.com/azure/azure-resource-manager/bicep/
- Azure CLI reference: https://learn.microsoft.com/cli/azure/
- Architecture centre: https://learn.microsoft.com/azure/architecture/
- Service updates and release notes: https://azure.microsoft.com/updates/
