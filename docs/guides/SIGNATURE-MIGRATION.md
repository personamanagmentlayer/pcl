# Migration Guide: Re-signing for AST Version 2

**Applies to:** signatures written by `pcl sign` before interface `fn`
inheritance (ADR-040), i.e. every signature whose manifest says
`"astVersion": "1"`.

## What changed

A signed persona is verified against a **manifest**: the digest of its own
declaration, of each ancestor, and of each fragment it composes (ADR-012).
Since interfaces can declare `fn`s that every
implementer inherits, a persona's tools also come from its interfaces — and
under version 1 no manifest component covered an interface. Editing an
interface (adding a `fn`, widening a shape) changed what a signed persona could
invoke while its signature still verified.

Version 2 closes that gap: the manifest carries one `capability` component per
capability the persona may invoke, by implementation key
(`Searchable::search`, `Archivist::search`, `search`). `AST_DIGEST_VERSION` is
now `2`.

## What you see

Every version 1 signature now fails verification — as "re-sign", never as
tampering, and never accepted:

```text
$ pcl verify personas.pcl --signer release --key-ed25519 release.ed25519.pub
"reasons": [
  "signed against AST version 1, this runtime reads 2 — not tampering: version 2
   also signs every capability the persona may invoke, interface fns included
   (ADR-040): under version 1 an edited interface changed a signed persona while
   its signature still verified. Re-sign with the original signer's keys:
   `pcl sign personas.pcl --migrate --signer release --key-ed25519 <ed25519 private key>`"
]
```

A runtime created with `requireSignatures: true` refuses to load the persona
with the same reason, and `security verify` reports it.

## How to migrate

Run, with the **same signer label and the same private keys** that made the
signature:

```bash
pcl sign personas.pcl --migrate --signer release \
  --key-ed25519 release.ed25519.key \
  --key-ml-dsa-65 release.ml-dsa-65.key     # if the signature was hybrid
```

`--signature <file>` reads another signature file than `personas.pcl.sig`;
`--out <file>` writes somewhere else than the file it read.

The command re-signs every persona of the file under version 2 and reports,
for each one, `migrated` (from `1` to `2`) or `current` (already version 2,
left as it is). It writes the file once, all of it, or not at all.

### What the migration checks

A migration carries an existing approval to the new format; it never makes a
new one. It refuses — naming the reason and writing nothing — unless:

| Check                                                                                        | Why                                                                                                |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| The signature's version is one this runtime can migrate from (`1`)                           | An unknown or later version has no rule saying what its digests meant                              |
| `--signer` is the label the signature records                                                | A migration keeps the original signer                                                              |
| A private key is supplied for **every** algorithm the signature carries, and for no other    | A hybrid signature is never downgraded to classical; a new half would carry no proof of who signed |
| The old signature verifies under the public half of the keys supplied                        | Whoever migrates holds the original signer's keys: it is a re-sign, never a re-attribution         |
| Every component the old signature covered is unchanged, and nothing of those kinds was added | What was approved is what is there                                                                 |

A persona edited since it was signed — or one whose `fn` became an override,
whose compiled form changed with version 2 — is refused: review it and approve
it again with plain `pcl sign`.

### What you attest by migrating

The capabilities version 2 signs for the first time are listed under
`newlyCovered`:

```json
"Librarian": {
  "status": "migrated",
  "from": "1",
  "to": "2",
  "algorithms": ["ed25519", "ml-dsa-65"],
  "newlyCovered": [
    { "kind": "capability", "name": "Searchable::search", "digest": "…" }
  ]
}
```

The version 1 signature never covered them — that was the gap — so nothing can
prove they are what you approved back then. By migrating you attest them as
they are **now**. Read them first: `/persona explain Librarian` in
`pcl repl` shows each capability's key, origin and implementation file. If an
interface has changed in a way you did not approve, do not migrate.

Every capability the persona may invoke is listed, its own `fn`s included:
under version 1 a `fn`'s signature left the persona's declaration when it was
compiled into a capability, and no component digested it either. A persona
that may invoke no capability has an empty `newlyCovered`.

## Personas that compose a skill: re-sign (2026-12-19)

Before 2026-12-19, `pcl sign` left the fragments a persona composes
(`requires(…)`) out of its manifest, while the runtime digests every one. A
signature it wrote for such a persona never loaded under `requireSignatures`
("the persona is built from 2 component(s) and 1 were signed"), and `pcl verify`
passed it even after the skill's text changed. `pcl sign` now signs what
`pcl run` loads — each composed fragment (the text of a `skill X from "…"`
SKILL.md included) and ancestors from imported files — and `pcl verify` checks
the same.

Such an old signature now fails `pcl verify` by component count. It is not a
version change, so `--migrate` does not apply: review the persona and its
skills, then sign again with plain `pcl sign`.

## Parents and skills declared in a module: re-sign (2026-12-20)

Before 2026-12-20, the manifest looked a persona's parents and skills up again
by their bare name at the top level, and left out any it did not find. A
parent declared in a module (`extends Review::Base`), or a skill a persona or
its parent composes from a module, was not covered: editing it — a skill's
`verify` contract included — did not fail verification. Where a top-level
skill had the same name, that one was signed instead of the one that runs.

The manifest now covers exactly the parents and skills the persona is built
from, wherever they are declared, and a skill it cannot resolve refuses the
load. `pcl sign` also signs personas, teams and experiments declared inside a
module, each under its key (`Review::Base`) — the name `createRuntime({
signatures })` and `pcl run --signatures` look it up by.

A signature of a persona with a module parent or a module skill fails by
component; re-sign it with `pcl sign`. A persona whose parents and skills are
all top-level keeps its signature.

## For hosts that build signatures programmatically

`migrateSignature(old, actual, signer, privateKeys)` in
`src/security/signature.ts` is the function the command runs. It returns
`{ status: 'current' }`, `{ status: 'migrated', signature, newlyCovered }` or
`{ status: 'refused', reasons }`. `buildManifest` takes the new required
`capabilities` argument: one entry per `EffectivePersona.capabilities`
element, by key. Its `ancestors` are `EffectivePersona.ancestors`, named by
`EffectivePersona.ancestry` at the same index; its `fragments` are the
fragments the persona composes, each named by its key (`Review::Careful`) and
listed once.
