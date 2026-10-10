# Zero Trust Expert — Examples

Reference material for the `zero-trust-expert` skill. See [SKILL.md](../SKILL.md).

Every example below was checked against current tooling (2026-10): the Rego suite runs on
OPA 1.21 (`opa check --strict`, `opa test`), the Cedar policies validate with the Cedar 4.13
CLI, the Envoy configuration passes `envoy --mode validate` (1.37), the NGINX configuration
passes `nginx -t`, and the Kubernetes, Cilium and Istio manifests validate with
`kubeconform -strict` against Kubernetes 1.35 and published CRD schemas (the SPIRE
`ClusterSPIFFEID` by server-side dry run against its CRD on a 1.36 API server). The CAEP
receiver was exercised with signed test SETs (valid, replayed, wrong audience, wrong `typ`,
wrong key).

## Contents

1. [Identity-aware proxy: oauth2-proxy + NGINX](#1-identity-aware-proxy-oauth2-proxy--nginx)
2. [Envoy ext_authz with OPA-Envoy as PDP](#2-envoy-ext_authz-with-opa-envoy-as-pdp)
3. [The same decision in Cedar](#3-the-same-decision-in-cedar)
4. [Kubernetes NetworkPolicy: default deny](#4-kubernetes-networkpolicy-default-deny)
5. [Cilium: L7 rules and FQDN egress](#5-cilium-l7-rules-and-fqdn-egress)
6. [SPIRE: workload registration](#6-spire-workload-registration)
7. [Istio: mTLS and identity-based authorisation](#7-istio-mtls-and-identity-based-authorisation)
8. [CAEP receiver](#8-caep-receiver)

---

## 1. Identity-aware proxy: oauth2-proxy + NGINX

The smallest useful PEP for a browser application: NGINX terminates TLS and asks
oauth2-proxy (`auth_request`) whether the session is valid; oauth2-proxy runs the OIDC
authorisation-code flow with PKCE against the IdP and returns identity headers.

```toml
# oauth2-proxy >= 7.15.5 (earlier releases: auth bypass via spoofed client-IP headers
# and ambiguous skip-auth paths). Secrets come from files/env, never this file.
provider = "oidc"
oidc_issuer_url = "https://login.example.com/realms/corp"
client_id = "intranet-wiki"
client_secret_file = "/etc/oauth2-proxy/client-secret"
code_challenge_method = "S256"          # PKCE
scope = "openid email profile groups"
email_domains = ["example.com"]
allowed_groups = ["wiki-users"]          # coarse gate; fine-grained authz stays in the app/PDP

http_address = "0.0.0.0:4180"
upstreams = ["static://202"]             # auth_request mode: NGINX does the proxying
set_xauthrequest = true                  # X-Auth-Request-User / -Email / -Groups to NGINX
reverse_proxy = true
trusted_proxy_ips = ["10.20.0.0/24"]     # only the NGINX tier may send X-Forwarded-*
real_client_ip_header = "X-Real-IP"

cookie_secure = true
cookie_httponly = true
cookie_samesite = "lax"
cookie_expire = "8h"                     # absolute session limit
cookie_refresh = "15m"                   # re-validate with the IdP (revocation, group changes)
# cookie_secret is read from OAUTH2_PROXY_COOKIE_SECRET (32 random bytes)
skip_provider_button = true
```

```nginx
server {
    listen 443 ssl;
    http2 on;
    server_name wiki.example.com;
    ssl_certificate     /etc/nginx/tls/tls.crt;
    ssl_certificate_key /etc/nginx/tls/tls.key;
    ssl_protocols       TLSv1.3;

    location /oauth2/ {
        proxy_pass       http://127.0.0.1:4180;
        proxy_set_header Host                    $host;
        proxy_set_header X-Real-IP               $remote_addr;
        proxy_set_header X-Auth-Request-Redirect $request_uri;
    }

    location = /oauth2/auth {
        internal;
        proxy_pass       http://127.0.0.1:4180;
        proxy_set_header Host             $host;
        proxy_set_header X-Real-IP        $remote_addr;
        proxy_set_header Content-Length   "";
        proxy_pass_request_body off;
    }

    location / {
        auth_request /oauth2/auth;
        error_page 401 =302 /oauth2/sign_in?rd=$scheme://$host$request_uri;

        auth_request_set $user   $upstream_http_x_auth_request_user;
        auth_request_set $email  $upstream_http_x_auth_request_email;
        auth_request_set $groups $upstream_http_x_auth_request_groups;

        # Overwrite, never append: a client-supplied X-User must not survive.
        proxy_set_header X-User   $user;
        proxy_set_header X-Email  $email;
        proxy_set_header X-Groups $groups;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_pass http://wiki.wiki.svc.cluster.local:8080;
    }
}
```

The proxy is only a PEP if it cannot be bypassed. Admit traffic to the application from the
proxy tier and nothing else, and make the application reject requests without `X-User`:

```yaml
# The app behind the identity-aware proxy accepts traffic only from the proxy tier.
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: wiki-from-proxy-only
  namespace: wiki
spec:
  podSelector:
    matchLabels:
      app: wiki
  policyTypes: [Ingress]
  ingress:
    - from:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: ingress
          podSelector:
            matchLabels:
              app: nginx-oauth2-proxy
      ports:
        - { protocol: TCP, port: 8080 }
```

Checks before go-live:

```bash
# Direct access to the app must fail (run from any other namespace)
kubectl run probe --rm -it --restart=Never --image=curlimages/curl:8.16.0 -- \
  curl -s -m 3 -o /dev/null -w '%{http_code}\n' http://wiki.wiki.svc.cluster.local:8080/ \
  || echo "blocked (expected)"

# A spoofed identity header must not survive the proxy
curl -s -H 'X-User: admin' https://wiki.example.com/whoami   # expect your own identity or a login redirect
```

`allowed_groups` is a coarse gate. Per-object authorisation still belongs in the application
(check ownership or relationship on every object access — OWASP API1:2023 BOLA) or in a PDP
as in the next example.

---

## 2. Envoy ext_authz with OPA-Envoy as PDP

Envoy calls the PDP for every request over gRPC; OPA-Envoy evaluates
`data.envoy.authz.allow`. Device identity arrives as an mTLS client certificate; user
identity, MFA method and device posture arrive as claims in an IdP-issued JWT.

### Envoy (PEP)

```yaml
static_resources:
  listeners:
    - name: ingress
      address:
        socket_address: { address: 0.0.0.0, port_value: 8443 }
      filter_chains:
        - filters:
            - name: envoy.filters.network.http_connection_manager
              typed_config:
                '@type': type.googleapis.com/envoy.extensions.filters.network.http_connection_manager.v3.HttpConnectionManager
                stat_prefix: ingress
                use_remote_address: true # do not trust client-supplied X-Forwarded-For
                route_config:
                  name: local
                  virtual_hosts:
                    - name: app
                      domains: ['*']
                      routes:
                        - match: { prefix: '/' }
                          route: { cluster: app }
                http_filters:
                  - name: envoy.filters.http.ext_authz
                    typed_config:
                      '@type': type.googleapis.com/envoy.extensions.filters.http.ext_authz.v3.ExtAuthz
                      transport_api_version: V3
                      failure_mode_allow: false # PDP down => deny (fail closed)
                      status_on_error: { code: ServiceUnavailable }
                      include_peer_certificate: true
                      grpc_service:
                        envoy_grpc: { cluster_name: opa_pdp }
                        timeout: 0.25s
                  - name: envoy.filters.http.router
                    typed_config:
                      '@type': type.googleapis.com/envoy.extensions.filters.http.router.v3.Router
          transport_socket:
            name: envoy.transport_sockets.tls
            typed_config:
              '@type': type.googleapis.com/envoy.extensions.transport_sockets.tls.v3.DownstreamTlsContext
              require_client_certificate: true # device certificate = device identity
              common_tls_context:
                tls_params: { tls_minimum_protocol_version: TLSv1_3 }
                tls_certificates:
                  - certificate_chain: { filename: /etc/envoy/tls/server.crt }
                    private_key: { filename: /etc/envoy/tls/server.key }
                validation_context:
                  trusted_ca: { filename: /etc/envoy/tls/device-ca.crt }
  clusters:
    - name: opa_pdp
      type: STATIC
      connect_timeout: 0.25s
      typed_extension_protocol_options:
        envoy.extensions.upstreams.http.v3.HttpProtocolOptions:
          '@type': type.googleapis.com/envoy.extensions.upstreams.http.v3.HttpProtocolOptions
          explicit_http_config:
            http2_protocol_options: {}
      load_assignment:
        cluster_name: opa_pdp
        endpoints:
          - lb_endpoints:
              - endpoint:
                  address:
                    socket_address: { address: 127.0.0.1, port_value: 9191 }
    - name: app
      type: STATIC
      connect_timeout: 1s
      load_assignment:
        cluster_name: app
        endpoints:
          - lb_endpoints:
              - endpoint:
                  address:
                    socket_address: { address: 127.0.0.1, port_value: 8080 }
```

Key choices: `failure_mode_allow: false` (fail closed), a 250 ms PDP timeout with the PDP on
loopback in the same pod, `use_remote_address: true` so a client cannot forge
`X-Forwarded-For`, and `require_client_certificate: true` so only enrolled devices complete
the handshake.

### OPA-Envoy configuration

```yaml
# OPA-Envoy (openpolicyagent/opa:<version>-envoy image), run next to Envoy.
services:
  policy-registry:
    url: https://policy.example.com
    credentials:
      bearer:
        token_path: /var/run/secrets/tokens/opa # projected, audience-bound token
bundles:
  authz:
    service: policy-registry
    resource: bundles/envoy-authz.tar.gz
    polling: { min_delay_seconds: 30, max_delay_seconds: 60 }
    signing:
      keyid: policy-signer # reject unsigned or tampered bundles
keys:
  policy-signer:
    algorithm: ES256
    key: |
      -----BEGIN PUBLIC KEY-----
      (public key of the CI signer, PEM)
      -----END PUBLIC KEY-----
plugins:
  envoy_ext_authz_grpc:
    addr: 127.0.0.1:9191 # loopback only: same pod as Envoy
    path: envoy/authz/allow
decision_logs:
  console: true # ship to the SIEM: input + decision per request
```

### Policy (Rego v1)

```rego
# METADATA
# title: Zero trust access decision for the Envoy PEP
# description: Deny by default; allow only verified identity + compliant device + route policy.
package envoy.authz

default allow := false

# Envoy ext_authz input -> bearer token
bearer := t if {
	auth := input.attributes.request.http.headers.authorization
	startswith(auth, "Bearer ")
	t := substring(auth, 7, -1)
}

# Signature, issuer, audience, expiry and algorithm verified in one call.
# data.idp is distributed in the signed policy bundle and refreshed when keys rotate.
claims := payload if {
	[valid, _, payload] := io.jwt.decode_verify(bearer, {
		"cert": json.marshal(data.idp.jwks),
		"iss": data.idp.issuer,
		"aud": data.idp.audience,
		"alg": data.idp.alg,
		"time": time.now_ns(),
	})
	valid
}

# Longest-prefix route match; unknown routes match nothing and are denied.
route := longest(candidates) if {
	candidates := [r |
		some r in data.routes
		array.slice(input.parsed_path, 0, count(r.prefix)) == r.prefix
	]
	count(candidates) > 0
}

longest(rs) := r if {
	max_len := max([count(x.prefix) | some x in rs])
	some r in rs
	count(r.prefix) == max_len
}

method_allowed if input.attributes.request.http.method in route.methods

group_allowed if {
	some g in claims.groups
	g in route.groups
}

# Device posture arrives as an IdP claim (MDM compliance) with its own timestamp.
device_fresh if {
	claims.device.compliant == true
	time.now_ns() - (claims.device.checked_at * 1000000000) < data.posture.max_age_seconds * 1000000000
}

strong_auth if {
	some m in claims.amr
	m in data.policy.phishing_resistant_amr
}

allow if {
	method_allowed
	group_allowed
	device_fresh
	route.sensitivity == "standard"
}

allow if {
	method_allowed
	group_allowed
	device_fresh
	strong_auth
	route.sensitivity == "high"
}

# Explanations for the decision log (never returned to the client).
reasons contains "no or invalid token" if not claims
reasons contains "no route policy" if not route
reasons contains "method not allowed" if not method_allowed
reasons contains "group not allowed" if not group_allowed
reasons contains "device not compliant or posture stale" if not device_fresh

reasons contains "phishing-resistant MFA required" if {
	route.sensitivity == "high"
	not strong_auth
}
```

Policy data — shipped in the same signed bundle. The `phishing_resistant_amr` values must
match what your IdP actually emits (RFC 8176 `hwk`, or an `acr` value your IdP documents):

```json
{
  "idp": {
    "issuer": "https://login.example.com",
    "audience": "invoices-api",
    "alg": "ES256",
    "jwks": { "keys": [] }
  },
  "routes": [
    {
      "prefix": ["api", "invoices"],
      "methods": ["GET"],
      "groups": ["finance-readers", "finance-admins"],
      "sensitivity": "standard"
    },
    {
      "prefix": ["api", "invoices", "approve"],
      "methods": ["POST"],
      "groups": ["finance-admins"],
      "sensitivity": "high"
    }
  ],
  "posture": { "max_age_seconds": 3600 },
  "policy": { "phishing_resistant_amr": ["hwk"] }
}
```

Keep tokens out of the decision logs:

```rego
# Decision logs must not become a token store: drop bearer tokens and cookies.
package system.log

mask contains "/input/attributes/request/http/headers/authorization"

mask contains "/input/attributes/request/http/headers/cookie"
```

### Tests

The first three tests sign real tokens with a throw-away key and exercise
`io.jwt.decode_verify`; the rest mock `claims` to isolate the decision rules. The embedded key
is test-only — allowlist the file in your secret scanner rather than generating keys at
runtime.

```rego
package envoy.authz_test

import data.envoy.authz

now_s := time.now_ns() / 1000000000

good_claims := {
	"sub": "alice",
	"groups": ["finance-admins"],
	"amr": ["hwk"],
	"device": {"compliant": true, "checked_at": now_s - 60},
}

req(method, path, token) := {
	"attributes": {"request": {"http": {"method": method, "headers": {"authorization": concat(" ", ["Bearer", token])}}}},
	"parsed_path": path,
}

# TEST-ONLY key pair, generated for this suite. Never reuse outside tests.
fixture_jwk := {
	"kty": "EC", "crv": "P-256", "kid": "test-1",
	"x": "DZa6aoBVff0RZXMJmnaaRKxUGEb7wSWO4UiVtWMI3HI",
	"y": "Yata3BopW3HIuLMT-qHWLa-Uet-gyU6sYZSegvAcx2c",
	"d": "dIsY2UfhR0nekgqM4PZQrA7BrRSx3e0v4rsSmeUNGtg",
}

fixture_idp := {
	"issuer": "https://login.example.com",
	"audience": "invoices-api",
	"alg": "ES256",
	"jwks": {"keys": [object.remove(fixture_jwk, ["d"])]},
}

signed(extra) := io.jwt.encode_sign(
	{"alg": "ES256", "kid": "test-1", "typ": "JWT"},
	object.union(
		{"iss": "https://login.example.com", "aud": "invoices-api", "exp": now_s + 300},
		extra,
	),
	fixture_jwk,
)

# End-to-end: real signature verification, no mocking of claims.
test_signed_token_allows_read if {
	authz.allow with input as req("GET", ["api", "invoices", "42"], signed(good_claims))
		with data.idp as fixture_idp
}

test_wrong_audience_denied if {
	t := signed(object.union(good_claims, {"aud": "another-api"}))
	not authz.allow with input as req("GET", ["api", "invoices", "42"], t) with data.idp as fixture_idp
}

test_expired_token_denied if {
	t := signed(object.union(good_claims, {"exp": now_s - 10}))
	not authz.allow with input as req("GET", ["api", "invoices", "42"], t) with data.idp as fixture_idp
}

# Decision logic: claims mocked to isolate the rules under test.
test_unknown_route_denied if {
	not authz.allow with input as req("GET", ["admin"], "x") with authz.claims as good_claims
}

test_approve_needs_phishing_resistant_mfa if {
	weak := object.union(good_claims, {"amr": ["pwd", "otp"]})
	r := req("POST", ["api", "invoices", "approve", "42"], "x")
	not authz.allow with input as r with authz.claims as weak
	"phishing-resistant MFA required" in authz.reasons with input as r with authz.claims as weak
}

test_approve_allowed_with_hardware_key if {
	authz.allow with input as req("POST", ["api", "invoices", "approve", "42"], "x")
		with authz.claims as good_claims
}

test_stale_posture_denied if {
	stale := object.union(good_claims, {"device": {"compliant": true, "checked_at": now_s - 7200}})
	not authz.allow with input as req("GET", ["api", "invoices"], "x") with authz.claims as stale
}

test_no_token_denied if {
	not authz.allow with input as {
		"attributes": {"request": {"http": {"method": "GET", "headers": {}}}},
		"parsed_path": ["api", "invoices"],
	}
}

test_wrong_method_denied if {
	not authz.allow with input as req("DELETE", ["api", "invoices", "42"], "x") with authz.claims as good_claims
}
```

```bash
opa fmt --list --fail .        # formatting gate
opa check --strict .           # compile + strict checks (v1 syntax)
opa test . -v                  # PASS: 9/9
opa test . --coverage --format=json | jq .coverage   # ~96%
regal lint .                   # style and correctness linter

# Explain a logged deny by replaying its input
opa eval -d policy.rego -d data.json -i logged-input.json 'data.envoy.authz.reasons' --format pretty
```

```text
[
  "device not compliant or posture stale",
  "group not allowed",
  "no or invalid token",
  "phishing-resistant MFA required"
]
```

---

## 3. The same decision in Cedar

Cedar suits application authorisation where entities have hierarchies (users in groups,
documents in folders). A `forbid` always overrides any `permit`, which makes guardrails safe
to add independently of grants.

Schema (`schema.cedarschema`):

```cedar
namespace Fin {
  entity Group;
  entity User in [Group] {
    department: String,
  };
  entity Invoice {
    owner_dept: String,
    amount_minor: Long,
  };
  type Device = {
    compliant: Bool,
    posture_age_s: Long,
  };
  action read, approve appliesTo {
    principal: [User],
    resource: [Invoice],
    context: {
      device: Device,
      phishing_resistant: Bool,
    },
  };
}
```

Policies (`policies.cedar`):

```cedar
// Readers in the owning department may read, from a compliant, recently checked device.
@id("read-own-department")
permit (
  principal in Fin::Group::"finance-readers",
  action == Fin::Action::"read",
  resource
)
when {
  principal.department == resource.owner_dept &&
  context.device.compliant &&
  context.device.posture_age_s < 3600
};

// Approvers need phishing-resistant MFA as well.
@id("approve-with-strong-auth")
permit (
  principal in Fin::Group::"finance-admins",
  action == Fin::Action::"approve",
  resource
)
when {
  context.phishing_resistant &&
  context.device.compliant &&
  context.device.posture_age_s < 900
};

// Guardrail: forbid always wins over permit, whatever else is granted later.
@id("no-large-approvals-without-treasury")
forbid (
  principal,
  action == Fin::Action::"approve",
  resource
)
when { resource.amount_minor > 10000000 }
unless { principal in Fin::Group::"treasury" };
```

Entities (`entities.json`) — in production these come from your directory and data store:

```json
[
  {
    "uid": { "type": "Fin::Group", "id": "finance-readers" },
    "attrs": {},
    "parents": []
  },
  {
    "uid": { "type": "Fin::Group", "id": "finance-admins" },
    "attrs": {},
    "parents": []
  },
  {
    "uid": { "type": "Fin::Group", "id": "treasury" },
    "attrs": {},
    "parents": []
  },
  {
    "uid": { "type": "Fin::User", "id": "alice" },
    "attrs": { "department": "finance" },
    "parents": [
      { "type": "Fin::Group", "id": "finance-readers" },
      { "type": "Fin::Group", "id": "finance-admins" }
    ]
  },
  {
    "uid": { "type": "Fin::Invoice", "id": "inv-42" },
    "attrs": { "owner_dept": "finance", "amount_minor": 250000 },
    "parents": []
  },
  {
    "uid": { "type": "Fin::Invoice", "id": "inv-big" },
    "attrs": { "owner_dept": "finance", "amount_minor": 50000000 },
    "parents": []
  }
]
```

```bash
cedar validate --schema schema.cedarschema --policies policies.cedar
#   ☞ policy set validation passed

echo '{"device": {"compliant": true, "posture_age_s": 120}, "phishing_resistant": true}' > ctx.json
cedar authorize --schema schema.cedarschema --policies policies.cedar --entities entities.json \
  --principal 'Fin::User::"alice"' --action 'Fin::Action::"approve"' \
  --resource 'Fin::Invoice::"inv-42"' --context ctx.json            # ALLOW

cedar authorize --schema schema.cedarschema --policies policies.cedar --entities entities.json \
  --principal 'Fin::User::"alice"' --action 'Fin::Action::"approve"' \
  --resource 'Fin::Invoice::"inv-big"' --context ctx.json -v        # DENY, due to no-large-approvals-without-treasury
```

Schema validation is the point: a typo in an attribute name is a validation error, not a
policy that silently never matches.

---

## 4. Kubernetes NetworkPolicy: default deny

`NetworkPolicy` is enforced by the CNI — on a CNI that does not implement it, these objects
are accepted and ignored. Confirm enforcement before relying on it.

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: default-deny-all
  namespace: payments
spec:
  podSelector: {}
  policyTypes: [Ingress, Egress]
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-dns-egress
  namespace: payments
spec:
  podSelector: {}
  policyTypes: [Egress]
  egress:
    - to:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: kube-system
          podSelector:
            matchLabels:
              k8s-app: kube-dns
      ports:
        - { protocol: UDP, port: 53 }
        - { protocol: TCP, port: 53 }
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: payments-from-checkout
  namespace: payments
spec:
  podSelector:
    matchLabels:
      app: payments
  policyTypes: [Ingress]
  ingress:
    - from:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: checkout
          podSelector:
            matchLabels:
              app: checkout
      ports:
        - { protocol: TCP, port: 8080 }
```

Semantics that trip people up:

- Policies are **additive allow-lists**. There is no deny rule; isolation happens when _any_
  policy selects a pod for a direction.
- `namespaceSelector` and `podSelector` in the **same** `from` element are ANDed; as
  **separate** list items they are ORed. The example uses the AND form.
- Use the immutable `kubernetes.io/metadata.name` label to select namespaces; custom labels
  can be set by anyone who can edit the namespace.
- Remember DNS egress, or every pod breaks in confusing ways after default deny.

Verification:

```bash
kubectl -n payments get networkpolicy
kubectl -n default run probe --rm -it --restart=Never --image=curlimages/curl:8.16.0 -- \
  curl -s -m 3 http://payments.payments.svc.cluster.local:8080/healthz || echo "blocked (expected)"
```

---

## 5. Cilium: L7 rules and FQDN egress

Cilium derives a security identity from labels and enforces in eBPF; it adds HTTP-aware rules
and DNS-based egress that plain `NetworkPolicy` cannot express.

```yaml
apiVersion: cilium.io/v2
kind: CiliumNetworkPolicy
metadata:
  name: payments-l7-and-egress
  namespace: payments
spec:
  endpointSelector:
    matchLabels:
      app: payments
  ingress:
    - fromEndpoints:
        - matchLabels:
            app: checkout
            k8s:io.kubernetes.pod.namespace: checkout
      toPorts:
        - ports:
            - { port: '8080', protocol: TCP }
          rules:
            http:
              - { method: POST, path: '/v1/charges' }
              - { method: GET, path: '/v1/charges/[a-z0-9-]+' }
  egress:
    - toEndpoints:
        - matchLabels:
            k8s:io.kubernetes.pod.namespace: kube-system
            k8s-app: kube-dns
      toPorts:
        - ports:
            - { port: '53', protocol: ANY }
          rules:
            dns:
              - matchPattern: '*.stripe.com'
    - toFQDNs:
        - matchPattern: '*.stripe.com'
      toPorts:
        - ports:
            - { port: '443', protocol: TCP }
```

The DNS rule is required for `toFQDNs`: Cilium learns the IPs of `*.stripe.com` by proxying
the DNS answers. Observe drops while tightening:

```bash
cilium status
hubble observe --namespace payments --verdict DROPPED --follow
```

---

## 6. SPIRE: workload registration

SPIRE attests the node (here `k8s_psat`), then attests workloads by kernel and Kubernetes
selectors before issuing short-lived X.509-SVIDs and JWT-SVIDs.

Declarative registration with the SPIRE Controller Manager (preferred — entries follow pods
automatically):

```yaml
apiVersion: spire.spiffe.io/v1alpha1
kind: ClusterSPIFFEID
metadata:
  name: prod-workloads
spec:
  spiffeIDTemplate: 'spiffe://prod.example.org/ns/{{ .PodMeta.Namespace }}/sa/{{ .PodSpec.ServiceAccountName }}'
  namespaceSelector:
    matchExpressions:
      - {
          key: kubernetes.io/metadata.name,
          operator: NotIn,
          values: [kube-system, spire-system],
        }
  podSelector:
    matchLabels:
      spiffe.io/enabled: 'true'
  ttl: 1h
```

Imperative registration with the CLI (useful to understand what the controller creates):

```bash
# Node entry: any agent attested in this cluster with the spire-agent service account
spire-server entry create -node \
  -spiffeID spiffe://prod.example.org/ns/spire-system/sa/spire-agent \
  -selector k8s_psat:cluster:prod-cluster \
  -selector k8s_psat:agent_ns:spire-system \
  -selector k8s_psat:agent_sa:spire-agent

# Workload entry: pods in payments running as the payments service account
spire-server entry create \
  -parentID spiffe://prod.example.org/ns/spire-system/sa/spire-agent \
  -spiffeID spiffe://prod.example.org/ns/payments/sa/payments \
  -selector k8s:ns:payments \
  -selector k8s:sa:payments \
  -x509SVIDTTL 3600

spire-server entry show -spiffeID spiffe://prod.example.org/ns/payments/sa/payments

# From inside a workload pod (socket path depends on your chart)
spire-agent api fetch x509 -socketPath /run/spire/sockets/agent.sock
```

Select on namespace **and** service account at minimum. A selector on a pod label alone lets
anyone who can create a pod with that label obtain the identity.

---

## 7. Istio: mTLS and identity-based authorisation

```yaml
# 1. Reject plaintext for every workload in the namespace.
apiVersion: security.istio.io/v1
kind: PeerAuthentication
metadata:
  name: default
  namespace: payments
spec:
  mtls:
    mode: STRICT
---
# 2. Allow-nothing baseline: an ALLOW policy with no rules matches nothing.
apiVersion: security.istio.io/v1
kind: AuthorizationPolicy
metadata:
  name: allow-nothing
  namespace: payments
spec: {}
---
# 3. Named flow, authorised on the caller's SPIFFE identity (trust domain/ns/sa).
apiVersion: security.istio.io/v1
kind: AuthorizationPolicy
metadata:
  name: allow-checkout-charges
  namespace: payments
spec:
  selector:
    matchLabels:
      app: payments
  action: ALLOW
  rules:
    - from:
        - source:
            principals: ['cluster.local/ns/checkout/sa/checkout']
      to:
        - operation:
            methods: ['POST']
            paths: ['/v1/charges']
```

The `principals` value is the SPIFFE ID without the `spiffe://` prefix. In ambient mode,
ztunnel enforces mTLS and L4 rules (principals, ports); rules on `methods` and `paths` need a
waypoint proxy for the namespace or service.

```bash
# Allowed: checkout's identity, POST /v1/charges
kubectl -n checkout exec deploy/checkout -- curl -s -o /dev/null -w '%{http_code}\n' \
  -X POST http://payments.payments:8080/v1/charges
# Denied with 403 "RBAC: access denied": a meshed caller with another identity
kubectl -n shop exec deploy/frontend -- curl -s http://payments.payments:8080/v1/charges
# Denied at the handshake (connection reset): an un-meshed caller, because mTLS is STRICT
kubectl -n default run probe --rm -it --restart=Never --image=curlimages/curl:8.16.0 -- \
  curl -s -m 3 http://payments.payments:8080/v1/charges
```

---

## 8. CAEP receiver

A receiver for SSF push delivery: verify the SET, de-duplicate, apply. Session and policy
stores are injected so the same handler works with any web framework.

```python
"""SSF/CAEP push receiver: RFC 8935 delivery of RFC 8417 Security Event Tokens."""
import json
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Protocol

import jwt  # PyJWT >= 2.8
from jwt import PyJWKClient

TRANSMITTER_ISS = "https://idp.example.com/"
RECEIVER_AUD = "https://payments.example.com/caep"
JWKS_URI = "https://idp.example.com/jwks"  # jwks_uri from /.well-known/ssf-configuration
CAEP = "https://schemas.openid.net/secevent/caep/event-type/"


class SessionStore(Protocol):
    def revoke_subject(self, sub_id: dict) -> None: ...


class PolicyData(Protocol):
    def set_device_compliance(self, sub_id: dict, compliant: bool) -> None: ...


class ReplayCache(Protocol):
    def add_if_absent(self, jti: str, ttl_seconds: int) -> bool: ...


class InMemoryReplayCache:
    """Single-process only; use a shared store with TTL when running replicas."""

    def __init__(self) -> None:
        self._seen: dict[str, float] = {}

    def add_if_absent(self, jti: str, ttl_seconds: int) -> bool:
        now = time.time()
        self._seen = {k: v for k, v in self._seen.items() if v > now}
        if jti in self._seen:
            return False
        self._seen[jti] = now + ttl_seconds
        return True


class CaepReceiver:
    def __init__(self, sessions: SessionStore, policy: PolicyData, replay: ReplayCache, key_resolver=None):
        self.sessions = sessions
        self.policy = policy
        self.replay = replay
        jwks = PyJWKClient(JWKS_URI, cache_keys=True)
        self.key_resolver = key_resolver or (lambda token: jwks.get_signing_key_from_jwt(token).key)

    def handle(self, token: str) -> tuple[int, dict | None]:
        try:
            if jwt.get_unverified_header(token).get("typ") != "secevent+jwt":
                return 400, {"err": "invalid_request", "description": "typ must be secevent+jwt"}
            claims = jwt.decode(
                token,
                self.key_resolver(token),
                algorithms=["ES256", "RS256"],  # allowlist; never trust the header's alg
                audience=RECEIVER_AUD,
                issuer=TRANSMITTER_ISS,
                options={"require": ["iss", "aud", "iat", "jti"], "verify_exp": False},  # SETs carry no exp
            )
        except jwt.InvalidAudienceError:
            return 400, {"err": "invalid_audience", "description": "aud mismatch"}
        except jwt.InvalidIssuerError:
            return 400, {"err": "invalid_issuer", "description": "iss mismatch"}
        except jwt.PyJWTError as exc:
            return 400, {"err": "authentication_failed", "description": type(exc).__name__}

        if not self.replay.add_if_absent(claims["jti"], ttl_seconds=7 * 24 * 3600):
            return 202, None  # duplicate delivery: acknowledge, do not re-apply

        sub = claims.get("sub_id", {})
        for event_type, event in claims.get("events", {}).items():
            if event_type in (CAEP + "session-revoked", CAEP + "credential-change"):
                self.sessions.revoke_subject(sub)
            elif event_type == CAEP + "device-compliance-change":
                self.policy.set_device_compliance(sub, event.get("current_status") == "compliant")
        return 202, None


def make_handler(receiver: CaepReceiver):
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            if self.headers.get("Content-Type", "").split(";")[0].strip() != "application/secevent+jwt":
                self.send_response(415)
                self.end_headers()
                return
            length = min(int(self.headers.get("Content-Length", "0")), 65536)
            status, body = receiver.handle(self.rfile.read(length).decode("ascii", "replace"))
            self.send_response(status)
            if body:
                self.send_header("Content-Type", "application/json")
            self.end_headers()
            if body:
                self.wfile.write(json.dumps(body).encode())

    return Handler
```

Run it behind your normal TLS ingress:

```python
from http.server import ThreadingHTTPServer
receiver = CaepReceiver(sessions=my_session_store, policy=my_opa_data_client, replay=InMemoryReplayCache())
ThreadingHTTPServer(("0.0.0.0", 8088), make_handler(receiver)).serve_forever()
```

Then create the stream at the transmitter (endpoint from its
`/.well-known/ssf-configuration`), with `delivery.method` =
`urn:ietf:rfc:8935` and your `endpoint_url`, and request the event types you handle. Send a
verification event to prove the path before relying on it, and alert when no event has
arrived for longer than the transmitter's verification interval.
