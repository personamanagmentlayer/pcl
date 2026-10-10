# TLS and PKI Operations

Reference material for the `cryptography-expert` skill. See [SKILL.md](../SKILL.md).

## Contents

1. [Server configurations](#server-configurations) — nginx (intermediate and modern), Go, Caddy, Node.js
2. [ACME automation under SC-081](#acme-automation-under-sc-081) — certbot, cert-manager, ARI, profiles
3. [Monitoring and CAA](#monitoring-and-caa)
4. [Revocation after OCSP](#revocation-after-ocsp)
5. [Private PKI and mTLS](#private-pki-and-mtls)
6. [Runbook: mass revocation or CA distrust](#runbook-mass-revocation-or-ca-distrust)

---

## Server configurations

### nginx — Mozilla "modern" (TLS 1.3 only)

The intermediate profile is in [SKILL.md](../SKILL.md). For APIs whose clients you control:

```nginx
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    ssl_certificate     /etc/ssl/acme/api.example.com/fullchain.pem;
    ssl_certificate_key /etc/ssl/acme/api.example.com/privkey.pem;

    ssl_protocols TLSv1.3;                                   # TLS 1.3 suites are all AEAD
    ssl_ecdh_curve X25519MLKEM768:X25519:prime256v1:secp384r1;
    ssl_prefer_server_ciphers off;
    ssl_session_timeout 1d;
    ssl_session_cache shared:TLS:10m;
    ssl_session_tickets off;

    add_header Strict-Transport-Security "max-age=63072000; includeSubDomains" always;
}
```

nginx passes `ssl_ecdh_curve` to OpenSSL's group list, so `X25519MLKEM768` works only when
nginx is linked against OpenSSL ≥ 3.5 (`nginx -V` shows the build). On an older OpenSSL the
configuration fails to load, which is the behaviour you want — no silent downgrade.

HSTS `includeSubDomains` and preload are commitments: enable them only once every subdomain
serves valid HTTPS, because browsers will refuse plain HTTP for the full `max-age`.

### Go — mTLS server with hot certificate reload

```go
package main

import (
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"log"
	"net/http"
	"os"
	"time"
)

func newMTLSServer(caFile, certFile, keyFile string) (*http.Server, error) {
	caPEM, err := os.ReadFile(caFile)
	if err != nil {
		return nil, err
	}
	clientCAs := x509.NewCertPool()
	if !clientCAs.AppendCertsFromPEM(caPEM) {
		return nil, fmt.Errorf("no CA certificates in %s", caFile)
	}
	// Reload the key pair on every handshake so a renewed certificate is picked up
	// without a restart (short-lived certificates make this mandatory). Cache it in
	// production if handshake volume is high.
	getCert := func(*tls.ClientHelloInfo) (*tls.Certificate, error) {
		c, err := tls.LoadX509KeyPair(certFile, keyFile)
		return &c, err
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/whoami", func(w http.ResponseWriter, r *http.Request) {
		peer := r.TLS.PeerCertificates[0]
		for _, u := range peer.URIs { // identity is the SAN URI (SPIFFE ID), never the CN
			fmt.Fprintln(w, u.String())
		}
	})
	return &http.Server{
		Addr:    ":8443",
		Handler: mux,
		TLSConfig: &tls.Config{
			MinVersion:       tls.VersionTLS13,
			ClientAuth:       tls.RequireAndVerifyClientCert,
			ClientCAs:        clientCAs, // a dedicated trust store: only the internal CA
			GetCertificate:   getCert,
			CurvePreferences: []tls.CurveID{tls.X25519MLKEM768, tls.X25519},
		},
		ReadHeaderTimeout: 10 * time.Second,
	}, nil
}

func main() {
	srv, err := newMTLSServer("ca.crt", "svc.crt", "svc.key")
	if err != nil {
		log.Fatal(err)
	}
	log.Fatal(srv.ListenAndServeTLS("", "")) // certificates come from GetCertificate
}
```

Tested with Go 1.24 against the private CA built [below](#private-pki-and-mtls): a client
presenting `svc.crt` receives `spiffe://example.internal/ns/prod/sa/payments`; a client
without a certificate fails the handshake.

### Caddy

Caddy obtains and renews certificates by ACME automatically and, being written in Go,
inherits Go's TLS defaults (TLS 1.2+, hybrid `X25519MLKEM768` preferred on Go 1.24+ builds).
The secure configuration is usually the default one:

```caddyfile
api.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

Resist adding `tls { ciphers ... curves ... }` blocks copied from old guides: an explicit
`curves` list that omits the hybrid group disables post-quantum key exchange.

### Node.js

```js
import { createServer } from 'node:https';
import { readFileSync } from 'node:fs';

const server = createServer(
  {
    key: readFileSync('/etc/ssl/acme/api.example.com/privkey.pem'),
    cert: readFileSync('/etc/ssl/acme/api.example.com/fullchain.pem'),
    minVersion: 'TLSv1.2',
    // Requires a Node build linked to OpenSSL >= 3.5 (check process.versions.openssl);
    // otherwise drop the first entry.
    ecdhCurve: 'X25519MLKEM768:X25519:P-256:P-384',
  },
  (req, res) => res.end('ok\n')
);
server.listen(8443);
```

Rotating certificates without a restart: call `server.setSecureContext({ key, cert })` from
a file watcher or a timer after the ACME client renews.

---

## ACME automation under SC-081

| Date        | Max public TLS validity | DCV reuse | Operational consequence                                      |
| ----------- | ----------------------- | --------- | ------------------------------------------------------------ |
| 15 Mar 2026 | 200 days                | 200 days  | Annual manual renewal is already impossible                  |
| 15 Mar 2027 | 100 days                | 100 days  | Quarterly renewals; manual processes fail routinely          |
| 15 Mar 2029 | 47 days                 | 10 days   | Monthly renewals; DNS-based validation must be automated too |

### certbot

```bash
# ECDSA key, Let's Encrypt default profile, reload nginx after every renewal
certbot certonly --webroot -w /var/www/html -d example.com -d www.example.com \
  --key-type ecdsa --preferred-profile tlsserver \
  --deploy-hook "systemctl reload nginx"

# Six-day certificates (opt-in "shortlived" profile, GA since January 2026)
certbot certonly --webroot -w /var/www/html -d edge.example.com \
  --key-type ecdsa --required-profile shortlived \
  --deploy-hook "systemctl reload nginx"

certbot renew --dry-run          # exercise the whole path against staging
systemctl list-timers | grep certbot
```

`--preferred-profile` / `--required-profile` arrived in certbot 4.0. Certbot 4.0 also renews
when a third of the lifetime remains (half for lifetimes under ten days), which keeps the
schedule correct as lifetimes shrink — do not hard-code "renew 30 days before expiry".

### cert-manager (Kubernetes)

```yaml
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: api-tls
  namespace: prod
spec:
  secretName: api-tls
  dnsNames: [api.example.com]
  issuerRef:
    name: letsencrypt-prod
    kind: ClusterIssuer
  privateKey:
    algorithm: ECDSA
    size: 256
    rotationPolicy: Always # new key on every renewal: a stolen key ages out
```

The CA decides the lifetime; `spec.duration` only matters for private issuers. Alert on the
`certmanager_certificate_expiration_timestamp_seconds` metric and on `Ready=False`
certificates, not just on the final expiry.

### ARI — ACME Renewal Information (RFC 9773)

ARI lets the CA publish a suggested renewal window per certificate. When a CA must revoke
early (a mis-issuance incident, a key compromise), it moves the window forward and every
ARI-aware client renews ahead of revocation instead of breaking at it. Requirements:

- use a maintained ACME client with ARI support and confirm it in your version's release
  notes;
- let the client run frequently (at least daily), because ARI only works if someone asks;
- treat "renewal attempted but failed" as an alert, distinct from "expiring soon".

---

## Monitoring and CAA

**Monitor independently of the renewer.** A probe that runs the same code path as the
renewer fails in the same way at the same time.

```bash
# Fails (exit 1) if the served certificate expires within 14 days
echo | openssl s_client -connect api.example.com:443 -servername api.example.com 2>/dev/null \
  | openssl x509 -noout -checkend $((14 * 86400))

# Offline audit of deployed files (this skill's script)
python3 scripts/cert_audit.py --warn-days 14 /etc/ssl/acme/*/fullchain.pem
```

For short-lived certificates set `--warn-days` below the renewal point (for six-day
certificates, one or two days), otherwise every certificate is always "expiring".

**Certificate Transparency monitoring** catches certificates you did not request — a
compromised DNS account, a forgotten team, a phishing look-alike. Subscribe to a CT monitor
for every registered domain and route alerts to the security team, not the web team.

**CAA records** restrict which CAs may issue, and RFC 8657 lets you bind issuance to your
ACME account and validation method:

```dns
example.com. 3600 IN CAA 0 issue "letsencrypt.org; accounturi=https://acme-v02.api.letsencrypt.org/acme/acct/1234567; validationmethods=dns-01"
example.com. 3600 IN CAA 0 issuewild ";"
example.com. 3600 IN CAA 0 iodef "mailto:security@example.com"
```

`issuewild ";"` forbids wildcard certificates entirely. Keep CAA in your DNS-as-code
repository so a change is reviewed.

---

## Revocation after OCSP

- **Let's Encrypt** removed OCSP URLs from certificates in May 2025 and switched its
  responders off on 6 August 2025; revocation is published via CRLs, and Must-Staple
  requests are rejected.
- **Browsers** do not hard-fail on unreachable OCSP and increasingly rely on pushed,
  aggregated revocation data. In practice **short lifetimes are the revocation mechanism**.
- `ssl_stapling` in old nginx configurations is harmless but does nothing for certificates
  without an OCSP URL; remove it to reduce noise. Mozilla's 6.0 generator still lists OCSP
  stapling for CAs that offer OCSP.
- For **private PKI**, publish CRLs (or use very short lifetimes and skip revocation); if
  relying parties are your own services, make them fetch CRLs and fail closed.

---

## Private PKI and mTLS

Public CAs are withdrawing TLS client-authentication certificates (Let's Encrypt's
Generation Y hierarchy drops the clientAuth EKU; the classic profile moved on 13 May 2026),
and public certificates were never a good fit for service identity anyway. Use a private CA —
`step-ca`, a cloud private CA, Vault/OpenBao PKI, or the service mesh's CA — and keep its
root offline or in an HSM.

A minimal two-tier lab, tested with OpenSSL 3.5:

```bash
# Issuing CA (P-384, path length 0: it may sign leaves only)
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-384 -out ca.key
openssl req -x509 -new -key ca.key -sha384 -days 3650 \
  -subj "/O=Example/CN=Example Internal mTLS CA" \
  -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
  -addext "keyUsage=critical,keyCertSign,cRLSign" -out ca.crt

# Workload key + CSR carrying a SPIFFE ID as a URI SAN
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out svc.key
openssl req -new -key svc.key -subj "/CN=payments" \
  -addext "subjectAltName=URI:spiffe://example.internal/ns/prod/sa/payments,DNS:payments.prod.svc" \
  -out svc.csr

# Seven-day leaf; copy the SANs from the CSR, set the constraints explicitly
openssl x509 -req -in svc.csr -CA ca.crt -CAkey ca.key -days 7 -sha256 -copy_extensions copyall \
  -extfile <(printf "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth,serverAuth\n") \
  -out svc.crt
openssl verify -CAfile ca.crt svc.crt
```

Design rules that matter more than the commands:

- **Identity lives in the SAN** (URI for SPIFFE, DNS for hostnames). Authorise on it, never
  on the Common Name.
- **Short leaf lifetimes** (hours to days) with automated issuance replace revocation.
- **A dedicated trust store** per purpose: the mTLS CA must not be trusted for public web
  browsing, and public CAs must not be trusted for mTLS.
- **`copy_extensions copyall` copies whatever the requester asked for.** Fine in a lab; in a
  real CA, enforce an issuance policy (allowed SAN patterns, EKUs, maximum lifetime) — which
  is what step-ca, cloud private CAs and Vault/OpenBao roles provide.
- **Plan the PQC path**: internal PKI is where ML-DSA certificates arrive first, because you
  control both ends. Prototype an ML-DSA-65 or ML-DSA-87 issuing CA now (see
  [EXAMPLES.md](EXAMPLES.md#ml-dsa-and-slh-dsa-keys-signatures-certificates)) and measure
  handshake size and CPU on your real clients.

---

## Runbook: mass revocation or CA distrust

1. **Identify scope** from the inventory (CBOM / certificate inventory): which certificates
   come from the affected CA or were issued in the affected window.
2. **Trigger renewal** — ARI-aware clients may already have; force the rest
   (`certbot renew --force-renewal --cert-name …`, cert-manager `cmctl renew`).
3. **Switch CA if needed**: keep a second ACME CA configured and allowed in CAA in advance;
   switching is then a configuration change, not an emergency procurement.
4. **Verify from outside** with the probe above and the offline audit script.
5. **Post-incident**: record time-to-reissue per service; anything that needed a human is a
   backlog item before the next lifetime reduction.
