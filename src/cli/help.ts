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
  check: `Usage: pcl check <file> [<file>...] [--strict]

Parse and analyse PCL files (.pcl, .yaml, .yml, .json, .md). Prints every
diagnostic with its code and span. Exit 1 when any file has an error.
  --strict   treat warnings as errors`,
  fmt: `Usage: pcl fmt <file> [-o <file>] [-q]

Format a PCL file in the standard style. Rewrites the file in place unless
-o is given. \`format\` is the same command.
  -o, --output   write the formatted source to this file instead
  -q, --quiet    say nothing when the file is already formatted`,
  gen: `Usage: pcl gen <file> [-t <target>] [-o <file>] [--persona <name>] [--prompt-style <style>]

Generate an artefact from a PCL file.
  -t, --target      prompt (default) | typescript | javascript | json | yaml | markdown
  -o, --output      write to this file instead of stdout
  --persona         with -t prompt: emit this persona alone
  --prompt-style    with -t prompt: generic (default), claude, openai, gemini
\`generate\` is the same command.`,
  run: `Usage: pcl run <file> [--workflow <name>] [--input <text> | --input-file <path>]
               [--provider anthropic|openai] [--model <model>] [--tier <tier>=<model>]...
               [--request <key>=<value>]... [--verifiers <path>] [--workspace <dir>]
               [--approver-role <role>]... [--allow-agent-approval] [--allow-autonomous]
               [--audit <dir>] [--strict] [--json] [-q]

Run a workflow, with a provider taken from the environment.
Exit codes: 0 done, 1 failed, 2 usage/configuration, 130 cancelled.`,
  eval: `Usage: pcl eval <suite.json> [--json]

Run an offline evaluation suite. No API key is used: every turn is scripted.`,
  audit: `Usage: pcl audit verify <dir> [--signer <label> --key-ed25519 <pub> --key-ml-dsa-65 <pub>] [--require-sealed] [--json]
       pcl audit seal   <dir> --signer <label> --key-ed25519 <key> [--key-ml-dsa-65 <key>] [--json]
       pcl audit purge  <dir> --signer <label> --key-ed25519 <key> [--key-ml-dsa-65 <key>] [--json]

Verify a sealed audit log, sign its head, or apply the retention it declares
with a signed purge record (ADR-029). Exit 1 when the log does not verify.`,
  keygen: `Usage: pcl keygen [prefix] [--json]

Write an Ed25519 and an ML-DSA-65 key pair. ML-DSA-65 needs OpenSSL 3.5.`,
  sign: `Usage: pcl sign <file> --signer <label> [--key-ed25519 <f>] [--key-ml-dsa-65 <f>] [--out <f>] [--json]
       pcl sign <file> --migrate --signer <label> --key-ed25519 <f> [--key-ml-dsa-65 <f>]
                [--signature <f>] [--out <f>] [--json]

Sign every persona in a file, detached. Both halves are produced by default.

--migrate re-signs a signature taken under an earlier AST version (pcl verify
says "signed against AST version 1"), with the original signer's private keys
and over the file as it is now. It refuses, writing nothing, unless the old
signature verifies under those keys and everything it signed is unchanged;
what the new version signs for the first time is listed as newlyCovered.`,
  verify: `Usage: pcl verify <file> --signer <label> [--key-ed25519 <f>] [--key-ml-dsa-65 <f>]
                  [--signature <f>] [--require-hybrid] [--json]

Check a file against its detached signature.`,
  repl: `Usage: pcl repl [file] [--file <file>] [--watch] [--verifiers <path>]
                [--tier <tier>=<model>]... [--provider anthropic|openai] [--model <model>]
                [--approver-role <role>]... [--allow-agent-approval] [--audit <dir>] [-q]

Start an interactive session accepting both commands and PCL source.
  --file <file>           the program to load (the same as [file]; give one)
  --watch                 reload the file on every save
  --approver-role <role>  a role you hold, self-attested (repeatable): an
                          approval naming role("<role>") is asked at the prompt
  --allow-agent-approval  the host's opt-in to agent(Persona) deciders (ADR-038);
                          without it, a file whose approval names agent(…) is
                          refused at load
  --audit <dir>           write the sealed audit log there (pcl audit verify)`,
  cmd: `Usage: pcl cmd <command...> [--file <file>] [--verifiers <path>] [--tier <tier>=<model>]...
               [--provider anthropic|openai] [--model <model>] [--approver-role <role>]...
               [--allow-agent-approval] [--audit <dir>] [--json] [-q]

Run one persona command and exit. Exit 0 done, 1 refused, 2 usage/configuration.
\`pcl /persona <...>\` is the same surface written as the command itself. A word
of the command that starts with one "-" (-Auditor) is part of the command,
unless it is -q; write the whole line as one argument to be sure.`,
  init: `Usage: pcl init [name] [--force] [--description <text>] [--author <name>] [--license <id>]

Initialise a new PCL project: writes pcl.json and src/index.pcl.
  --force   overwrite an existing pcl.json

This command WRITES FILES. It does nothing when --help is given.`,
  build: `Usage: pcl build [--config <path>] [--target <target>] [--watch] [-v]

Build the project described by pcl.json, into the output directory it names.
  -t, --target   prompt | json | yaml | typescript | markdown (default: pcl.json's targets)
  --watch        rebuild on every change under the source directory, until Ctrl+C

This command WRITES FILES. It does nothing when --help is given.`,
  install: `Usage: pcl install [packages...] [--config <path>] [--save] [--save-dev] [--production] [-v]

Install the dependencies pcl.json declares, or the packages named.

This command WRITES FILES. It does nothing when --help is given.`,
  registry: `Usage: pcl registry <subcommand> [args]

  init --backend <type>  Initialise a registry configuration
                         [--scope global|local] [--db <path>] [--host <address>]
                         [--port <n>] [--database <name>] [--user <name>]
                         [--pool-size <n>] [--force]
  create <file>          Create an artifact from a PCL file
                         [--backend <name>] [--publish] [--dry-run] [--force]
  search [query]         Search for artifacts
                         [--backend <name>] [--type <type>] [--tags <list>] [--author <name>]
                         [--field <field>]... [--published] [--limit <n>] [--offset <n>]
                         [-f <format>]
  list                   List artifacts
                         [--backend <name>] [--type <type>] [--published]
                         [--sort <field>] [--order asc|desc]
                         [--limit <n>] [--offset <n>] [-f <format>]
  info <id|slug>         Show artifact details [--backend <name>]
                         [--artifact-version <v>] [--show-source] [-f <format>]
  publish <id|slug>      Publish an artifact [--backend <name>] [--force]
  delete <id|slug>       Delete an artifact [--backend <name>] [--purge] [--force]
  export <file>          Export a JSON-file registry
                         [--backend <name> | --db <path>] [--include-versions]
                         [--include-deleted] [--compress] [--pretty]
  import <file>          Import into a JSON-file registry
                         [--backend <name> | --db <path>] [--merge] [--skip-duplicates] [--compressed]

  <type> is persona, team, workflow or skill; <format> is json, yaml, table, list or pretty.
  --field: name, description, tags, skills or source (repeatable; default: all but source).
  --sort: name, createdAt (default), updatedAt, downloads, stars or views.
  --artifact-version: show that version of the artifact. Not --version, which
  stands alone and prints pcl's own.
  --host, --port, --database, --user, --pool-size configure a postgres backend,
  --db a json-file or sqlite one; given to another backend they are refused.`,
  skill: `Usage: pcl skill <subcommand> [args]

  create <name>     Write a new SKILL.md from a template
                    [--template <type>] [--description <text>] [--category <name>]
                    [--tools <list>] [--complexity <level>] [--author <name>] [-o <dir>]
  wizard            Interactive skill creation
  import <source>   Import skill(s) from SKILL.md [-o <dir>] [-v]
  export <source>   Write a skill (SKILL.md or .pcl) in another format
                    [-o <path>] [-f claude-code|agentskills|pcl]
  validate <source> Validate a skill against the specification [--spec agentskills|claude-code] [-v]
  lint <file>       Lint a skill for quality [--strict]
  compile <file>    Compile a skill, print its hash and metadata [-o <file>] [-f <format>] [-v]
  optimize <file>   Rewrite a skill to spend fewer tokens [-o <file>] [--aggressive] [--dry-run]
  test <file>       Check a skill's examples and dependencies
                    [--example <n>] [--composition] [--benchmark] [--directory <dir>] [-v]
  list              List discovered skills [-v]
  info <name|path>  Show skill details [-v]
  install <ref>     Install a skill from the registry or stdlib
                    [--backend <name>] [--directory <dir>] [--force]
  publish <file>    Publish a skill
                    [--backend <name>] [--public] [--tags <list>] [--author <name>] [--license <id>]
  search [query]    Search published skills
                    [--backend <name>] [--category <name>] [--tools <list>] [--complexity <level>]
                    [--tags <list>] [--limit <n>] [--offset <n>] [-f <format>]

A directory given to import or validate is searched for SKILL.md files at
every depth.`,
  serve: `Usage: pcl serve mcp <file> [--provider anthropic|openai] [--model <model>]
                     [--tier <tier>=<model>]... [--verifiers <path>]
                     [--workspace <dir>] [--strict]
       pcl serve http [--host <address>] [--port <n>]

mcp   Compile <file> and serve its personas, teams and workflows to an MCP
      client over stdio (protocol 2025-06-18 or 2024-11-05). stdout carries
      protocol messages only; diagnostics go to stderr. Without a provider
      key, only the discovery tools are offered. Stops when the client closes
      stdin, or on Ctrl+C.
http  Start the HTTP registry server. Listens on 127.0.0.1:3000 unless
      --host/--port say otherwise. Refuses to start without JWT_SECRET unless
      NODE_ENV=development or test. The operator surfaces (profiler, costs,
      SLOs, detailed health) need PCL_HTTP_OPERATOR_USERNAME, _EMAIL and
      _PASSWORD; without them they answer 403.

Secrets are read from the environment only: ANTHROPIC_API_KEY,
OPENAI_API_KEY, JWT_SECRET, PCL_HTTP_OPERATOR_PASSWORD.
Exit codes: 0 stopped, 1 failed, 2 usage or configuration error.`,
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
  gen <file>         Generate code from a PCL file
  run <file>         Run a workflow with a provider from the environment
  eval <suite.json>  Run an offline evaluation suite
  audit <action> <dir> Verify, seal or purge a sealed audit log
  keygen [prefix]    Generate signing key pairs (Ed25519 and ML-DSA-65)
  sign <file>        Sign every persona in a file, detached (--signer required)
  verify <file>      Check a file against its signature (--signer required)
  repl [file]        Start an interactive session (commands and PCL source)
  cmd <command>      Run one command and exit (exit 1 if it is refused)
  /persona <...>     Same thing, written as the command itself
  serve mcp <file>   Serve a file's personas to an MCP client over stdio
  serve http         Start the HTTP registry server (127.0.0.1:3000)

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
  registry export <file>     Export a JSON-file registry to a file
  registry import <file>     Import a file into a JSON-file registry

  Skill Commands:
  skill create <name>        Write a new SKILL.md from a template
  skill wizard               Interactive skill creation wizard
  skill import <source>      Import skill(s) from SKILL.md format
  skill export <source>      Export skill to SKILL.md format
  skill validate <source>    Validate skill against specification
  skill lint <file>          Lint skill for best practices and quality
  skill compile <file>       Compile a skill and print its hash and metadata
  skill optimize <file>      Rewrite a skill to spend fewer tokens
  skill test <file>          Check a skill's examples and declared dependencies
  skill list                 List all discovered skills
  skill info <name|path>     Show detailed skill information
  skill install <ref>        Install a skill from the registry or stdlib
  skill publish <file>       Publish a skill to the registry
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
                         skill export: claude-code (default), agentskills, pcl
  -t, --target <target>  gen: prompt, typescript, javascript, json, yaml, markdown.
                         build: prompt, json, yaml, typescript, markdown
  --persona <name>       gen -t prompt: emit this persona alone
                         (default: every persona the file declares)
  --prompt-style <name>  gen -t prompt: generic (default), claude, openai or
                         gemini. Not a provider choice — that is the persona's
                         own provider: declaration
  -q, --quiet            Suppress output (parse, lex, fmt, run, repl, cmd)
  -v, --verbose          Verbose output (build, install, completion, skill)
  --strict               Treat warnings as errors (check, run, serve mcp, skill lint)
  --json                 Machine-readable output (eval, run, cmd, audit, keygen,
                         sign, verify)

Signing (sign, verify, audit):
  --signer <label>       Who signs, and whose key a verification matches
  --key-ed25519 <file>   Ed25519 key (private to sign, public to verify)
  --key-ml-dsa-65 <file> ML-DSA-65 key; needs OpenSSL 3.5 (Node 24+)
  --require-hybrid       verify: fail unless the post-quantum half verifies too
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
  --json                 Print the whole CommandResult (cmd)
                         Exit codes: 0 done, 1 refused, 2 usage/configuration.

Run (run; --provider, --model, --tier, --verifiers also repl, cmd, serve mcp):
  --workflow <name>      Workflow to run (required if the file declares several)
  --input <text>         Workflow input
  --input-file <path>    Read the workflow input from a file
  --provider <name>      anthropic or openai (default: the one whose API key is set)
  --model <model>        Default model of the provider
  --tier <tier>=<model>  Map a persona tier to a model (repeatable)
  --request <key>=<value>
                         Request metadata route(R) steps dispatch on (repeatable):
                         topic=<text>, priority=low|normal|high|urgent,
                         tags=<tag> once per tag. Overrides the workflow's
                         request { } field by field; checked before any step runs.
  --verifiers <path>     JSON verifier configuration for gate(...) steps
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
                         API keys come only from ANTHROPIC_API_KEY or OPENAI_API_KEY.
                         Exit codes: 0 done, 1 failed, 2 usage/configuration, 130 cancelled.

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
  --dry-run              create: check, store nothing; skill optimize: write nothing
  --force                Overwrite or skip confirmation (init, registry
                         init/create/publish/delete, skill install)
  --purge                delete: permanently
  --type <type>          search, list: persona, team, workflow or skill
  --published            search, list: published artifacts only
  --field <field>        search: match the query against this field only
                         (repeatable): name, description, tags, skills, source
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
  --shell <type>         completion: bash, zsh, fish or powershell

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
  pcl skill publish ./skills/python-expert.md --public --tags python,expert
  pcl skill search python --category language --limit 5

  pcl completion --shell bash
  pcl completion --shell zsh > ~/.zshrc
  pcl completion --shell fish > ~/.config/fish/completions/pcl.fish
  pcl completion --shell powershell | Out-String | Invoke-Expression
`;
