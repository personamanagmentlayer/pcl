# Access control: what a persona may touch

**PCL governs a resource only when it is a capability argument typed as a
resource.** A model-produced path, URL or host crosses PCL's boundary in exactly
one place — a capability call, after its arguments are validated and before the
host's handler runs — and that is where `access { }` decides. PCL performs no
I/O: it never watches a file system, a network or a database. A resource your
handler reaches by other means (a path built inside the handler, a URL read from
a config file) is outside what PCL can see, and no rule applies to it. Design
capabilities so the resource is the argument.

This guide explains the model. The syntax is in the
[language reference](../reference/LANGUAGE.md#resource-authorization); the
refusals are in [ERROR-CODES](../reference/ERROR-CODES.md#e_semantic_066-access-ungoverned).

## Three classes of right — and only two are decidable

| Class         | Example                                                                                                      | Who decides                                            | What PCL guarantees                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| **Syntactic** | this path is under `/srv/project`; this URL's host is `api.acme.com`; this port is 443                       | **PCL**, a pure function, before the handler           | the rule is applied to the canonical value, exactly, every time                                           |
| **Stateful**  | this symlink stays inside the root; this host name resolves to a public address; this account owns record 42 | **your host**, with I/O, through a resolver            | the resolver **runs**, its verdict **binds**, its absence or failure **refuses** — not that it is correct |
| **Semantic**  | this request is off-topic for a billing assistant                                                            | **nobody**, exactly — a classifier, with an error rate | the verifier runs on the request before any model call, and its refusal binds                             |

The file keeps the three apart, and so do the prompt and the audit trail.

## Typing the argument is what makes it governable

```pcl
capability ReadFile {
  input { path: Path<read> }
  output { text: String }
}

persona Reader {
  intent: "Read the project's documentation"
  capabilities: [ReadFile]
  access {
    path {
      platform: posix
      allow read under "/srv/project/docs"
      deny suffix ".pem"
    }
  }
}
```

Had `path` been typed `String`, the `path { }` block would govern nothing, and
`pcl check` says so (`E_SEMANTIC_066`). The reverse holds too: a `Path` argument
with no `path { }` block is refused on every call — and the analyzer reports it
rather than letting the capability look usable.

## Default deny, and the order of the decision

For every resource argument: **canonicalise → deny rules → allow rules →
refuse**. A deny match refuses; an allow match permits; nothing matching
refuses; a kind with no block refuses. The refusal goes back to the model as a
`REFUSED:` result naming the rule, so it can correct itself; the handler is never
called. An allowed handler receives the **canonical** value — `/srv/project/a`
for `/srv/project/x/../a` — never the raw one, so it cannot reach a different
resource than the one authorized.

Canonicalisation is where such a feature is real or theatre. Traversal
(`../`), Windows aliases (`SECRET.TXT.`, `PROGRA~1`, `\\?\`), IP notations
(`http://2130706433` is `127.0.0.1`), look-alike hosts (`acme.com.evil.net`
never matches `.acme.com`), userinfo (`https://evil.net\@acme.com`) and
encoded separators (`%2F`) are all decided before any rule runs.

## Resolvers: what syntax cannot see

A rule that claims more than syntax can decide names a **resolver**:

```pcl
capability WriteReport {
  input { path: Path<write>, text: String }
  output { ok: Bool }
}

capability Fetch {
  input { target: Url }
  output { body: String }
}

persona Reporter {
  intent: "Write reports from public sources"
  capabilities: [WriteReport, Fetch]
  access {
    path {
      platform: posix
      allow write under "/srv/out" resolve_with "fs.realpath-inside-root"
    }
    url {
      allow host ".example.org" scheme ["https"]
      deny private_networks resolve_with "net.resolves-public"
    }
  }
}
```

PCL requires one for a path rule that permits writing and for
`deny private_networks` (`E_SEMANTIC_070`). The two above **ship with PCL** and
need nothing registered:

- `fs.realpath-inside-root` resolves the rule's `under` root and the target
  with `realpath`. A file not written yet is resolved through its nearest
  existing parent; a dangling link on the way is refused, because writing
  through it would create its target wherever it points. The comparison is
  segment by segment and case-exact.
- `net.resolves-public` resolves the host and refuses when **any** returned
  address is not public unicast — so a record set mixing a public and a
  private address is refused, since your handler's own lookup may pick either.

**Their limit, stated.** Both decide when the capability is called. A link
swapped, or a DNS answer changed, between that decision and the moment your
handler opens the file or connects is not seen (TOCTOU, DNS rebinding). Close
that window in the handler: open with `O_NOFOLLOW` / `openat2(RESOLVE_BENEATH)`
where the OS has them, connect to the address you resolved.

**Your own resolvers** live in the project, beside your capability
implementations, one file per id:

```text
capabilities/
  scope.billing-account.resolver.ts      # resolve_with "scope.billing-account"
  scope.ticket-owner.resolver.cap.json   # another language, over stdin/stdout
```

```typescript
// capabilities/scope.billing-account.resolver.ts
export default async function (request, { signal }) {
  // request.value is the canonical value; request.rule the rule asking.
  const owned = await accounts.isOwnedByCaller(request.value, { signal });
  return { verdict: owned ? 'allow' : 'deny' };
}
```

They are found by id only, confined to the folder exactly as a `fn`'s
implementation is, and `pcl check`, `pcl run`, `pcl eval` and the editor all
see them; an id nobody provides is `E_SEMANTIC_108`. An application embedding
PCL can also register its own:

```typescript
import { createRuntime, ResolverRegistry } from '@pcl/sdk/runtime';

const runtime = createRuntime({
  resolvers: new ResolverRegistry([
    {
      id: 'scope.billing-account',
      timeoutMs: 2_000,
      async resolve(request) {
        return { verdict: (await isOwned(request.value)) ? 'allow' : 'deny' };
      },
    },
  ]),
});
```

**One id, one source.** A project file or a host registration reusing a
built-in id — or one id defined by both a project and a host — is refused
(`E_SEMANTIC_109`), never resolved by precedence: nobody replaces a security
resolver PCL ships by accident. A resolver runs only after the syntax allowed
and can only narrow: a throw, a timeout, a malformed answer and an absent
resolver all **deny**.

## Scope: refusing a request before it costs anything

```pcl
persona Support {
  intent: "Billing support"
  access {
    topic { vocabulary ["billing", "invoices"] }
    subject: verified_by "scope.in-domain" on_request
  }
}
```

`scope.in-domain` is a verifier your host registers, exactly like a `verify { }`
contract's. It runs on the **incoming message**, before any provider call, and
receives the declared vocabulary. A request it fails — or that it cannot decide —
is refused with `PersonaRequestRefusedError` and is not remembered. A
`prohibited_behaviors` sentence about scope stays what it is: guidance to the
model, worded as guidance.

## Families narrow, never widen

A child persona may tighten what its ancestor allows, never extend it:
`under "/srv/project/docs"` under a parent's `under "/srv/project"` is accepted;
`under "/srv"` is refused (`E_SEMANTIC_072`), naming both rules. Deny rules and
request scopes accumulate down the family. An ancestor may declare the boundary
once and grant no capability itself; its descendants' capabilities consume it.

## The audit trail leaks nothing by default

Every decision emits `persona:access` — persona, capability, argument, kind,
rule, outcome, a SHA-256 digest of the value, the resolver, the duration. Never
the value: a path can be `~/.ssh/id_ed25519` and a URL can carry a token.
`audit_values: true` inside `access { }` is the explicit, file-declared opt-in.
Refusals are logged at `warn`, so a log pipeline alerting on warnings sees a
persona being asked for something its file does not grant.

## What to check before you trust it

- `pcl cmd "/persona explain <Persona>" --file <file>` (or `/persona explain
<Persona>` inside `pcl repl`) prints the effective table — kind, rule,
  effect, mode, predicate, resolver, origin — after inheritance. There is no
  bare top-level `pcl explain` command.
- `pcl eval` replays a persona with resolvers offline: script their verdicts
  with `resolvers: { "fs.realpath-inside-root": [{ "verdict": "allow" }] }`. A
  replay never runs the shipped resolvers for real, so it touches neither the
  filesystem nor DNS of the machine it runs on.
- A resolver is your code. PCL guarantees it is consulted and obeyed, not that
  it is right: test it against symlinks, mounts and DNS rebinding as you would
  any security control.

## Migration

`access { }` is new; a persona without one behaves as before, unless a
capability it grants takes a resource-typed argument — which only a new
capability can. A persona naming a resolver that is neither built in, in the
project, nor registered by the host is refused at load: that is by design, not
a regression. A host that registered its own `fs.realpath-inside-root` must
rename it — the built-in now owns that id.
