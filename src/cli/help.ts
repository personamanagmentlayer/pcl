/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — What `pcl --help` and `pcl <command> --help` print
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Each usage text names exactly the options its command takes in
 * `./surface.ts`, and no other: `tests/grammar/commands-ebnf-conformance.test.ts`
 * reads both. `pcl run --help` once advertised a `--persona` option that
 * `pcl run` never had.
 */

/** `pcl <command> --help`, per command (after aliases). */
export const COMMAND_HELP: Readonly<Record<string, string>> = {
  parse: `Usage: pcl parse <file> [-o <file>] [-f json|pretty] [-q]

Parse a PCL file and print its AST. Reports parse errors with their span.
  -o, --output   write the AST to this file instead of stdout
  -f, --format   json, or pretty (default)
  -q, --quiet    print only the summary line`,
  lex: `Usage: pcl lex <file> [-f json|pretty] [-q]

Print the token stream of a PCL file. \`tokenize\` is the same command.
  -f, --format   json, or pretty (default)
  -q, --quiet    print only the summary line`,
  check: `Usage: pcl check <file> [<file>...] [--strict] [--offline] [--locked]

Parse and analyse PCL files (.pcl, .yaml, .yml, .json, .md). Prints every
diagnostic with its code and span. Exit 1 when any file has an error.
  --strict   treat warnings as errors
Remote skills (pcl.json skillSources, ADR-081): fetched once, before the
program is loaded. --offline fetches nothing; --locked refuses any new or
changed pin in pcl-lock.json, and a missing lock.`,
  fmt: `Usage: pcl fmt <file> [-o <file>] [-q]

Format a PCL file in the standard style. Rewrites the file in place unless
-o is given. \`format\` is the same command.
  -o, --output   write the formatted source to this file instead
  -q, --quiet    say nothing when the file is already formatted`,
  stamp: `Usage: pcl stamp <file> [--persona <name>] [--date <date>] [-q]

Write a persona's meta { modified } in a .pcl file (ADR-085): the literal is
replaced, or the entry added to its meta { }, or a meta { } added to the
persona. Nothing else in the file changes, created is never written, and the
result is checked first: a stamp that would not compile is refused, the file
untouched. No compilation, load or run ever writes meta { } — only this.
  --persona   the persona to stamp; required when the file declares several
  --date      the date to write, RFC 3339 (2026-12-20 or 2026-12-20T09:30:00Z);
              default today, in UTC
  -q, --quiet print nothing on success
A <file>.sig beside the file no longer verifies afterwards: meta { } is part
of the signed declaration. Run pcl sign again.`,
  gen: `Usage: pcl gen <file> [-t <target>] [-o <file>] [--persona <name>] [--offline] [--locked]

Generate an artefact from a PCL file. -t prompt writes the system prompt the
runtime sends, byte for byte: one per persona, one per variant.
  -t, --target      prompt (default) | typescript | javascript | json | yaml | markdown | python
  -o, --output      write to this file instead of stdout (-t python: the module is
                    named after it, and the name must be a Python identifier)
  --persona         with -t prompt: emit this persona alone
\`generate\` is the same command.
Remote skills (pcl.json skillSources, ADR-081): fetched once, before the
program is loaded. --offline fetches nothing; --locked refuses any new or
changed pin in pcl-lock.json, and a missing lock.`,
  run: `Usage: pcl run <file> [--workflow <name>] [--input <text> | --input-file <path>]
               [--image <file>]...
               [--provider <type>] [--provider-name <name>=<type>]...
               [--model <model>] [--tier <tier>=<model>]...
               [--request <key>=<value>]... [--caller <id>]
               [--observations <file>]
               [--verifiers <path|id=builtin[:args]>]...
               [--workspace <dir>]
               [--approver-role <role>]... [--allow-agent-approval] [--allow-autonomous]
               [--audit <dir>] [--checkpoints] [--checkpoint-retention <duration>]
               [--resume <runId>] [--strict] [--json] [-q]
               [--signatures <file.sig>]... [--trusted-signer <label>=<pub>]...
               [--require-hybrid] [--offline] [--locked]

Run a workflow, with a provider taken from the environment.
  --signatures <file.sig>   the detached signatures pcl sign wrote (repeatable);
                            given, every persona the program loads must verify,
                            and a risk: critical persona never loads without one
  --trusted-signer <label>=<public-key.pem>
                            a public key trusted for that signer (repeatable;
                            name the label twice for both halves of a hybrid
                            pair); a private key is refused
  --require-hybrid          refuse a signature without its post-quantum half
  --checkpoints             record this run's checkpoint under
                            <project>/.pcl/checkpoints (ADR-055), so a crash,
                            a provider outage or Ctrl+C can be carried on
                            later with --resume; off by default
  --checkpoint-retention <n>ms|s|m|h
                            how long a checkpoint is kept after its last
                            write (default 24h)
  --resume <runId>          resume that run from its checkpoint instead of
                            starting a new one; refused together with
                            --workflow, --input or --input-file, which a
                            resumed run reads from its own checkpoint.
                            Implies --checkpoints; a run given --image must
                            be resumed with the same images
  --image <file>            a PNG, JPEG or WebP image sent with the input to
                            every persona and team the workflow invokes
                            (repeatable, at most 20, 5 MiB each); each must
                            have a provider that declares vision, or the run
                            is refused before its first step
Exit codes: 0 done, 1 failed, 2 usage/configuration, 130 cancelled.
Remote skills (pcl.json skillSources, ADR-081): fetched once, before the
program is loaded. --offline fetches nothing; --locked refuses any new or
changed pin in pcl-lock.json, and a missing lock.`,
  eval: `Usage: pcl eval <suite.json> [--json] [--audit <dir>]
                [--signatures <file.sig>]... [--trusted-signer <label>=<pub>]...
                [--require-hybrid] [--observations <file>] [--offline] [--locked]

Run an offline evaluation suite. No API key is used: every turn is scripted.
--observations appends one pcl.observation.v1 line per verified outcome of
every case, marked source "eval" — pcl fit leaves them out unless asked
to include them: scripted answers are not what a provider does.
A replay gets no exemption from what a risk level requires: --audit,
--signatures, --trusted-signer and --require-hybrid are read as pcl run reads
them, and a risk: critical case loads only with them.
Remote skills (pcl.json skillSources, ADR-081): fetched once, before the
program is loaded. --offline fetches nothing; --locked refuses any new or
changed pin in pcl-lock.json, and a missing lock.`,
  fit: `Usage: pcl fit --observations <file.jsonl> --kind route|weights|calibration
               --subject <name> --out <table.json>
               [--candidates <a,b>] [--members <a,b>] [--min-samples <n>]
               [--floor <percent|bp>] [--include-eval] [--force]

Learn a pinned table offline from pcl.observation.v1 lines (ADR-067): the same
observations, in any order, give the same file, byte for byte. Prints the
digest and the table("…", sha256: "…") line to pin it with.
  --observations  the observation file (JSON Lines); not followed if a link
  --kind          route (a persona's providers per topic), weights (a team's
                  members), calibration (measured confidence per provider)
  --subject       the persona, team or persona the lines are about
  --candidates    route: the providers, in the order the persona declares them
  --members       weights: the members, in the order the team declares them
  --min-samples   observations a cell needs before its data decides (30)
  --floor         weights: the least weight a member gets (5%); never lower
                  than the floor of the table it replaces
  --include-eval  use scripted (source: eval) lines too; off by default
  --out           where to write the table; an existing one needs --force
  --force         replace an existing table (review it with pcl table diff)
Exit codes: 0 written, 1 the data cannot support the fit, 2 usage or file.`,
  table: `Usage: pcl table diff <before.json> <after.json>

Show what a new pinned table decides differently from the old one — per
topic, member or provider — with the counts and bounds behind each change.
Both tables are checked as pcl run checks them.`,
  experiment: `Usage: pcl experiment report --observations <file.jsonl> --experiment <name>
                         [--min-samples <n>] [--include-eval] [--json]

Per arm: calls, pass rate and its 95% Wilson interval. A difference between
two arms is established only when the intervals do not overlap and both arms
reach --min-samples (30). No p-value, and no arm is promoted: that is an edit
of the file.`,
  audit: `Usage: pcl audit verify <dir> [--signer <label> --key-ed25519 <pub> --key-ml-dsa-65 <pub>] [--require-sealed] [--json]
       pcl audit seal   <dir> --signer <label> --key-ed25519 <key> [--key-ml-dsa-65 <key>] [--json]
       pcl audit purge  <dir> --signer <label> --key-ed25519 <key> [--key-ml-dsa-65 <key>] [--json]

Verify a sealed audit log, sign its head, or apply the retention it declares
with a signed purge record (ADR-029). Exit 1 when the log does not verify.`,
  keygen: `Usage: pcl keygen [prefix] [--json]

Write an Ed25519 and an ML-DSA-65 key pair. ML-DSA-65 needs OpenSSL 3.5.`,
  sign: `Usage: pcl sign <file> --signer <label> [--key-ed25519 <f>] [--key-ml-dsa-65 <f>] [--out <f>] [--json]
       pcl sign <file> --migrate --signer <label> --key-ed25519 <f> [--key-ml-dsa-65 <f>]
                [--signature <f>] [--out <f>] [--json] [--offline] [--locked]

Sign every persona in a file, detached. Both halves are produced by default.

--migrate re-signs a signature taken under an earlier AST version (pcl verify
says "signed against AST version 1"), with the original signer's private keys
and over the file as it is now. It refuses, writing nothing, unless the old
signature verifies under those keys and everything it signed is unchanged;
what the new version signs for the first time is listed as newlyCovered.
Remote skills (pcl.json skillSources, ADR-081): fetched once, before the
program is loaded. --offline fetches nothing; --locked refuses any new or
changed pin in pcl-lock.json, and a missing lock.`,
  verify: `Usage: pcl verify <file> --signer <label> [--key-ed25519 <f>] [--key-ml-dsa-65 <f>]
                  [--signature <f>] [--require-hybrid] [--json]

Check a file against its detached signature.`,
  repl: `Usage: pcl repl [file] [--file <file>] [--watch] [--verifiers <path|id=builtin[:args]>]...
                [--tier <tier>=<model>]... [--provider <type>] [--model <model>]
                [--provider-name <name>=<type>]...
                [--approver-role <role>]... [--allow-agent-approval] [--audit <dir>]
                [--checkpoints] [--checkpoint-retention <duration>] [-q]
                [--signatures <file.sig>]... [--trusted-signer <label>=<pub>]...
                [--require-hybrid] [--offline] [--locked]

Start an interactive session accepting both commands and PCL source.
  --signatures, --trusted-signer, --require-hybrid
                          as for pcl run: every persona the session loads,
                          by .load or --watch too, must verify
  --file <file>           the program to load (the same as [file]; give one)
  --watch                 reload the file on every save
  --checkpoints           keep the workflow checkpoint store under
                          <project>/.pcl/checkpoints open (ADR-055), so
                          "/persona snapshot load <runId>" can resume a run
                          another process left unfinished; off by default
  --checkpoint-retention <n>ms|s|m|h
                          how long a checkpoint is kept after its last write
                          (default 24h)
  --provider-name <name>=<type>
                          register a provider the file names by provider: "<name>"
                          (repeatable); its key comes from the environment
  --verifiers <id>=builtin[:<args>] | <path>
                          register a verifier gate(...) or verify { } binds by
                          id (repeatable): a builtin (output.no-secrets,
                          output.tool-allowlist), or a path to a JSON file of
                          process/container verifiers
  --approver-role <role>  a role you hold, self-attested (repeatable): an
                          approval naming role("<role>") is asked at the prompt
  --allow-agent-approval  the host's opt-in to agent(Persona) deciders (ADR-038);
                          without it, a file whose approval names agent(…) is
                          refused at load
  --audit <dir>           write the sealed audit log there (pcl audit verify)
Once started, ".help" lists the session's own commands, including
".provider <name> <type>", ".verifier <id> builtin[:<args>]" and ".examples".
Remote skills (pcl.json skillSources, ADR-081): fetched once, before the
program is loaded. --offline fetches nothing; --locked refuses any new or
changed pin in pcl-lock.json, and a missing lock.`,
  cmd: `Usage: pcl cmd <command...> [--file <file>] [--verifiers <path|id=builtin[:args]>]...
               [--tier <tier>=<model>]...
               [--provider <type>] [--provider-name <name>=<type>]...
               [--model <model>] [--approver-role <role>]...
               [--allow-agent-approval] [--audit <dir>]
               [--checkpoints] [--checkpoint-retention <duration>] [--json] [-q]
               [--signatures <file.sig>]... [--trusted-signer <label>=<pub>]...
               [--require-hybrid] [--offline] [--locked]

Run one persona command and exit. Exit 0 done, 1 refused, 2 usage/configuration.
\`pcl /persona <...>\` is the same surface written as the command itself. A word
of the command that starts with one "-" (-Auditor) is part of the command,
unless it is -q; write the whole line as one argument to be sure.
Remote skills (pcl.json skillSources, ADR-081): fetched once, before the
program is loaded. --offline fetches nothing; --locked refuses any new or
changed pin in pcl-lock.json, and a missing lock.`,
  init: `Usage: pcl init [name] [--force] [--description <text>] [--author <name>] [--license <id>] [-v]

Initialise a new PCL project: writes pcl.json and src/index.pcl.
  --force     overwrite an existing pcl.json
  -v, --verbose   print each path read or written, and why a file was skipped

This command WRITES FILES. It does nothing when --help is given.`,
  build: `Usage: pcl build [--config <path>] [--target <target>] [--watch] [-v] [--offline] [--locked]

Build the project described by pcl.json, into the output directory it names.
  -t, --target   prompt | json | yaml | typescript | markdown | python (default: pcl.json's targets)
  --watch        rebuild on every change under the source directory, until Ctrl+C

This command WRITES FILES. It does nothing when --help is given.
Remote skills (pcl.json skillSources, ADR-081): fetched once, before the
program is loaded. --offline fetches nothing; --locked refuses any new or
changed pin in pcl-lock.json, and a missing lock.`,
  install: `Usage: pcl install [packages...] [--config <path>] [--save] [--save-dev] [--production] [--update] [--env <env>] [--allow-unpublished] [-v] [--offline] [--locked]

Install the dependencies pcl.json declares, or the packages named.

With an existing pcl-lock.json, installs the locked versions and refuses a
package whose downloaded content no longer matches the locked integrity,
instead of silently resolving to whatever the registry serves now.
  --update       re-resolve every dependency against the registry and
                 rewrite the lock, instead of installing what it already locks

Only published versions are installed, with the source they were published
with. A draft (an artifact not published) is refused in prod and staging, and
installed with a warning in dev.
  --env          dev | staging | prod; PCL_ENV otherwise, prod by default
  --allow-unpublished
                 install a draft in any environment, with the same warning

This command WRITES FILES. It does nothing when --help is given.
Remote skills (pcl.json skillSources, ADR-081): fetched once, before the
program is loaded. --offline fetches nothing; --locked refuses any new or
changed pin in pcl-lock.json, and a missing lock.`,
  registry: `Usage: pcl registry <subcommand> [args]

  init --backend <type>  Initialise a registry configuration
                         [--scope global|local] [--db <path>] [--host <address>]
                         [--port <n>] [--database <name>] [--user <name>]
                         [--pool-size <n>] [--uri <uri>] [--collection-prefix <p>]
                         [--force]
  create <file>          Create an artifact from a PCL file
                         [--backend <name>] [--publish] [--dry-run] [--force]
  search <query>         Search the published artifacts, most relevant first
                         [--backend <name>] [--type <type>] [--tags <list>] [--author <name>]
                         [--field <field>]... [--include-yanked]
                         [--limit <n>] [--offset <n>] [-f <format>]
  list                   List artifacts
                         [--backend <name>] [--type <type>] [--published]
                         [--include-deleted] [--include-yanked] [--sort <field>]
                         [--order asc|desc] [--limit <n>] [--offset <n>] [-f <format>]
  info <id|slug>         Show artifact details [--backend <name>]
                         [--artifact-version <v>] [--show-source] [-f <format>]
  publish <id|slug>      Publish an artifact [--backend <name>] [--force]
  delete <id|slug>       Delete an artifact [--backend <name>] [--purge] [--force]
  restore <id|slug>      Restore a soft-deleted artifact [--backend <name>]
  reindex                Rebuild the configured search engine's index
                         (registry.search) from the registry [--backend <name>]
  yank <id|slug>@<v>     Withdraw a published version from new installs, keeping
                         it readable [--backend <name>] [--reason <text>] [--unyank]
  org show <org>         Show the members of an organisation [--backend <name>] [-f <format>]
  org set <org> <id>...  Replace its members: who publishes under @org/ [--backend <name>]
  account list           List the HTTP server's accounts [--backend <name>] [-f <format>]
  account delete <id>    Erase an account, moving the artifacts it owns
                         [--backend <name>] [--reassign-to <id>] [--force]
  audit list             Read the registry audit trail, newest first
                         [--backend <name>] [--artifact <id>] [--principal <id>]
                         [--action <action>] [--since <iso>] [--until <iso>]
                         [--limit <n>] [--offset <n>] [-f <format>]
  audit purge            Remove the entries past the retention window
                         [--backend <name>] [--force]
  report list            Read the abuse reports accounts filed over HTTP, newest
                         first, with the number still open [--backend <name>]
                         [--artifact <id>] [--status open|resolved]
                         [--limit <n>] [--offset <n>] [-f <format>]
  report resolve <id>    Close a report [--backend <name>] --note <text>; the
                         artifact is not changed (withdraw a version with yank)
  report forget          Set to null now the reporter of every report resolved
                         more than 180 days ago [--backend <name>]
  export <file>          Export a registry, any backend
                         [--backend <name> | --db <path>] [--include-versions]
                         [--include-deleted] [--compress] [--pretty]
  import <file>          Import a file into a registry, any backend
                         [--backend <name> | --db <path>] [--merge] [--skip-duplicates] [--compressed]

  <type> is persona, team, workflow or skill; <format> is json, yaml, table, list or pretty.
  --field: name, description, tags, skills, keywords or source (repeatable; default: all but source).
  --sort: name, createdAt (default), updatedAt, downloads, stars or views.
  --artifact-version: show that version of the artifact. Not --version, which
  stands alone and prints pcl's own.
  --host, --port, --pool-size configure a postgres backend; --database and
  --user a postgres or mongodb one; --uri and --collection-prefix a mongodb one;
  --db a json-file or sqlite one. Given to another backend they are refused.
  The database password is read from PCL_REGISTRY_PASSWORD, never an option.
  With -f json or -f yaml, stdout is the document alone; status goes to stderr.`,
  skill: `Usage: pcl skill <subcommand> [args]

  create <name>     Write a new SKILL.md from a template
                    [--template <type>] [--description <text>] [--category <name>]
                    [--tools <list>] [--complexity <level>] [--author <name>] [-o <dir>]
  wizard            Interactive skill creation
  import <source>   Import skill(s) from SKILL.md [-o <dir|file.pcl>] [--recursive] [--dry-run] [-v]
  export <source>   Write a skill (SKILL.md or .pcl) in another format
                    [-o <path>] [-f claude-code|agentskills|pcl] [--validate]
  convert <source>  Convert between a SKILL.md and a .pcl, read back to prove nothing was lost
                    [-o <path>] [-f claude-code|agentskills|pcl]
  sync <file> <file> Make two files of one skill the same skill: the newer rewrites the other
                    [--check] [-f claude-code|agentskills|pcl]
  report <name>     Say where an abuse report is filed (the HTTP API); files nothing here
                    --reason "…" [--backend <name>]
  stats <name>      Registry figures for a published skill: versions, downloads, views, stars
                    [--backend <name>] [-f json|yaml]
  validate <source> Validate a skill against the specification
                    [--spec agentskills|claude-code] [--recursive] [--strict] [-v]
  lint <file>       Lint a skill for quality [--strict]
  compile <file>    Compile a skill, print its hash and metadata [-o <file>] [-f <format>] [-v]
  optimize <file>   Rewrite a skill to spend fewer tokens [-o <file>] [--aggressive] [--dry-run]
  test <file>       Check a skill's examples and dependencies
                    [--example <n>] [--composition] [--benchmark] [--directory <dir>] [-v]
  list              List discovered skills [-v]
  info <name|path>  Show skill details [-v]
  install <ref>     Install a skill from the registry or stdlib
                    [--backend <name>] [--directory <dir>] [--force]
  publish <file>    Publish a skill as @org/package/<name>: --package @org/package
                    is required, and the first publish under @org claims it
                    [--backend <name>] [--public] [--tags <list>] [--author <name>] [--license <id>]
                    [--signer <label>] [--key-ed25519 <key>] [--key-ml-dsa-65 <key>]
  search [query]    Search published skills
                    [--backend <name>] [--category <name>] [--tools <list>] [--complexity <level>]
                    [--tags <list>] [--limit <n>] [--offset <n>] [-f <format>]

A directory given to import or validate is searched for SKILL.md files at
every depth.`,
  serve: `Usage: pcl serve mcp <file> [--provider <type>] [--model <model>]
                     [--provider-name <name>=<type>]...
                     [--tier <tier>=<model>]... [--verifiers <path|id=builtin[:args]>]...
                     [--workspace <dir>] [--strict] [--max-message-bytes <n>]
                     [--signatures <file.sig>]... [--trusted-signer <label>=<pub>]...
                     [--require-hybrid] [--audit <dir>]
                     [--approve-via-client [--approver-role <role>]...]
                     [--allow-agent-approval]
       pcl serve http [--host <address>] [--port <n>] [--backend <name>]
       pcl serve http --program <file> --allow <kind>:<name>... --audit <dir>
                      --server-token-budget <n> --invocation-token-budget <n>
                      [--caller-token-budget <n>] [--caller-budget-window <duration>]
                      [--caller-rate <n>] [--timeout <duration>]
                      [--max-concurrent <n>] [--max-concurrent-per-caller <n>]
                      [--max-concurrent-provider-calls <n>]
                      [--max-image-bytes <n> [--max-images <n>]]
                      [--provider <type>] [--provider-name <name>=<type>]...
                      [--model <model>] [--tier <tier>=<model>]...
                      [--verifiers <path|id=builtin[:args]>]...
                      [--workspace <dir>] [--strict]
                      [--signatures <file.sig>]... [--trusted-signer <label>=<pub>]...
                      [--require-hybrid] [--offline] [--locked]

--signatures, --trusted-signer and --require-hybrid are read as pcl run reads
them: given, every persona the program loads must verify, and a risk: critical
persona never loads without them. For http, they need --program.

mcp   Compile <file> and serve its personas, teams and workflows to an MCP
      client over stdio (protocol 2025-06-18 or 2024-11-05). stdout carries
      protocol messages only; diagnostics go to stderr. Without a provider
      key, only the discovery tools are offered. Stops when the client closes
      stdin, or on Ctrl+C. A message is read whole, up to --max-message-bytes
      (default 4 MiB): raise it for calls carrying larger images.
      --audit <dir> writes the sealed audit log, as for pcl run: a persona at
      risk high or above is refused at load without one. stdio is the
      protocol, so no terminal is asked: --approve-via-client puts each
      approval to the client's user (MCP elicitation, 2025-06-18), with the
      roles --approver-role declares, self-attested and pseudonymised under
      PCL_AUDIT_SALT. It trusts the client to show the question to a human
      and not to its model; without it, a program that needs a human
      decision is refused at load. --allow-agent-approval opens agent(P)
      deciders, as for pcl run.
http  Start the HTTP registry server. Listens on 127.0.0.1:3000 unless
      --host/--port say otherwise. Refuses to start without JWT_SECRET unless
      NODE_ENV=development or test. The operator surfaces (profiler, costs,
      SLOs, detailed health) need PCL_HTTP_OPERATOR_USERNAME, _EMAIL and
      _PASSWORD; without them they answer 403. The agent route, when a host
      enables it, needs the separate PCL_HTTP_AGENT_OPERATOR_USERNAME,
      _EMAIL and _PASSWORD.
      With --program, it also mounts POST /api/v1/execute (ADR-049): the
      executor account (PCL_HTTP_EXECUTOR_USERNAME, _EMAIL, _PASSWORD) runs
      the targets --allow lists (<persona|team|workflow>:<name>, repeatable)
      within --server-token-budget and --invocation-token-budget (tokens,
      required), --caller-token-budget per --caller-budget-window (default
      the server budget per 1h), --caller-rate executions per minute
      (default 30), --timeout (default 60s), --max-concurrent (default 8)
      and --max-concurrent-per-caller (default 2); every execution's
      provider calls share --max-concurrent-provider-calls slots (default
      16), reported as pcl_scheduler_*. --max-image-bytes opens
      images on the route — the decoded bytes every image of one request may
      take together — and --max-images bounds their count (default 20);
      without it, a body carrying images is refused. Every call is journalled
      in --audit <dir>, keyed by PCL_AUDIT_SALT. JWT_SECRET is required in
      every environment, and beyond 127.0.0.1 the server terminates TLS 1.3
      itself from PCL_HTTP_TLS_CERT and PCL_HTTP_TLS_KEY, or refuses to start.
      A <duration> is <n>ms, <n>s, <n>m or <n>h.

Secrets are read from the environment only: the provider's (see pcl help,
under --provider-name), JWT_SECRET, PCL_HTTP_OPERATOR_PASSWORD,
PCL_HTTP_AGENT_OPERATOR_PASSWORD, PCL_HTTP_EXECUTOR_PASSWORD, PCL_AUDIT_SALT.
Exit codes: 0 stopped, 1 failed, 2 usage or configuration error.
Remote skills (pcl.json skillSources, ADR-081): fetched once, before the
program is loaded. --offline fetches nothing; --locked refuses any new or
changed pin in pcl-lock.json, and a missing lock.`,
  completion: `Usage: pcl completion [--shell bash|zsh|fish|powershell] [-v]

Print a shell completion script.`,
  version: `Usage: pcl version

Print the version. \`pcl --version\` is the same thing.`,
};

export const HELP = `
Usage: pcl <command> [arguments] [options]

Every option belongs to the command it follows; \`pcl <command> --help\` lists
them. An option a command does not take is refused (exit 2), never ignored.
The formal grammar of this command line is src/grammar/commands.ebnf.

Commands:
  parse <file>       Parse a PCL file and show AST
  lex <file>         Tokenize a PCL file
  check <file>...    Type check PCL files (semantic analysis)
  fmt <file>         Format a PCL file in place (standard style)
  stamp <file>       Write a persona's meta { modified } (today, or --date)
  gen <file>         Generate code from a PCL file
  run <file>         Run a workflow with a provider from the environment
  eval <suite.json>  Run an offline evaluation suite
  audit <action> <dir> Verify, seal or purge a sealed audit log
  fit                Learn a pinned table offline from observations (--out)
  table diff <a> <b> Show what a new pinned table decides differently
  experiment report  Compare an experiment's arms from observations
  keygen [prefix]    Generate signing key pairs (Ed25519 and ML-DSA-65)
  sign <file>        Sign every persona in a file, detached (--signer required)
  verify <file>      Check a file against its signature (--signer required)
  repl [file]        Start an interactive session (commands and PCL source)
  cmd <command>      Run one command and exit (exit 1 if it is refused)
  /persona <...>     Same thing, written as the command itself
  serve mcp <file>   Serve a file's personas to an MCP client over stdio
  serve http         Start the HTTP registry server (127.0.0.1:3000); with
                     --program, also the execution route (ADR-049)

  Project Commands:
  init [name]        Initialize a new PCL project
  build              Build PCL project according to pcl.json
  install [packages] Install dependencies

  Registry Commands:
  registry init              Initialize a registry configuration
  registry create <file>     Create artifact from PCL file
  registry search [query]    Search for artifacts
  registry list              List artifacts
  registry info <id|slug>    Show artifact details
  registry publish <id|slug> Publish an artifact
  registry delete <id|slug>  Delete an artifact
  registry restore <id|slug> Restore a soft-deleted artifact
  registry reindex           Rebuild the search engine's index
  registry yank <id|slug>@<v> Withdraw a version from new installs
  registry org show|set      Who publishes under an @org/ scope
  registry account list|delete Administer the HTTP server's accounts
  registry report list|resolve|forget Read and resolve abuse reports
  registry export <file>     Export a registry to a file
  registry import <file>     Import a file into a registry

  Skill Commands:
  skill create <name>        Write a new SKILL.md from a template
  skill wizard               Interactive skill creation wizard
  skill import <source>      Import skill(s) from SKILL.md format
  skill export <source>      Export skill to SKILL.md format
  skill convert <source>     Convert between SKILL.md and .pcl without loss
  skill sync <file> <file>   Keep a skill's two files the same skill
  skill stats <name>         Registry figures for a published skill
  skill report <name>        Where to file an abuse report on a skill
  skill validate <source>    Validate skill against specification
  skill lint <file>          Lint skill for best practices and quality
  skill compile <file>       Compile a skill and print its hash and metadata
  skill optimize <file>      Rewrite a skill to spend fewer tokens
  skill test <file>          Check a skill's examples and declared dependencies
  skill list                 List all discovered skills
  skill info <name|path>     Show detailed skill information
  skill install <ref>        Install a skill from the registry or stdlib
  skill publish <file> --package @org/pkg  Publish a skill as @org/pkg/<name>
  skill search [query]       Search the registry for published skills

  completion                 Generate a shell completion script
  version                    Show version information
  help                       Show this help message

Anywhere:
  -h, --help             Show the help of the command, and run nothing
  --version              Show the version (alone: pcl --version)
  --no-color             Disable colored output

Output (parse, lex, fmt, gen, skill):
  -o, --output <file>    Output file
  -f, --format <format>  parse, lex: json, pretty. registry search/list/info,
                         skill compile/search: json, yaml, table, list, pretty.
                         skill export: claude-code (default), agentskills, pcl;
                         skill convert, sync: the same three; skill stats: json, yaml
  -t, --target <target>  gen: prompt, typescript, javascript, json, yaml, markdown, python.
                         build: prompt, json, yaml, typescript, markdown, python
  --persona <name>       gen -t prompt: emit this persona alone
                         (default: every persona the file declares)
  -q, --quiet            Suppress output (parse, lex, fmt, run, repl, cmd)
  -v, --verbose          Verbose output (build, install, completion, skill)
  --strict               Treat warnings as errors (check, run, serve, skill lint,
                         skill validate)
  --recursive            skill import, validate: search a directory at every depth
                         (default: <dir>/<name>/SKILL.md and <dir>/<group>/<name>/SKILL.md)
  --validate             skill export: validate the document and read it back first
  --check                skill sync: report a difference, write nothing (exit 1)
  --json                 Machine-readable output (eval, run, cmd, audit, keygen,
                         sign, verify)
  --offline              Fetch no remote skill (check, gen, run, eval, sign, repl,
                         cmd, build, install, serve); PCL_OFFLINE=1 is the same
  --locked               Refuse any new or changed remote-skill pin, and a missing
                         pcl-lock.json (the same commands; for CI)

Signing (sign, verify, audit):
  --signer <label>       Who signs, and whose key a verification matches
  --key-ed25519 <file>   Ed25519 key (private to sign, public to verify)
  --key-ml-dsa-65 <file> ML-DSA-65 key; needs OpenSSL 3.5 (Node 24+)
  --require-hybrid       verify, and a run given --signatures: fail unless the
                         post-quantum half verifies too
  --approve-via-client   serve mcp: ask each approval of the MCP client's user
                         through elicitation (self-attested; needs PCL_AUDIT_SALT)
  --signatures <file>    run, eval, serve, repl, cmd: the detached signatures pcl
                         sign wrote (repeatable). Given, every persona loaded
                         must verify; a risk: critical persona needs one
  --trusted-signer <label>=<public-key.pem>
                         run, eval, serve, repl, cmd: a public key trusted for that
                         signer (repeatable); a private key is refused
  --require-sealed       audit verify: fail when entries follow the last anchor
  --out <file>           Where pcl sign writes (default <file>.sig; with
                         --migrate, the signature it read)
  --signature <file>     Where pcl verify and pcl sign --migrate read
                         (default <file>.sig)
  --migrate              sign: re-sign an earlier AST version's signature
                         with the original signer's keys

Session (repl, cmd):
  --file <path>          Program to load before the first command
  --watch                Hot-reload that file on every save (repl)
  --approver-role <role> A role you hold, as for pcl run (repeatable)
  --allow-agent-approval The host's opt-in to agent(Persona) deciders, as for pcl run
  --audit <dir>          The sealed audit log the session writes, as for pcl run
  --checkpoints          Keep <project>/.pcl/checkpoints open (ADR-055), as for
                         pcl run, so "/persona snapshot load <runId>" can resume
                         a run another process left unfinished; off by default
  --checkpoint-retention <n>ms|s|m|h
                         How long a checkpoint is kept after its last write,
                         as for pcl run (default 24h)
  --json                 Print the whole CommandResult (cmd)
                         Exit codes: 0 done, 1 refused, 2 usage/configuration.

Run (run; --provider, --provider-name, --model, --tier, --verifiers also repl,
cmd, serve mcp, serve http):
  --workflow <name>      Workflow to run (required if the file declares several)
  --input <text>         Workflow input
  --input-file <path>    Read the workflow input from a file
  --image <file>         Send a PNG, JPEG or WebP image with the input
                         (repeatable)
  --provider <type>      The provider to run with; without it, anthropic, then
                         openai, whichever has its API key set
  --provider-name <name>=<type>
                         Register a provider a file names by provider: "<name>"
                         or in a providers { } block (repeatable). A name given
                         twice, or a type whose environment is incomplete, is
                         refused.
                         <type> and what it reads from the environment:
                           anthropic  ANTHROPIC_API_KEY
                           openai     OPENAI_API_KEY
                           gemini     GOOGLE_API_KEY
                           mistral    MISTRAL_API_KEY
                           deepseek   DEEPSEEK_API_KEY
                           groq       GROQ_API_KEY
                           cohere     COHERE_API_KEY
                           azure      AZURE_OPENAI_API_KEY, AZURE_OPENAI_RESOURCE,
                                      AZURE_OPENAI_DEPLOYMENT
                                      [AZURE_OPENAI_API_VERSION]
                           bedrock    AWS_REGION; credentials from the AWS
                                      SDK's default chain
                           ollama     [OLLAMA_BASE_URL] (default
                                      http://localhost:11434)
  --model <model>        Default model of the provider (azure: the deployment)
  --tier <tier>=<model>  Map a persona tier to a model (repeatable)
  --request <key>=<value>
                         Request metadata route(R) steps dispatch on (repeatable):
                         topic=<text>, priority=low|normal|high|urgent,
                         tags=<tag> once per tag. Overrides the workflow's
                         request { } field by field; checked before any step runs.
  --caller <id>          The caller the run is made as: what capability handlers
                         read and an experiment assigns an arm by (one caller,
                         one arm, on every run). Asserted by the operator,
                         never authenticated by pcl run.
  --observations <file>  Append one pcl.observation.v1 line per verified outcome
                         (route tables, team members, experiment arms, measured
                         confidence): what pcl fit and pcl experiment report
                         read. Names and outcomes only, never content. A line
                         that cannot be written fails the run (exit 1).
  --verifiers <id>=builtin[:<args>] | <path>
                         Register a verifier gate(...) or verify { } binds by id
                         (repeatable). Two forms, mergeable across repeats:
                           <id>=builtin           output.no-secrets (no args)
                           <id>=builtin:<args>    output.tool-allowlist: a bare
                                                  comma list (the allowlist), or
                                                  allow=<ids>;deny=<ids>
                           <path>                 a JSON file of process/
                                                  container verifiers (ADR-005)
                         e.g. --verifiers output.no-secrets=builtin
                              --verifiers output.tool-allowlist=builtin:ReadFile,WriteFile
  --workspace <dir>      Directory handed to verifiers (default: current directory)
  --allow-autonomous     The host's key of the autonomous mode (ADR-030): a persona
                         declaring autonomous: "…" runs without the controls its risk
                         level requires, and no decider (human or agent) is asked
                         for any approval it declares — never without the audit.
                         Refused when no persona of the file is autonomous.
  --approver-role <role> A role you hold for this run (repeatable), declared before
                         anything runs and self-attested: an approval naming
                         role("<role>") is asked of you on this terminal. Not
                         needed for an approval naming requester, which asks
                         whoever drives the run.
  --audit <dir>          Write the sealed audit log (ADR-029) in <dir>, created or
                         continued: every approval decision with its decider, role
                         and approver pseudonym, and — with the terminal approver —
                         the roles this session declared, once, before anything
                         runs. Without it the run keeps no log, and a persona
                         whose file asks for an audit is refused at load.
  --allow-agent-approval The host's opt-in to agent(Persona) deciders (ADR-038):
                         without it, a file whose approval names agent(…) is
                         refused at load. An agent's decision is a filter, never
                         human oversight.
  --checkpoints          Record this run's checkpoint under
                         <project>/.pcl/checkpoints (ADR-055): every step's
                         output, so a crash, a provider outage or Ctrl+C can be
                         carried on later with --resume without running a
                         completed step again. Off by default - never merely
                         because .pcl/ exists, since a checkpoint holds the
                         run's full input and output. Encrypted with
                         PCL_CHECKPOINT_KEY (32 bytes, base64); without it, a
                         key generated for this process only is used, and a
                         warning says this run's checkpoints will not be
                         readable by any later process.
  --checkpoint-retention <n>ms|s|m|h
                         How long a checkpoint is kept after its last write
                         (default 24h), after which it is erased when the
                         store next opens.
  --resume <runId>       Resume that run from its checkpoint (ADR-055) instead
                         of starting a new one: the workflow, input, arguments
                         and request metadata all come from the checkpoint's
                         header, never from --workflow, --input or
                         --input-file, which are refused together with
                         --resume. Every step the run already completed
                         answers from its recorded output; the first one it
                         did not complete runs live, and so does everything
                         after it. Implies --checkpoints.
                         Provider credentials come only from the environment.
                         Exit codes: 0 done, 1 failed, 2 usage/configuration, 130 cancelled.

Execution route (serve http --program, ADR-049):
  --program <file>       The program POST /api/v1/execute runs; without it the
                         route is not mounted
  --allow <kind>:<name>  A target a caller may run: persona, team or workflow
                         (repeatable; at least one)
  --server-token-budget <n>
                         Tokens every caller together may spend (required)
  --invocation-token-budget <n>
                         Tokens one call may cost (required)
  --caller-token-budget <n>
                         Tokens one caller may spend per window
  --caller-budget-window <duration>
                         That window (default 1h)
  --caller-rate <n>      Executions one caller may start per minute (default 30)
  --timeout <duration>   Deadline of one execution (default 60s)
  --max-concurrent <n>   Executions in flight, all callers (default 8)
  --max-concurrent-per-caller <n>
                         Executions in flight for one caller (default 2)
  --max-concurrent-provider-calls <n>
                         Provider calls in flight, every execution together
                         (default 16)
  --max-image-bytes <n>  Opens images on the execution route: decoded bytes
                         every image of one request may take together
  --max-images <n>       Images in one request, with --max-image-bytes
                         (default and ceiling 20)
  --max-message-bytes <n>
                         serve mcp: the longest message read, in bytes
                         (default 4 MiB, at most 160 MiB)
  --audit <dir>          The sealed audit log every call is journalled in
                         (required; keyed by PCL_AUDIT_SALT)

Registry (registry; --backend, --limit, --offset, --tags, --author also skill):
  --backend <name>       A backend of the configuration; for registry init, its
                         type: memory, json-file, sqlite or postgres
  --scope <scope>        registry init: global (default) or local configuration
  --db <path>            Database path (SQLite or JSON file); for export and
                         import, the JSON-file registry to read or write
  --host <address>       registry init (postgres), serve http
  --port <n>             registry init (postgres), serve http: 0 to 65535
  --database <name>      registry init (postgres)
  --user <name>          registry init (postgres); the password is read from
                         PCL_REGISTRY_PASSWORD, never from the command line
  --pool-size <n>        registry init (postgres): connections in the pool (default 20)
  --publish              create: publish after creation
  --dry-run              create: check, store nothing; skill optimize, import: write nothing
  --force                Overwrite or skip confirmation (init, registry
                         init/create/publish/delete, skill install)
  --purge                delete: permanently
  --type <type>          search, list: persona, team, workflow or skill
  --published            search, list: published artifacts only
  --include-yanked       search, list: also artifacts whose current version is
                         yanked (left out by default)
  --reason <text>        yank: why, shown to whoever tries to install it
                         (at most 500 characters, no control characters)
  --unyank               yank: withdraw the yank instead
  --note <text>          report resolve: what was found and done (1 to 2000
                         characters, no control or invisible characters)
  --status <status>      report list: open or resolved
  --artifact <id>        report list, audit list: that artifact only
  --principal <id>       audit list: the entries of that principal only
  --action <action>      audit list: that action only (artifact.create, …,
                         report.file, report.resolve, report.forget, …)
  --since <iso>          audit list: entries at or after (ISO-8601)
  --until <iso>          audit list: entries before (ISO-8601)
  --package <@org/pkg>   skill publish: the scope the skill is published under
                         (required; only members of @org publish there)
  --reassign-to <id>     account delete: the account that receives the
                         artifacts the deleted one owns (required when it owns any)
  --field <field>        search: match the query against this field only
                         (repeatable): name, description, tags, skills,
                         keywords, source
  --sort <field>         list: name, createdAt (default), updatedAt, downloads,
                         stars or views
  --order <order>        list: asc, or desc (default)
  --artifact-version <v> info: that version of the artifact
  --show-source          info: print the artifact's source
  --include-versions     export: every version, not only the latest
  --include-deleted      export: deleted artifacts too
  --compress             export: gzip the file
  --pretty               export: indent the JSON
  --merge                import: an artifact already there is overwritten; without
                         it, the duplicate is reported as an error
  --skip-duplicates      import: keep the artifact already there, counted as skipped
  --compressed           import: the file is gzipped

Skill:
  --spec <spec>          validate: agentskills (default) or claude-code
  --template <type>      create: basic, language, framework, tool, domain
  --description <text>   create, init: one-line description
  --category <name>      create: taxonomy category; search: language, framework,
                         devops, domain, data, security, qa, api, cloud, ai,
                         professional, scientific, tools, design
  --complexity <level>   create, search: beginner, intermediate, advanced, expert
  --tools <list>         create, search: comma-separated tool names
  --tags <list>          Comma-separated tags (skill publish/search, registry search)
  --author <name>        Author recorded on the skill, project or artifact
  --license <id>         License recorded on the published artifact or project
  --public               publish: publish, not only create, the artifact
  --directory <dir>      Where skill install writes, or skill test scans
  --limit <n>            Results per page (skill search: 20, registry search: 10)
  --offset <n>           Skip this many results
  --aggressive           optimize: also drop optional sections, cap examples at 3
  --example <n>          test: check only example number n
  --composition          test: resolve declared dependencies on disk
  --benchmark            test: time compilation and the example checks

Project (init, build, install) and shell:
  --config <path>        build, install: path to pcl.json (default: build looks
                         up from the current directory, install reads ./pcl.json)
  --watch                build: rebuild on every change, until Ctrl+C
  --save                 Save package to dependencies
  --save-dev             Save package to devDependencies
  --production           Skip devDependencies installation
  --update               install: re-resolve against the registry instead of
                         installing the locked versions/integrities
  --allow-unpublished    install: accept a version that is not published
  --env <env>            install: deployment environment, dev, staging or prod
  --uri <uri>            registry init: the MongoDB connection URI
  --collection-prefix <p> registry init: prefix of the MongoDB collections
  --shell <type>         completion: bash, zsh, fish or powershell

Offline learning (fit, table diff, experiment report):
  --observations <file>  pcl.observation.v1 lines to read
  --kind <kind>          fit: route, weights or calibration
  --subject <name>       fit: the persona or team the table is for
  --candidates <a,b>     fit route: providers in declared order
  --members <a,b>        fit weights: members in declared order
  --min-samples <n>      observations before data decides (default 30)
  --floor <pct|bp>       fit weights: least weight of a member (default 5%)
  --include-eval         also use scripted (source: eval) lines
  --experiment <name>    experiment report: the experiment

Examples:
  pcl parse main.pcl
  pcl lex main.pcl --format json
  pcl check src/**/*.pcl --strict
  pcl gen main.pcl --target typescript -o output.ts
  pcl gen main.pcl --target prompt
  pcl gen main.pcl --target prompt --persona Auditor > auditor.prompt.txt
  pcl fmt main.pcl -o formatted.pcl
  pcl run main.pcl --input "Review this patch" --tier fast=claude-haiku-4-5
  pcl run main.pcl --workflow Release --verifiers verifiers.json --json
  pcl run main.pcl --provider-name claude=anthropic
  pcl fit --observations runs.jsonl --kind route --subject Summarizer --candidates anthropic,openai --out policies/summarizer.json
  pcl table diff policies/old.json policies/summarizer.json
  pcl experiment report --observations runs.jsonl --experiment Onboarding
  pcl repl team.pcl
  pcl cmd "/persona status" --file team.pcl
  pcl "/persona workflow run Review with 'a diff'" --file team.pcl --json

  pcl init
  pcl build
  pcl build --target prompt --verbose
  pcl install
  pcl install @pcl/stdlib --save
  pcl install my-persona --save-dev

  pcl registry init --backend sqlite
  pcl registry create ./personas/expert.pcl --publish
  pcl registry search "python expert" --type persona
  pcl registry list --format table --sort downloads
  pcl registry info code-reviewer
  pcl registry publish code-reviewer
  pcl registry delete old-persona --purge
  pcl registry export backup.json --compress
  pcl registry import backup.json --merge

  pcl skill import ~/.claude/skills/python-expert/SKILL.md -o ./skills/
  pcl skill import ~/.claude/skills/ -o ./skills/
  pcl skill export ./skills/python-expert/SKILL.md -o ~/.claude/skills/python-expert/
  pcl skill export ./skills/python-expert/SKILL.md --format pcl -o python-expert.pcl
  pcl skill validate ./skills/python-expert/SKILL.md --spec agentskills
  pcl skill list --verbose
  pcl skill info python-expert
  pcl skill create python-expert --template language --complexity advanced
  pcl skill compile ./skills/python-expert.md --format yaml
  pcl skill optimize ./skills/python-expert.md --aggressive --dry-run
  pcl skill test ./skills/python-expert.md --composition --benchmark
  pcl skill install python-expert --directory ./.claude/skills
  pcl skill publish ./skills/python-expert.md --package @acme/python --public --tags python,expert
  pcl skill search python --category language --limit 5

  pcl serve http --program team.pcl --allow persona:Reviewer --audit audit --server-token-budget 200000 --invocation-token-budget 8000

  pcl completion --shell bash
  pcl completion --shell zsh > ~/.zshrc
  pcl completion --shell fish > ~/.config/fish/completions/pcl.fish
  pcl completion --shell powershell | Out-String | Invoke-Expression
`;
