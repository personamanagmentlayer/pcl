# src/grammar

> Two files, each in ISO/IEC 14977 EBNF, each written from a hand-written parser and checked against it by a test — neither is a generator input: `pcl.ebnf`, the grammar of a `.pcl` file, and `commands.ebnf`, the grammar of the `pcl` command line (see the last section).

## Role in the pipeline

Reference. `src/lexer/index.ts` and `src/parser/index.ts` are hand-written and are the ground truth; nothing generates code from `pcl.ebnf`. The file gives the grammar one written form a reader can follow without the parser's source.

It describes two languages and keeps them apart:

- `pcl_file` (sections 2–11) — the declarative language: every form a file may contain and compile. No statement, variable, assignment, function body, exception handling or unbounded loop.
- `parsed_file` (section 12) — `pcl_file` plus the forms the parser reads only so the analyzer can refuse them with their exact span (ADR-025 D2): imperative statements, `let`/`const`/`var`, ternaries, arrow functions, `match`, call steps, refused modifiers and import/export forms. Each alternative names its diagnostic.

Section 1 is the lexical grammar (characters to tokens); every later section is written over tokens, through the token classes of section 2.

Two things are outside the file on purpose, and it says so: the code that implements a `fn` capability (`capabilities/<name>.ts`, ADR-026), and the command language typed at a prompt (`docs/reference/COMMANDS.md`, implemented by `src/commands/parse.ts`; a command in a file is `E_SEMANTIC_026`).

## Entry points

`src/grammar/pcl.ebnf` — the whole directory. Start symbols: `pcl_file`, `parsed_file`; lexical root: `token`.

## Consumed by

`tests/grammar/ebnf-conformance.test.ts`, which reads and runs it (below). Referenced by human-facing documentation: `docs/guides/GRAMMAR-UPDATES.md`, `docs/reference/LANGUAGE.md`, `docs/quickref/QUICKSTART.md`, `docs/COPILOT-QUICK-REFERENCE.md`, `docs/CLAUDE-QUICK-REFERENCE.md`, `.github/copilot-instructions.md`.

## Depends on

Nothing — a static text file.

## Key files

| file       | lines | what it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pcl.ebnf` | 1100  | 1 lexical grammar (comments, words and their classification, the complete keyword and reserved-word sets, strings, templates, numbers, operators, the command prefix); 2 token classes; 3 file, imports, exports, modules; 4 persona and every persona block; 5 team and merge modes; 6 router; 7 workflow, step operators by binding strength, runtime conditions; 8 skill; 9 `capability` and `fn`; 10 types; 11 values; 12 the parse-only surface and the diagnostic each form receives. |

## Tests

`tests/grammar/ebnf-conformance.test.ts` parses the file as ISO 14977 EBNF and runs it as a memoized all-paths recognizer over the real lexer's tokens:

- **well-formed** — every referenced rule defined once, every rule reachable from a root, the token-level grammar never reaching a character-level rule, every token class bound;
- **vocabularies** — `keyword`, `reserved_word`, `hook_name`, `duration_unit`, `access_predicate`, `merge_mode_name`, `risk_level` and the retry backoffs equal `KEYWORDS`, `RESERVED`, `HOOK_TYPES`, `DURATION_UNITS`, `ACCESS_PREDICATES`, `MERGE_MODES`, `RISK_SPELLINGS` and `SUPPORTED_BACKOFF_STRATEGIES`; each `comparison_operator` and `condition_function` is checked against the parser and analyzer;
- **the parser's language** — every `.pcl` under `examples/` and `docs/examples/`, and every ` ```pcl ` block of `docs/` (370 samples on 2026-12-07): what parses is in `parsed_file`, what parses and compiles is in `pcl_file`, what the analyzer refuses as a form is not; plus accepted, refused and unparsed probes.

A parser change that is not reflected here fails that test. Mutating the grammar — dropping `||`, a keyword, the `=` property form, or admitting statements into `pcl_file` — fails it (9, 1, 32 and 27 failures respectively, measured 2026-12-07).

## Published surface

Published as a raw file: `package.json`'s `files` array includes `src/grammar`, so `pcl.ebnf` ships in the npm package as source. The `exports` map has no subpath for it; a consumer reads it as a file inside the installed package.

## Invariants and gotchas

- The grammar describes **syntax**. Closed vocabularies the analyzer checks (persona property names, merge arguments, access kinds, risk levels, the approval target word) are named in comments and enforced by the analyzer, not by the grammar; `pcl explain` and `docs/reference/LANGUAGE.md` say what each construct does.
- Where the parser decides by lookahead (`skills: [` versus `skills: {`, a type versus a value after `:`, a bound after `<->`), a comment states the rule. The recognizer explores every alternative, so the grammar may accept a token sequence the parser reads through one branch only; the conformance test pins the cases that matter.
- Five forms used to be accepted and consumed by nothing: decorators, type parameters outside a `type` alias (and type arguments on a name that is not generic), a nested persona, a `#Name` value and a `skills { @lib::x }` item. ADR-039 refuses all five, and none is in `pcl_file`. Decorators and type parameters are in `parsed_file` (section 12), refused by the analyzer at their span (`E_SEMANTIC_124`, `125`); the other three, and a decorator nothing carries, are refused by the parser itself (`126`, `127`, `128`, `124`) and are listed in section 12.5.

## `commands.ebnf` — the `pcl` command line

The grammar of what a shell may hand to `pcl`, over **arguments** rather than characters: a quoted terminal matches one whole element of `process.argv.slice(2)`. Ground truth: `src/cli/surface.ts` — its `COMMANDS` and `OPTIONS` tables and `parseArgv`, the pure function the `pcl` entry point calls before anything runs. Start symbol: `invocation`; `command_name` is a vocabulary root.

Sections: 1 the seven argument classes (`argument`, `word`, `dash_word`, `count`, `positive_count`, `port_number`, `command_line_start`); 2 an invocation (help anywhere, `--version` alone, `--no-color` anywhere, every other option after its command); 3 options shared by several commands; 4–10 every command and sub-command with its positional arguments and the options it reads, each closed value set listed where it is used.

It does **not** describe the session command language (`/persona +Auditor`, `team list`, `SELECT …`): in `pcl cmd` and `pcl /persona …` a session line is a run of arguments, and what it means is `parseCommand`'s (`src/commands/parse.ts`, `docs/reference/COMMANDS.md`).

Three relations a context-free grammar does not carry are checked by `parseArgv` after it, and named in the file's header: an option given twice (`duplicate-option`), a required option or file missing (`missing-option`: `sign`/`verify` without `--signer`, `registry init` without `--backend`, `repl --watch` with no file), and arguments that contradict each other (`conflicting-options`). An invocation the grammar accepts may receive one of these three refusals and no other.

`tests/grammar/commands-ebnf-conformance.test.ts` reads it with the shared reader in `tests/grammar/ebnf.ts` and checks:

- **well-formed** — every referenced rule defined once and reachable, every argument class bound;
- **vocabularies** — command names and aliases, the sub-commands of each group, and for every command and sub-command its exact option spellings, value kinds and closed value sets, against the table; the sets that are runtime enums (`ArtifactType`, `SkillCategory`, `SkillComplexity`) against those enums (the others are tied to their consumers' types at compile time in `surface.ts`);
- **the help** — each `pcl <command> --help` names exactly the options the command takes, and `pcl --help` names every option and nothing else;
- **the parser's language** — the grammar accepts an argument vector exactly when `parseArgv` accepts it or refuses it for one of the three relations, over every `pcl` line of `docs/`, `README.md` and `examples/` (`docs/changelog/` is historical and excluded), the examples of `pcl --help`, the argument vectors written in `tests/cli/`, and a probe set generated from the table (every option on every command, before and after the command, without a value, with a bad value, twice). Every documented invocation must be accepted.
