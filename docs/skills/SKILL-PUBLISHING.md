# Publishing a skill

A skill is published to a **registry you configure** and found with
`pcl skill search`. There is no PCL marketplace service: no hosted
catalogue, no ratings or reviews, no curation, tiers or takedown process.
Everything on this page is what `pcl` does today; the advice under
[Recommendations](#recommendations) is advice, and nothing enforces it.

## The registry

`pcl registry init --backend <type>` writes the configuration every registry
and skill command reads (see `pcl registry --help`):

| Backend     | Stores in                                                                                                        | Search and list                       |
| ----------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `memory`    | the process, nothing persists                                                                                    | yes                                   |
| `json-file` | one JSON file (`--db <path>`)                                                                                    | yes                                   |
| `sqlite`    | one SQLite file (`--db <path>`)                                                                                  | refused: queries are not built for it |
| `postgres`  | a PostgreSQL server (`--host`, `--database`, `--user`, `--pool-size`; the password from `PCL_REGISTRY_PASSWORD`) | refused: queries are not built for it |

`pcl skill publish --backend <name>` and `pcl skill search --backend <name>`
name a backend of that configuration; without `--backend`, the default one.

## What `pcl skill publish` checks

```bash
pcl skill publish my-skill.md --license MIT --tags python,testing --public
```

It refuses, with exit 1:

- a skill that does not compile — the errors are listed;
- a skill whose frontmatter declares no `version`: the registry addresses
  every artifact by one, and `publish` does not invent it.

It stores the skill's source and, as metadata, its name, version and
description, `--author` (else the skill's), `--license` (else the skill's,
else `MIT`), `--tags`, the category, complexity and tools the frontmatter
declares, its dependencies, and the token and example counts the compiler
measured. `--public` publishes the artifact after creating it; without it,
the artifact is stored unpublished.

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

- [Skills CLI usage](CLI-USAGE.md) — every `pcl skill` subcommand
- [Skill authoring guide](SKILL-AUTHORING-GUIDE.md)
- [Agent Skills compatibility](AGENT-SKILLS-COMPATIBILITY.md)
