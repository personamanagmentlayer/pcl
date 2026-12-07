# Icons — cloud providers, services, apps, network

_Read when a diagram needs vendor or technology icons (AWS, Azure, Google Cloud, Kubernetes,
Cisco/network, product logos), when choosing an icon set for a tool, or when an icon name has to be
found rather than guessed._

Icons are a second channel, never the first: every iconified element still carries its name and its
type in text (D3, D6). An icon nobody can name is decoration; a label nobody can read is a defect.

## 1. The three rules that decide everything

1. **Never guess an icon name.** Every tool fails differently on a wrong name: draw.io draws an empty
   square, Mermaid draws a question mark or fails, D2 shows a broken image, LikeC4 refuses to build.
   Search, then reference. `scripts/archdiagram.py validate` rejects unknown icon references and
   prints the closest matches.
2. **One icon family per provider, unmodified.** Vendor terms forbid altering official artwork (§3).
   Never recolour, crop, flip, rotate or distort AWS, Azure, Google Cloud or Cisco icons. Recolour
   only permissively licensed glyph sets (Carbon, MDI), and never to mean something colour alone
   carries (D6).
3. **Every icon used is in the legend (D5).** The generator adds one legend row per distinct icon,
   and the C4 notation guidance asks for the same: icons in a deployment diagram belong in the key
   (https://c4model.com/diagrams/deployment).

## 2. What ships with this skill

| File | What it is | How it was built |
|---|---|---|
| `assets/icons/catalog.json` | 217 canonical icons (`aws/…`, `azure/…`, `gcp/…`, `k8s/…`, `net/…`, `tech/…`) mapped to draw.io style, Iconify id (Mermaid), LikeC4 icon, Structurizr theme tag, SVG source | Every mapping checked at build time against the real source; a missing name aborted the build |
| `assets/icons/drawio-shapes.json.gz` | 8,619 draw.io shapes from 35 libraries with the exact style draw.io inserts | Indexed by executing draw.io 32.5.5's own sidebar code (`Sidebar-*.js`, jgraph/drawio `dev`, 2026-10-17) |
| `scripts/icons.py` | search / show / style / svg / fetch / verify / list | stdlib only; SVGs cached in `~/.cache/archdiagram-icons` |

```bash
python3 scripts/icons.py search lambda                 # catalog first, then the 8,619 draw.io shapes
python3 scripts/icons.py search firewall --lib Cisco19  # restrict to one draw.io library
python3 scripts/icons.py show aws/lambda               # every tool mapping of one icon
python3 scripts/icons.py style gcp/cloud-run           # the draw.io style string
python3 scripts/icons.py svg azure/key-vault -o kv.svg # the SVG (fetched once, then cached)
python3 scripts/icons.py fetch --all                   # fill the cache for offline renders (206 SVGs)
python3 scripts/icons.py verify [--offline]            # re-check catalog names against the packs
```

Icon references accepted in a model's `icon` (and `badges`) field:

| Form | Example | Use |
|---|---|---|
| canonical id | `aws/lambda`, `azure/nsg`, `k8s/pod`, `net/firewall`, `tech/postgresql` | default — portable to every tool |
| `drawio:<Library>:<Title>` | `drawio:Cisco19:Router with Firewall` | any of the 8,619 indexed shapes (draw.io only) |
| `drawio:<style>` | `drawio:shape=mxgraph.aws4.resourceIcon;resIcon=mxgraph.aws4.glue;` | literal style, escape hatch |
| `iconify:<prefix>:<name>` | `iconify:logos:go`, `iconify:carbon:vlan` | any Iconify icon (Mermaid, SVG tools) |
| URL | `https://…/icon.svg` | D2, Excalidraw, tldraw |

### Catalogue coverage

| Provider | Count | Includes |
|---|---|---|
| AWS | 59 | 39 services (Lambda, EC2, ECS, EKS, Fargate, S3, RDS, Aurora, DynamoDB, ElastiCache, API Gateway, SQS, SNS, EventBridge, Step Functions, CloudWatch, CloudFront, Route 53, VPC, Transit Gateway, Direct Connect, Site-to-Site VPN, ELB, Kinesis, MSK, Cognito, IAM, KMS, Secrets Manager, WAF, Shield, Bedrock, SageMaker AI, Kendra, Amplify, OpenSearch, Glue, Athena, Redshift), 5 network primitives (ALB, NLB, internet gateway, NAT gateway, VPC endpoints), general (users, user, client, internet, server) and 10 **official containers**: AWS Cloud, Region, VPC, private subnet, public subnet, Availability Zone, security group, Auto Scaling group, account, corporate data centre |
| Azure | 38 | Functions, App Service, AKS, VM, SQL Database, Cosmos DB, PostgreSQL, Redis, Storage, Service Bus, Event Hubs, API Management, Front Door, Key Vault, VNet, subnet, NSG, Firewall, VPN/ER gateway, ExpressRoute, Private Endpoint, Application Gateway, Load Balancer, Bastion, NAT, route table, public IP, DNS zone, Virtual WAN, Container Apps env, Entra ID, managed identity, Monitor, Log Analytics, App Insights, Azure OpenAI, resource group, subscription |
| Google Cloud | 26 | Cloud Run, GKE, Cloud SQL, BigQuery, Pub/Sub, Cloud Storage, Cloud Functions, Compute Engine, Load Balancing, Vertex AI (AI Platform), Logging, Monitoring, Firestore, Spanner, Memorystore, Cloud Armor, Cloud CDN, VPC, Cloud NAT, Cloud VPN, Interconnect, Cloud DNS, Apigee, Artifact Registry, Cloud Build, IAM |
| Kubernetes | 21 | pod, deploy, svc, ing, ns, node, sts, ds, job, cronjob, hpa, cm, secret, pv, pvc, netpol, sa, crd, control-plane, etcd, api |
| Network | 20 | router, L2/L3 switch, firewall, load balancer, VPN, WAF, WLC, storage, database, server, workstation, laptop, user, wireless AP, cloud, DNS, gateway, VLAN, proxy |
| Tech logos | 53 | PostgreSQL, MySQL, MongoDB, Redis, Elasticsearch, Kafka, RabbitMQ, NATS, Kubernetes, Docker, NGINX, Traefik, Envoy, Kong, Terraform, Helm, Argo, GitHub(+Actions), GitLab, Grafana, Prometheus, Datadog, Vault, Consul, Linkerd, Cloudflare, Auth0, Stripe, OpenAI, Anthropic, Claude, LangChain, Airflow, Spark, Databricks, Snowflake, Supabase, Vercel, React, Node.js, Python, Java, Go, .NET, Rust, TypeScript, Spring, Oracle, IBM, AWS/Azure/Google Cloud wordmarks |

Anything else: `icons.py search`, then reference it as `drawio:<Library>:<Title>` or `iconify:…`.
The draw.io index also holds Alibaba Cloud (620 shapes), IBM / IBM Cloud, Office, Citrix, Veeam,
Salesforce, SAP-adjacent Dynamics 365, OpenStack, rack equipment, ArchiMate 3/4, BPMN 2, EIP, ER,
UML 2.5, SysML, DFD and Threat Modeling stencils.

## 3. Official icon sets — versions and terms (verified 2026-10-18)

| Set | Current release | Terms that matter | Source |
|---|---|---|---|
| **AWS Architecture Icons** | Q3 2026 package dated 31 Jul 2026; quarterly releases (end Jan, Apr, Jul — no Q4) | "We allow customers and partners to use these toolkits and assets to create architecture diagrams"; check you use up-to-date icons. awslabs redistributes the icons under **CC-BY-ND 2.0** (no derivatives) | https://aws.amazon.com/architecture/icons/ · awslabs/aws-icons-for-plantuml README |
| **Azure Architecture Icons** | `Azure_Public_Service_Icons_V24.zip`, last update July 2026 (Foundry icons) | Use "in architectural diagrams, training materials, or documentation" only. Don't crop, flip, rotate, distort; don't use Microsoft icons for your own product; put the product name near the icon | https://learn.microsoft.com/azure/architecture/icons/ |
| **Google Cloud icons** | Iconography updated early 2025; 4-colour core product icons, 2-colour category icons; legacy icons "should not be used as of 2026" | No icon-specific terms on the page | https://cloud.google.com/icons |
| **Kubernetes icons** | kubernetes/community `icons/` (labeled + unlabeled SVG/PNG) | Apache-2.0 or CC-BY-4.0; logo is a Linux Foundation trademark | github.com/kubernetes/community/tree/master/icons |
| **Cisco topology icons** | Brand-center set (Visio, PPT, EPS) | "You may use them freely, but you may not alter them" | cisco.com brand center, network topology icons |
| **Oracle OCI** | OCI Architecture Diagram Toolkit (PowerPoint, draw.io library, Visio) — no draw.io built-in library | Load Oracle's draw.io library as a custom library (`clibs=`) | docs.oracle.com … graphicsfordiagrams.htm |
| **IBM Cloud** | github.com/IBM-Cloud/architecture-icons (drawio/ppt/svg); draw.io libraries `ibm`, `ibm_cloud` built in | "for external customers and business partners" | ibm.com/think/architectures/diagram-tools |
| **Iconify logos** | `@iconify-json/logos` 1.2.16 (2,227 entries, 64 `aws-*` logos) | CC0-1.0; logos remain trademarks of their owners | npm |
| **Simple Icons** | `@iconify-json/simple-icons` 1.2.100 (simple-icons 16.35.0) | CC0 "doesn't mean… all icons… are also CC0"; follow each brand's guidelines | simple-icons DISCLAIMER.md |
| **Carbon / MDI** | `@iconify-json/carbon` 1.2.28, `@iconify-json/mdi` 1.2.3 | Apache-2.0 — the generic network glyphs (router, switch-layer-2/3, firewall, vlan, vpn, gateway) | npm |

Rules that follow:

- `logos:aws-*` are simplified brand logos, **not** the AWS Architecture Icons. For an AWS architecture
  diagram outside draw.io, use the awslabs pack (`aws:` prefix, 871 icons, v23.1) — it is what the
  catalogue's AWS SVGs come from.
- `logos:` has **no** Azure service icons, no GKE/BigQuery/Pub/Sub and no AWS network primitives
  (IGW, NAT, subnet). The catalogue fills those from draw.io's Azure2 SVGs, draw.io's GCPIcons inline
  SVG data, and the awslabs pack.
- AWS group colours differ between draw.io's library and awslabs v23.1 (AZ, security group, ASG,
  account). Pick one source per diagram; the catalogue uses draw.io's (what the editor itself draws).

## 4. Per-tool integration (what the generator emits)

| Tool | How icons get in | Generator behaviour | Limits |
|---|---|---|---|
| **draw.io** | style strings: `shape=mxgraph.aws4.resourceIcon;resIcon=mxgraph.aws4.<name>`, `image=img/lib/azure2/<path>.svg`, GCP inline `image=data:image/svg+xml,<base64>`, `shape=mxgraph.kubernetes.icon2;prIcon=<name>`, `shape=mxgraph.cisco19.rect;prIcon=<name>` | **icon + label below** (vendor convention); official AWS containers as real `mxgraph.aws4.group` cells; `badges` drawn as small icons pinned to a group's top-right (NSG/SG); legend row per icon | stencils load on demand — no `?libs=` needed for the file to render |
| **Mermaid flowchart** | `id@{ icon: "aws:lambda", form: "square", label: "…", pos: "b" }` (Mermaid ≥ 11.3) | only with `render --mermaid-icons`; default stays plain boxes | packs must be registered: `mmdc --iconPacks @iconify-json/logos`, `--iconPacksNamesAndUrls aws#<url>`, or `mermaid.registerIconPacks()`. **GitHub/GitLab cannot register packs** — icons do not render there |
| **Mermaid architecture-beta** | `service id(aws:lambda)[Label]` | uses the Iconify id when the catalogue has one, else the built-ins `cloud database disk internet server` | same pack registration constraint; no edge labels |
| **D2** | `icon: <url or path>` | writes the SVGs to `<out>/icons/` and references them relatively (works offline, no hotlinking) | — |
| **Excalidraw** | `image` element + `files[fileId].dataURL` | embeds the SVG as a data URL; arrows bind to the image; label as grouped text below | file size grows ~2–10 KB per distinct icon |
| **tldraw** | `asset` record (`type: image`, `props.src` data URL) + `image` shape | embeds; arrows bind to the image shape; label as a text shape below; `altText` set | colours of the rest of the diagram stay tldraw's enum |
| **LikeC4** | `icon aws:lambda` / `azure:` / `gcp:` / `tech:` (bundled, 5,000+) | emitted when the catalogue maps one | non-bootstrap icons set the element's technology automatically |
| **Structurizr** | element tag = theme tag (`Amazon Web Services - Lambda`), `themes <url>` | tags + `themes` lines for every provider used | static.structurizr.com themes; cloud service shut down 2026-09-30, themes are static files |
| **C4-PlantUML / PlantUML** | `!include <awslib/…>` or awslabs `AWSPuml` macros, `$sprite=` | not emitted (C4 output stays icon-free) | stdlib `awslib` is release 14 (2022); pin awslabs `v23.1` for current icons |
| **Graphviz / nwdiag** | `image=` / sprites | not emitted | — |

`render --offline` uses only the cache; `render --no-icons` falls back to labelled boxes everywhere.
If an SVG cannot be fetched, the element silently falls back to a box in that tool — the draw.io and
LikeC4 outputs are unaffected because they reference icons by name.

## 5. Icon-heavy diagrams that still read

- **Icon + name + type** under every icon: "Orchestrator / [Container: AWS Lambda (Python)]". The
  vendor name in the technology slot answers "what is it"; the name answers "what does it do here".
- **Vendor containers carry structure**: AWS Cloud → Region → VPC → AZ → subnet; Azure subscription →
  VNet → subnet (+ NSG badge); GCP project → VPC → region. Put each subnet entirely inside one AZ on
  AWS (subnets cannot span AZs).
- **Do not draw the icon of a thing that is not a deployable unit** (an "API" icon for an endpoint).
- **Same size for all service icons** (the generator normalises to 56 px). Size never encodes
  importance.
- **Logos for third parties, architecture icons for cloud services.** A SaaS dependency is a logo plus
  "[External System]".
- **Greyscale test**: AWS category colours (compute orange, storage green, database magenta…) are
  decoration; the label must make the diagram readable when printed in black and white.
