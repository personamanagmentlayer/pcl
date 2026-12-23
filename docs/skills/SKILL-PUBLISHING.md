# Publishing a skill

A skill is published to a **registry you configure** and found with
`pcl skill search`. There is no PCL marketplace service: no hosted
catalogue, no ratings or reviews, no curation, tiers or takedown process.
Everything on this page is what `pcl` does today; the advice under
[Recommendations](#recommendations) is advice, and nothing enforces it.

## The registry

`pcl registry init --backend <type>` writes the configuration every registry
and skill command reads (see `pcl registry --help`):

| Backend     | Stores in                                                                                                        | Search ranks with              |
| ----------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `memory`    | the process, nothing persists                                                                                    | BM25                           |
| `json-file` | one JSON file (`--db <path>`)                                                                                    | BM25                           |
| `sqlite`    | one SQLite file (`--db <path>`)                                                                                  | FTS5                           |
| `postgres`  | a PostgreSQL server (`--host`, `--database`, `--user`, `--pool-size`; the password from `PCL_REGISTRY_PASSWORD`) | a weighted `tsvector`          |
| `mongodb`   | a MongoDB server (`--uri`, without credentials, and `--database`)                                                | a text index (no fuzzy search) |

Search covers published artifacts only (ADR-074): a skill stored without
`--public` is not found by `pcl skill search`. The PostgreSQL and MongoDB
backends are tested against mocks and an in-memory driver, not a live server.

`pcl skill publish --backend <name>` and `pcl skill search --backend <name>`
name a backend of that configuration; without `--backend`, the default one.

## What `pcl skill publish` checks

```bash
pcl skill publish my-skill.md --package @acme/python --license MIT --tags python,testing --public
```

The skill is stored as `@acme/python/<name>` — `<name>` is its frontmatter
`name` — the reference `pcl skill install` resolves. Publishing that name
again adds a version to it.

It refuses, with exit 1:

- a publish without `--package @org/package` ("no scope"), or with a scope
  that is not two parts of lowercase letters, digits and hyphens — there is
  no unscoped publish (ADR-079);
- a publish under an organisation you are not a member of ("is not a member
  of organisation @org"). The first publish under an organisation nobody holds
  claims it for you; `pcl registry org show <org>` and `pcl registry org set
<org> <member>...` show and change who may publish there. An unclaimed
  organisation under which others' artifacts already exist cannot be claimed
  by publishing;
- a skill whose `name` cannot end a scoped name (lowercase letters, digits
  and hyphens);
- a skill that does not compile — the errors are listed;
- a skill whose frontmatter declares no `version`: the registry addresses
  every artifact by one, and `publish` does not invent it.

It stores the skill's source and, as metadata, its name, version and
description, `--author` (else the skill's), `--license` (else the skill's,
else `MIT`), `--tags`, the category, complexity and tools the frontmatter
declares, its dependencies, and the token and example counts the compiler
measured. `--public` publishes the artifact after creating it; without it,
the artifact is stored unpublished.

## Signing a version

```bash
pcl keygen acme-release                              # writes acme-release.ed25519.{key,pub}
pcl skill publish my-skill.md --package @acme/python --public \
  --signer acme-release --key-ed25519 acme-release.ed25519.key
```

`--signer` (a label, matched against `--trusted-signer`/
`skillSources.registry.signers` at load) and at least one of
`--key-ed25519`/`--key-ml-dsa-65` sign the version being published, over
`@acme/python/<name>@<version>` and the canonical SHA-256 of the published
text — the same mechanism `pcl sign` uses for personas (ADR-012), and the
same digest `pcl skill install` pins and the loader re-checks at every load.
The signature is frozen with that version: an installer consuming it later,
or a project whose `pcl.json` lists `@acme` under
`skillSources.registry.signers`, verifies it there without needing anything
else at fetch time (ADR-081 — reinforced signatures). `--signer` without a
key, or a key of the wrong algorithm, is refused before the publish reaches
the registry; a publish with neither is stored unsigned, as before.

SQLite and PostgreSQL registry backends refuse to store a signature rather
than silently drop it — publish signed to a `memory`, `json-file` or
`mongodb` backend instead, or import/export it (`pcl registry export` /
`import`), which carries the signature across backends that support it.

## Checks to run first

None of these is required by `publish`; each reports something it does not
check.

```bash
pcl skill validate my-skill.md --spec agentskills   # or --spec claude-code
pcl skill lint my-skill.md --strict                 # --strict: warnings fail
pcl skill test my-skill.md                          # examples and declared dependencies
pcl skill compile my-skill.md                       # hash and token count
pcl skill optimize my-skill.md --dry-run            # what the optimizer would save
```

`pcl skill lint` prints a quality score out of 100: 10 points off per error,
5 per warning, 1 per note, and bonuses for two or more examples, five or
more, one to five tools, and instructions of 500 to 5000 characters.

## Recommendations

- **Version** with semantic versioning (`1.2.0`): a breaking change to what
  the skill asks of a model is a major version.
- **License** explicitly. `MIT` and `Apache-2.0` are the usual permissive
  choices; a skill derived from another keeps that skill's license terms and
  names its source in the instructions.
- **Restrict tools** with `allowed-tools` to what the skill needs.
- **Give examples**: `pcl skill info` and the validators read them from
  `### heading` + fenced code blocks.
- **Name** it in lowercase words joined by single hyphens
  (`python-testing`): that is the Agent Skills rule, and
  `pcl skill export --format agentskills` refuses any other.

## See also

- [Skills Integration Guide](SKILLS_INTEGRATION_GUIDE.md) — how a persona composes a published skill: installed, or pinned from the registry
- [Skills CLI quick reference](../quickref/SKILLS-CLI-QUICK-REF.md) — every `pcl skill` subcommand
- [Skill authoring guide](SKILL-AUTHORING-GUIDE.md)
- [Agent Skills compatibility](AGENT-SKILLS-COMPATIBILITY.md)
