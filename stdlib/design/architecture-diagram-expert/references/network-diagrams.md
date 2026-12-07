# Network diagrams — topology, zoning, flows

_Read when drawing or reviewing a network, cloud-network, landing-zone, hybrid-connectivity,
Kubernetes-networking or firewall-flow diagram, or when turning a diagram into firewall/NSG/SG rules._

A network diagram answers two questions and must not blur them: **where things are** (topology:
sites, networks, subnets, addresses) and **who may talk to whom** (flows: initiator, destination,
protocol, port, encryption). The first is a map; the second is a contract the firewall enforces.

## 1. Pick the layer before drawing (D2)

| View               | Shows                                                                             | Leave out              | Typical tool                                                |
| ------------------ | --------------------------------------------------------------------------------- | ---------------------- | ----------------------------------------------------------- |
| **L1 physical**    | racks, devices, ports, cabling, patch panels                                      | IPs, services          | draw.io (`Rack`, `Cisco19`, `Network2` libraries)           |
| **L2**             | VLANs, switches, trunks, bridges                                                  | routes, apps           | draw.io, nwdiag                                             |
| **L3 logical**     | networks/subnets with CIDR, routers, gateways, route tables, firewalls, NAT       | cabling, app internals | nwdiag (`render --to nwdiag`), draw.io, D2                  |
| **L4–L7 flows**    | services and the flows between them: protocol, port, direction, encryption, authN | cabling                | draw.io / D2 / Mermaid from the model + `render --to flows` |
| **Cloud topology** | account/subscription/project → region → VPC/VNet → AZ → subnet → resources        | app logic              | draw.io with vendor containers (`references/icons.md`)      |

Mixing L2 and L3 on one page is the most common network-diagram defect; mixing topology with an
exhaustive flow set is the second (split: one topology page + one flow page per trust boundary).

## 2. Modelling a network with the neutral model

| Concept                                                                                 | Model                                                                                                                                                   |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| site, data centre, cloud, region, AZ, account                                           | `kind: region` (solid container) — or an official vendor container via `icon: aws/region`, `aws/availability-zone`, `aws/account`, `azure/subscription` |
| VPC, VNet, subnet, VLAN                                                                 | `kind: network` + `cidr` (dashed blue container, CIDR in the label) — vendor look via `icon: aws/vpc-group`, `aws/public-subnet`, `aws/private-subnet`  |
| trust boundary, DMZ, security zone                                                      | `kind: zone` (dashed red)                                                                                                                               |
| Kubernetes cluster / namespace                                                          | `kind: cluster`                                                                                                                                         |
| security group / NSG attached to a subnet                                               | `badges: ["azure/nsg"]` on the network, or a `zone` around the protected members (`icon: aws/security-group`)                                           |
| router, switch, firewall, LB, gateway, VPN, DNS, CDN, WAF, internet, server, VM, client | `kind:` of the same name + `ip` + optional `icon`                                                                                                       |
| flow                                                                                    | relation with `technology` (protocol), `port`, `encrypted`, `category` (flow family → colour + legend)                                                  |

`render --to flows,flows-csv` derives the **flow matrix** (one row per relation: source, source
address, source zone, destination, destination address, destination zone, protocol, port,
encryption, interaction, purpose) and lists gaps — zone-crossing flows without a port, zone-crossing
plaintext flows. `render --to nwdiag` emits the L3 view (one bus per network with addresses).
`assets/examples/preprod-network.json` and `assets/examples/azure-ebs-network.json` are complete
network models; both render in every applicable format.

## 3. The arrow means "who opens the connection" (D4)

On a network view, the arrow points **from the initiator to the listener**, labelled with the
listener's protocol and port: `HTTPS :443`. It does not show which way data travels.

- **Why**: stateful filters (AWS security groups, Azure NSGs, most firewalls) match the initiating
  packet; return traffic is allowed automatically ("Return traffic automatically allowed (stateful)",
  https://docs.aws.amazon.com/vpc/latest/userguide/infrastructure-security.html). One arrow = one
  rule. Stateless filters (AWS network ACLs) also need the ephemeral return ports — document them
  beside the diagram.
- **Traps the rule exposes**:
  - **Outbound tunnels.** `cloudflared`, ngrok, Tailscale, SSM agents, reverse SSH: the inside
    component _opens_ the connection to the provider (e.g. cloudflared to Cloudflare on 7844) and
    traffic then flows inward through it. Draw `edge → Cloudflare :7844`, not `Cloudflare → edge`.
    No inbound port is open — which is the whole point, and the diagram must show it.
  - **Pull vs push.** CI runners, GitOps agents (Argo CD, Flux), Prometheus scraping: the puller
    initiates. `prometheus → node-exporter :9100`; `remote_write` is the reverse.
  - **Replication.** Database replicas usually pull (`replica → primary :5432`); Oracle Data Guard
    redo transport is shipped by the primary.
  - **Webhooks.** The SaaS calls you: inbound rule on your side.
- **DFDs are different**: a threat-model DFD arrow is the direction of data. Never mix both meanings
  on one page; say which one in the legend.

## 4. Cloud network topologies (verified 2026-10-18)

**AWS VPC** (https://docs.aws.amazon.com/vpc/latest/userguide/configure-subnets.html):

- Subnet types are defined by routing: _public_ has a direct route to an internet gateway; _private_
  needs a NAT device for outbound; _VPN-only_ routes to a virtual private gateway; _isolated_ has no
  route out of the VPC.
- "Each subnet must reside entirely within one Availability Zone and cannot span zones" — nest
  subnet inside AZ inside VPC; never draw a subnet across two AZ boxes.
- IPv4 subnets are /28–/16; the first four and the last address of each subnet are reserved
  (.0 network, .1 VPC router, .2 DNS, .3 reserved, last = broadcast).
- Security group: instance level, allow-only, stateful, can reference other SGs. Network ACL: subnet
  level, allow + deny, ordered, stateless.
- Public NAT gateway lives in a public subnet with an Elastic IP; instances behind it "can't receive
  unsolicited inbound connections".
- Gateway endpoints exist for S3 and DynamoDB only (route-table entries, not PrivateLink).
- Transit Gateway: hub for VPCs and on-premises (VPC, VPN, Direct Connect gateway, peering, Connect
  attachments).

**Azure hub-spoke** (https://learn.microsoft.com/azure/architecture/networking/architecture/hub-spoke):

- Hub = shared services (Azure Firewall, Bastion, VPN/ExpressRoute gateway), one per region; spokes =
  workloads. Peering is **non-transitive**: spoke-to-spoke goes through the hub firewall (UDRs) or
  direct peering.
- Required subnet names: `GatewaySubnet` (≥ /26 recommended) and `AzureFirewallSubnet` (≥ /26, no
  NSG). Hub peering "Allow gateway transit", spokes "Use the remote virtual network's gateway".
- Egress is SNATed to the firewall's public IPs; published workloads use DNAT. Landing zones put hubs
  in a Connectivity subscription, spokes in workload landing-zone subscriptions.

**Google Cloud Shared VPC** (https://docs.cloud.google.com/vpc/docs/shared-vpc): one host project
holds the network; service projects attach to exactly one host; a project is never both. Subnets are
regional.

**Hybrid interconnect** — draw the physical/virtual circuit as its own element (Direct Connect,
ExpressRoute, Cloud Interconnect, OCI FastConnect, an exchange fabric such as Equinix) with the BGP
session and the encryption status on the edge: private circuits are **not encrypted by default** —
`encrypted: false` makes the flow matrix flag it when it crosses zones.

## 5. Kubernetes networking

- NetworkPolicy: pods are non-isolated by default for ingress and egress; policies are additive
  (union); "both the egress policy on the source pod and the ingress policy on the destination pod
  need to allow the connection"; enforcement needs a CNI that supports it (kubernetes.io docs).
- Ingress API is frozen; the project recommends **Gateway API** — draw Gateway/HTTPRoute → Service →
  Pods for new designs.
- Service mesh: sidecar (per-pod proxy) vs Istio **ambient** (per-node `ztunnel` for L4 mTLS, optional
  per-namespace waypoint proxy for L7). Show where mTLS terminates; that is the trust boundary.
- Draw the cluster as `kind: cluster`, namespaces as nested groups, the ingress/gateway as
  `kind: gateway` or `k8s/ing`, Services as `k8s/svc`, NetworkPolicies as `k8s/netpol` badges or zones.

## 6. Addressing on diagrams

- Private ranges RFC 1918: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`; shared CGN space
  `100.64.0.0/10` (RFC 6598); IPv6 ULA `fd00::/8` (RFC 4193).
- **Public addresses in examples and templates**: use the documentation ranges `192.0.2.0/24`,
  `198.51.100.0/24`, `203.0.113.0/24` (RFC 5737) and `2001:db8::/32` (RFC 3849) — never a real
  customer's public IP in a template.
- Put the CIDR in the network's label, the address in the node's label (monospace in draw.io),
  ranges as `.10-11` only when the members are drawn as one element (say so in the label).

## 7. Zoning and zero trust

- Zones: internet, edge/DMZ (perimeter), application, data, management/out-of-band. One colour family
  per zone at most, and the zone name in text (D6).
- North–south (in/out of the estate) vs east–west (between workloads): split flows by category to
  make the two visible (`category: ingress`, `category: east-west`).
- NIST SP 800-207 (zero trust): "no implicit trust granted… based solely on… network location". Draw
  trust boundaries around identities and resources (mTLS meshes, identity-aware proxies), not only
  around subnets, and label where authentication happens on the flow (`technology: "HTTPS + OIDC"`).

## 8. From diagram to rules — the review

1. Every arrow crossing a zone or network boundary has protocol + port (`flows` gaps section).
2. Every zone-crossing plaintext flow is deliberate (`encrypted: false` written down) — or fixed.
3. Arrows point from initiator to listener (tunnels, pull-based agents, replication checked).
4. Every inbound flow from the internet terminates on an edge component (LB, WAF, gateway, tunnel),
   never directly on an application VM.
5. Management access arrives through one path (bastion, VPN, SSM) — draw it, it is the first thing an
   attacker looks for.
6. The flow matrix and the real rule base agree: anything open that is not on the diagram is drift.

## 9. Generating network diagrams from reality

Drawn diagrams drift; generated ones lag. Use both deliberately:

| Source                   | Tool (status 2026-10)                                                                    |
| ------------------------ | ---------------------------------------------------------------------------------------- |
| NetBox (IPAM/DCIM)       | netbox-topology-views 4.7.0 (Apache-2.0)                                                 |
| Terraform state/HCL      | InfraMap (active), Rover (last commit 2025-07), `terraform graph` (raw)                  |
| Live cloud accounts      | Cloudcraft in Datadog (live read-only, AWS/Azure/GCP/OCI), Lucid Cloud Accelerator, Hava |
| Design-first → Terraform | Brainboard (AWS, Azure, GCP, OCI, Scaleway)                                              |
| Python code              | mingrammer `diagrams` 0.25.1 (needs Graphviz)                                            |

CloudMapper's network visualisation is no longer maintained; Pluralith looks dormant (last commit
2023). A generated topology is evidence; the curated diagram is the explanation — keep both, and let
the generated one prove the curated one is still true (D9).
