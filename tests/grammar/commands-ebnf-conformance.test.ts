/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — src/grammar/commands.ebnf agrees with the pcl command line
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `commands.ebnf` is the written grammar of what a shell may hand to `pcl`;
 * `parseArgv` in `src/cli/surface.ts` is the parser that decides. The command
 * line drifted from its documentation before either existed: `pcl run --help`
 * advertised a `--persona` that `pcl run` never read, `pcl registry export`
 * documented `--compress` and failed on every invocation, and any option a
 * command did not know was dropped without a word. This test holds the three
 * — grammar, parser, documentation — to one another:
 *
 * 1. **Well-formed.** The grammar is read as ISO/IEC 14977 EBNF; every rule
 *    it names is defined, defined once, and reachable; every argument class
 *    it declares is bound here, and only those.
 * 2. **Its vocabularies are the table's.** Command names, aliases,
 *    sub-commands, every command's option spellings, value kinds and closed
 *    value sets are compared with `COMMANDS` and `OPTIONS`; the closed sets
 *    that are runtime enums are compared with them too (the others are tied
 *    to their consumers' types at compile time, in `surface.ts`).
 * 3. **The help says what the table says.** Every command's usage names
 *    exactly the options it takes; the general help names every option and
 *    nothing else.
 * 4. **It is the parser's language.** Over every `pcl` invocation of `docs/`,
 *    `README.md` and `examples/`, the examples of `pcl --help`, the argument
 *    vectors of `tests/cli/`, and a probe set generated from the table: the
 *    grammar accepts an argument vector exactly when `parseArgv` accepts it
 *    or refuses it only for one of the three relations the grammar's header
 *    declares. Every documented invocation is accepted.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { COMMAND_HELP, HELP } from '../../src/cli/help';
import {
  COMMAND_ALIASES,
  COMMANDS,
  GLOBAL_SPELLINGS,
  OPTIONS,
  isGroup,
  optionUses,
  parseArgv,
  type ArgvErrorCode,
  type CommandGroup,
  type CommandSpec,
  type OptionSpec,
} from '../../src/cli/surface';
import { ArtifactType } from '../../src/registry/interfaces';
import {
  SkillCategory,
  SkillComplexity,
} from '../../src/registry/skill-metadata';
import {
  reachableFrom,
  readEbnf,
  recognizes,
  refsOf,
  terminalsOf,
  type Alphabet,
  type Node,
} from './ebnf';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const GRAMMAR = readEbnf(
  readFileSync(join(ROOT, 'src/grammar/commands.ebnf'), 'utf8')
);

// ─────────────────────────────────────────────────────────────────────────────
//  The alphabet: one argument is one symbol
// ─────────────────────────────────────────────────────────────────────────────

/** The argument classes of section 1, bound to what they say. */
const CLASSES: Readonly<Record<string, (arg: string) => boolean>> = {
  argument: () => true,
  word: (arg) => !arg.startsWith('-'),
  dash_word: (arg) => /^-[^-]/.test(arg),
  count: (arg) => /^\d+$/.test(arg),
  positive_count: (arg) => /^[1-9]\d*$/.test(arg),
  port_number: (arg) => /^\d+$/.test(arg) && Number(arg) <= 65535,
  command_line_start: (arg) => /^[/@+]/.test(arg),
};

function argv(args: readonly string[]): Alphabet {
  return {
    length: args.length,
    terminal: (value, at) => (args[at] === value ? at + 1 : null),
    cls: (name, at) => {
      const test = CLASSES[name];
      if (!test) return undefined;
      const arg = args[at];
      return arg !== undefined && test(arg) ? at + 1 : null;
    },
  };
}

const inGrammar = (args: readonly string[]): boolean =>
  recognizes(GRAMMAR, 'invocation', argv(args));

/** The refusals the grammar's header lists as relations it does not carry. */
const RELATIONS: ReadonlySet<ArgvErrorCode> = new Set([
  'duplicate-option',
  'missing-option',
  'conflicting-options',
]);

/** What the grammar must say about `args`, given what the parser decided. */
function expectedVerdict(args: readonly string[]): boolean {
  const parsed = parseArgv(args);
  return parsed.kind !== 'error' || RELATIONS.has(parsed.code);
}

function describeParse(args: readonly string[]): string {
  const parsed = parseArgv(args);
  return parsed.kind === 'error'
    ? `parseArgv refuses (${parsed.code}: ${parsed.message})`
    : `parseArgv accepts (${parsed.kind})`;
}

// ─────────────────────────────────────────────────────────────────────────────
//  The table, walked
// ─────────────────────────────────────────────────────────────────────────────

interface CommandPath {
  /** `run`, `registry list`. */
  readonly label: string;
  /** The arguments that name it: `['registry', 'list']`. */
  readonly words: readonly string[];
  /** The rule that lists its options in the grammar. */
  readonly optionRule: string;
  readonly spec: CommandSpec;
}

const TABLE: Readonly<Record<string, CommandSpec | CommandGroup>> = COMMANDS;

const PATHS: readonly CommandPath[] = Object.entries(TABLE).flatMap(
  ([name, spec]): CommandPath[] =>
    isGroup(spec)
      ? Object.entries(spec.subcommands).map(([sub, subSpec]) => ({
          label: `${name} ${sub}`,
          words: [name, sub],
          optionRule: `${name}_${sub}_option`,
          spec: subSpec,
        }))
      : [{ label: name, words: [name], optionRule: `${name}_option`, spec }]
);

const ALL_SPELLINGS: readonly string[] = Object.values(OPTIONS).flatMap(
  (spec) => (spec.short ? [spec.long, spec.short] : [spec.long])
);

const GLOBALS: readonly string[] = [
  ...GLOBAL_SPELLINGS.help,
  GLOBAL_SPELLINGS.version,
  GLOBAL_SPELLINGS.noColor,
];

// ─────────────────────────────────────────────────────────────────────────────
//  1. Well-formed
// ─────────────────────────────────────────────────────────────────────────────

/** Rules nothing references, each for a stated reason. */
const ROOTS = [
  'invocation', // the command line
  'command_name', // the words a command is introduced by: a vocabulary
];

describe('commands.ebnf is well-formed', () => {
  it('defines every rule it references', () => {
    const undefinedRefs = [...GRAMMAR.values()]
      .flatMap((body) => [...refsOf(body)])
      .filter((name) => !GRAMMAR.has(name));
    expect([...new Set(undefinedRefs)]).toEqual([]);
  });

  it('has no rule unreachable from its roots', () => {
    const reached = reachableFrom(GRAMMAR, ROOTS);
    expect([...GRAMMAR.keys()].filter((name) => !reached.has(name))).toEqual(
      []
    );
  });

  it('binds every argument class of section 1, and only those', () => {
    const classes = [...GRAMMAR.entries()]
      .filter(([, body]) => body.t === 'special')
      .map(([name]) => name);
    expect(classes.sort()).toEqual(Object.keys(CLASSES).sort());
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  2. Vocabularies
// ─────────────────────────────────────────────────────────────────────────────

/** An option rule of the grammar: its spellings and what its value is. */
interface GrammarOption {
  readonly rule: string;
  readonly spellings: readonly string[];
  /** null: no value; a class name; or the closed set of values. */
  readonly value: null | string | readonly string[];
}

/** The option rules a command's `<name>_option` rule reaches, `--no-color` aside. */
function grammarOptions(rule: string): GrammarOption[] {
  const body = GRAMMAR.get(rule);
  if (body === undefined) return [];
  const leaves: GrammarOption[] = [];
  const visit = (name: string): void => {
    if (name === 'no_color') return;
    const node = GRAMMAR.get(name)!;
    const items = node.t === 'alt' ? node.items : [node];
    if (items.every((item) => item.t === 'ref')) {
      items.forEach((item) => visit((item as { name: string }).name));
      return;
    }
    leaves.push(leaf(name, node));
  };
  visit(rule);
  return leaves;
}

function leaf(rule: string, node: Node): GrammarOption {
  if (node.t !== 'seq') {
    return { rule, spellings: terminalsOf(node), value: null };
  }
  const [spelling, value] = node.items as [Node, Node];
  return {
    rule,
    spellings: terminalsOf(spelling),
    // A value set may be a rule of its own (`rendering`); a class is a leaf.
    value:
      value.t !== 'ref'
        ? terminalsOf(value)
        : value.name in CLASSES
          ? value.name
          : terminalsOf(GRAMMAR.get(value.name)!),
  };
}

function spellingsOf(spec: OptionSpec): string[] {
  return spec.short ? [spec.short, spec.long] : [spec.long];
}

describe('the vocabularies of commands.ebnf are the table’s', () => {
  it('command_name is every command and alias', () => {
    expect(terminalsOf(GRAMMAR.get('command_name')!).sort()).toEqual(
      [...Object.keys(COMMANDS), ...Object.keys(COMMAND_ALIASES)].sort()
    );
  });

  it.each(Object.entries(COMMANDS))(
    '%s is introduced by its name and its aliases',
    (name) => {
      const aliases = Object.entries(COMMAND_ALIASES)
        .filter(([, target]) => target === name)
        .map(([alias]) => alias);
      const body = GRAMMAR.get(`${name}_command`);
      expect(body, `${name}_command`).toBeDefined();
      const first = body!.t === 'seq' ? body!.items[0]! : body!;
      expect(terminalsOf(first).sort()).toEqual([name, ...aliases].sort());
    }
  );

  it.each(
    Object.entries(TABLE).filter((entry): entry is [string, CommandGroup] =>
      isGroup(entry[1])
    )
  )('%s names exactly its sub-commands', (name, group) => {
    const body = GRAMMAR.get(`${name}_command`)!;
    if (body.t !== 'seq') throw new Error(`${name}_command is not a sequence`);
    const choice = body.items.at(-1)!;
    const subRules = [...refsOf(choice)];
    expect(subRules.sort()).toEqual(
      Object.keys(group.subcommands)
        .map((sub) => `${name}_${sub}`)
        .sort()
    );
    for (const sub of Object.keys(group.subcommands)) {
      const subBody = GRAMMAR.get(`${name}_${sub}`)!;
      const first = subBody.t === 'seq' ? subBody.items[0]! : subBody;
      expect(terminalsOf(first)).toEqual([sub]);
    }
  });

  it.each(PATHS.map((path) => [path.label, path] as const))(
    'pcl %s takes exactly the options of its table entry',
    (_label, path) => {
      const grammar = grammarOptions(path.optionRule);
      const uses = optionUses(path.spec);
      expect(
        grammar.flatMap((option) => option.spellings).sort(),
        `${path.optionRule}: spellings`
      ).toEqual(
        [...uses.keys()].flatMap((long) => spellingsOf(OPTIONS[long]!)).sort()
      );

      for (const [long, values] of uses) {
        const spec = OPTIONS[long]!;
        const option = grammar.find((o) => o.spellings.includes(long))!;
        expect([...option.spellings].sort(), long).toEqual(
          spellingsOf(spec).sort()
        );
        const expected =
          values !== undefined
            ? [...values].sort()
            : {
                none: null,
                text: 'argument',
                path: 'argument',
                count: 'count',
                size: 'positive_count',
                port: 'port_number',
                choice: 'unlisted',
              }[spec.value];
        const actual = Array.isArray(option.value)
          ? [...option.value].sort()
          : option.value;
        expect(actual, `${long} in ${path.label}`).toEqual(expected);
      }
    }
  );

  it('a choice option names its values wherever it is used', () => {
    for (const path of PATHS) {
      for (const [long, values] of optionUses(path.spec)) {
        if (OPTIONS[long]!.value === 'choice') {
          expect(values, `${long} in pcl ${path.label}`).toBeDefined();
        }
      }
    }
  });

  it('short_option is every short spelling', () => {
    expect(terminalsOf(GRAMMAR.get('short_option')!).sort()).toEqual(
      Object.values(OPTIONS)
        .flatMap((spec) => (spec.short ? [spec.short] : []))
        .sort()
    );
  });

  it('the global spellings are the parser’s', () => {
    expect(terminalsOf(GRAMMAR.get('help_flag')!)).toEqual([
      ...GLOBAL_SPELLINGS.help,
    ]);
    expect(terminalsOf(GRAMMAR.get('no_color')!)).toEqual([
      GLOBAL_SPELLINGS.noColor,
    ]);
    expect(terminalsOf(GRAMMAR.get('version_request')!)).toContain(
      GLOBAL_SPELLINGS.version
    );
  });

  it.each([
    ['registry search', '--type', Object.values(ArtifactType)],
    ['registry list', '--type', Object.values(ArtifactType)],
    ['skill search', '--category', Object.values(SkillCategory)],
    ['skill search', '--complexity', Object.values(SkillComplexity)],
    ['skill create', '--complexity', Object.values(SkillComplexity)],
  ] as const)('pcl %s %s is the runtime enum', (label, long, expected) => {
    const path = PATHS.find((p) => p.label === label)!;
    expect([...optionUses(path.spec).get(long)!].sort()).toEqual(
      [...expected].sort()
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  3. The help
// ─────────────────────────────────────────────────────────────────────────────

function spellingsIn(text: string): Set<string> {
  return new Set(
    [...text.matchAll(/(?<![\w-])(--?[a-z][a-z0-9-]*)/g)]
      .map((m) => m[1]!)
      .filter((spelling) => !GLOBALS.includes(spelling))
  );
}

describe('the help says what the table says', () => {
  it('every command has its usage, and every usage a command', () => {
    expect(Object.keys(COMMAND_HELP).sort()).toEqual(
      Object.keys(COMMANDS)
        .filter((name) => name !== 'help')
        .sort()
    );
  });

  it.each(Object.keys(COMMAND_HELP))(
    'pcl %s --help names exactly the options it takes',
    (name) => {
      const spec = TABLE[name]!;
      const specs = isGroup(spec) ? Object.values(spec.subcommands) : [spec];
      const taken = new Set(
        specs.flatMap((s) =>
          [...optionUses(s).keys()].flatMap((long) =>
            spellingsOf(OPTIONS[long]!)
          )
        )
      );
      const named = spellingsIn(COMMAND_HELP[name]!);
      // A short spelling may stand for the option in the usage line.
      const missing = [...taken].filter((spelling) => {
        if (named.has(spelling)) return false;
        const option = Object.values(OPTIONS).find((o) =>
          spellingsOf(o).includes(spelling)
        )!;
        return !spellingsOf(option).some((s) => named.has(s));
      });
      expect(missing, 'taken but not in the usage').toEqual([]);
      expect(
        [...named].filter((spelling) => !taken.has(spelling)),
        'in the usage but not taken'
      ).toEqual([]);
    }
  );

  it('the general help names every option, and nothing else', () => {
    const named = spellingsIn(HELP);
    expect(
      [...named].filter((spelling) => !ALL_SPELLINGS.includes(spelling)),
      'named but not an option'
    ).toEqual([]);
    expect(
      ALL_SPELLINGS.filter((spelling) => !named.has(spelling)),
      'an option the help never names'
    ).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  4. The parser's language
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The arguments a POSIX shell (or PowerShell, for these simple lines) would
 * hand to `pcl`, or null when the line is a synopsis rather than an
 * invocation: `<file>`, `[options]`, `a|b`, `...`.
 */
function shellWords(line: string): string[] | null {
  const words: string[] = [];
  let current: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === "'" || c === '"') {
      const end = line.indexOf(c, i + 1);
      if (end < 0) return null;
      current = (current ?? '') + line.slice(i + 1, end);
      i = end;
    } else if (c === '\\' && i + 1 < line.length) {
      current = (current ?? '') + line[++i];
    } else if (/\s/.test(c)) {
      if (current !== null) words.push(current);
      current = null;
    } else if (current === null && c === '#') {
      break;
    } else if ('|;&>'.includes(c) || (c === '2' && line.startsWith('2>', i))) {
      break;
    } else if ('<[]{}'.includes(c) || line.startsWith('...', i)) {
      return null;
    } else {
      current = (current ?? '') + c;
    }
  }
  if (current !== null) words.push(current);
  return words;
}

interface Invocation {
  readonly origin: string;
  readonly args: readonly string[];
}

/** A line starting with `pcl`, from a shell command, to its arguments. */
function invocationOf(origin: string, text: string): Invocation | null {
  const match = /^(?:\$\s+|>\s+|PS>\s*)?(?:npx\s+)?pcl(?:\s+(.*))?$/.exec(text);
  if (!match) return null;
  const words = shellWords(match[1] ?? '');
  return words === null ? null : { origin, args: words };
}

function filesUnder(dir: string, suffix: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full, suffix));
    else if (entry.name.endsWith(suffix)) out.push(full);
  }
  return out;
}

const SHELL_FENCES = new Set([
  '',
  'bash',
  'sh',
  'shell',
  'zsh',
  'console',
  'powershell',
  'pwsh',
  'ps1',
]);

/**
 * Lines of a shell fence that start with `pcl` and are not a command: the
 * output of one, or a diagram. Each must still be found where it is listed.
 */
const NOT_INVOCATIONS: ReadonlySet<string> = new Set([
  'pcl serve mcp: serving team.pcl over stdio (2 persona(s), 1 team(s), 0 workflow(s))',
]);

/**
 * Historical records of what the command line was on a given day; they are
 * not rewritten when it changes.
 */
const HISTORICAL = ['docs/changelog/'];

function documentedInvocations(): {
  invocations: Invocation[];
  unmatched: string[];
} {
  const files = [
    ...filesUnder(join(ROOT, 'docs'), '.md'),
    join(ROOT, 'README.md'),
    ...filesUnder(join(ROOT, 'examples'), '.md'),
  ].filter(
    (file) =>
      !HISTORICAL.some((prefix) =>
        file
          .slice(ROOT.length + 1)
          .replace(/\\/g, '/')
          .startsWith(prefix)
      )
  );
  const invocations: Invocation[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    let fence: string | null = null;
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i]!.trim();
      if (trimmed.startsWith('```')) {
        fence = fence === null ? trimmed.slice(3).trim() : null;
        continue;
      }
      if (fence === null || !SHELL_FENCES.has(fence)) continue;
      let text = trimmed;
      let j = i;
      while (text.endsWith('\\') && j + 1 < lines.length) {
        text = `${text.slice(0, -1)} ${lines[++j]!.trim()}`;
      }
      if (NOT_INVOCATIONS.has(text)) {
        seen.add(text);
        continue;
      }
      const origin = `${file.slice(ROOT.length + 1)}:${i + 1}`;
      const invocation = invocationOf(origin, text);
      if (invocation) invocations.push(invocation);
    }
  }
  return {
    invocations,
    unmatched: [...NOT_INVOCATIONS].filter((line) => !seen.has(line)),
  };
}

/** The `Examples:` of `pcl --help`. */
function helpExamples(): Invocation[] {
  const start = HELP.indexOf('\nExamples:\n');
  return HELP.slice(start)
    .split('\n')
    .map((line, i) => invocationOf(`pcl --help, example ${i}`, line.trim()))
    .filter((invocation): invocation is Invocation => invocation !== null);
}

/**
 * Argument vectors written in `tests/cli/`: array literals and `cli(...)`
 * arguments whose first string names a command. A variable stands for a
 * word; the property checked — grammar and parser agree — holds for any
 * vector, so a harvested array that is not one is still a fair probe.
 */
function testVectors(): Invocation[] {
  const names = new Set([
    ...Object.keys(COMMANDS),
    ...Object.keys(COMMAND_ALIASES),
  ]);
  const out: Invocation[] = [];
  for (const file of filesUnder(join(ROOT, 'tests/cli'), '.ts')) {
    const source = readFileSync(file, 'utf8');
    const lists = [
      ...source.matchAll(
        /\[\s*('[^'\n]*'(?:\s*,\s*(?:'[^'\n]*'|[A-Za-z_][\w.]*))*)\s*,?\s*\]/g
      ),
      ...source.matchAll(
        /\bcli\(\s*((?:'[^'\n]*'|[A-Za-z_][\w.]*)(?:\s*,\s*(?:'[^'\n]*'|[A-Za-z_][\w.]*))*)\s*,?\s*\)/g
      ),
    ];
    for (const match of lists) {
      const items = [
        ...match[1]!.matchAll(/'([^'\n]*)'|([A-Za-z_][\w.]*)/g),
      ].map((m) => (m[1] !== undefined ? m[1] : 'ARG'));
      const start = items.findIndex((item) => names.has(item));
      if (start < 0) continue;
      out.push({
        origin: `${file.slice(ROOT.length + 1)}: ${match[0].slice(0, 60)}`,
        args: items.slice(start),
      });
    }
  }
  return out;
}

const VALUE_FOR: Readonly<Record<OptionSpec['value'], string>> = {
  none: '',
  text: 'v',
  path: 'p.json',
  count: '3',
  size: '4',
  port: '8080',
  choice: '',
};

function goodValue(
  spec: OptionSpec,
  values: readonly string[] | undefined
): string[] {
  if (spec.value === 'none') return [];
  return [values?.[0] ?? VALUE_FOR[spec.value]];
}

/**
 * A positional whose words are a closed vocabulary the command checks while
 * parsing: `x.pcl` would make every probe of it an invalid base, and a
 * duplicate option on an invalid base is refused for the base, not for the
 * duplicate — so the probe would test nothing.
 */
const VALID_POSITIONALS: Readonly<Record<string, readonly string[]>> = {
  'registry account': ['list'],
  'registry audit': ['list'],
  'registry report': ['list'],
  'registry org': ['show', 'acme'],
};

/** A smallest invocation the table accepts, for each command path. */
function minimal(path: CommandPath): string[] {
  const args = [...path.words];
  const valid = VALID_POSITIONALS[path.label];
  if (valid !== undefined) return [...args, ...valid];
  for (const positional of path.spec.positionals) {
    if (positional.required) args.push('x.pcl');
  }
  for (const long of path.spec.required ?? []) {
    args.push(
      long,
      ...goodValue(OPTIONS[long]!, optionUses(path.spec).get(long))
    );
  }
  return args;
}

/** A probe set generated from the table, per command path. */
function generatedProbes(): Invocation[] {
  const probes: Invocation[] = [];
  const add = (origin: string, args: string[]) => probes.push({ origin, args });

  for (const path of PATHS) {
    const base = minimal(path);
    const uses = optionUses(path.spec);
    add(`${path.label}: minimal`, base);
    add(`${path.label}: --no-color first`, ['--no-color', ...base]);
    add(`${path.label}: --no-color last`, [...base, '--no-color']);
    add(`${path.label}: --help`, [...base, '--help']);
    add(`${path.label}: unknown option`, [...base, '--frobnicate']);
    add(`${path.label}: unknown option before`, ['--frobnicate', ...base]);
    add(`${path.label}: --password`, [...base, '--password', 'x']);
    add(`${path.label}: extra argument`, [...base, 'extra', 'more']);
    if (path.spec.positionals.some((p) => p.required)) {
      add(`${path.label}: no argument`, [...path.words]);
    }

    for (const spec of Object.values(OPTIONS)) {
      const values = uses.get(spec.long);
      for (const spelling of spellingsOf(spec)) {
        const value = goodValue(spec, values);
        add(`${path.label}: ${spelling}`, [...base, spelling, ...value]);
        add(`${path.label}: ${spelling} first`, [
          ...path.words,
          spelling,
          ...value,
          ...base.slice(path.words.length),
        ]);
        add(`${path.label}: ${spelling} before the command`, [
          spelling,
          ...value,
          ...base,
        ]);
      }
      if (!uses.has(spec.long)) continue;
      if (spec.value !== 'none') {
        add(`${path.label}: ${spec.long} without a value`, [
          ...base,
          spec.long,
        ]);
        add(`${path.label}: ${spec.long} bogus`, [
          ...base,
          spec.long,
          'bogus-value',
        ]);
        add(`${path.label}: ${spec.long} dash value`, [
          ...base,
          spec.long,
          '-x',
        ]);
      }
      add(`${path.label}: ${spec.long} twice`, [
        ...base,
        spec.long,
        ...goodValue(spec, values),
        spec.long,
        ...goodValue(spec, values),
      ]);
    }
  }

  // The session line, written as the command.
  for (const start of [
    '/persona',
    '@persona',
    '+Auditor',
    '-Auditor',
    '-q',
    '-v',
    '--x',
  ]) {
    add(`session line ${start}`, [start, 'status', '--file', 'team.pcl']);
  }
  add('session words with a dash', [
    'cmd',
    '/persona',
    '-Auditor',
    '-v',
    '--json',
  ]);
  add('pcl alone', []);
  add('--version', ['--version']);
  add('--version with a command', ['--version', 'check', 'x.pcl']);
  add('--no-color alone', ['--no-color']);
  add('unknown command', ['frobnicate']);
  add('alias', ['tokenize', 'x.pcl']);
  add('a port too large', ['serve', 'http', '--port', '65536']);
  add('a negative count', ['skill', 'search', '--limit', '-1']);
  return probes;
}

const DOCUMENTED = documentedInvocations();
const EXAMPLES = helpExamples();
const VECTORS = testVectors();
const PROBES = generatedProbes();

describe('commands.ebnf is the language parseArgv reads', () => {
  it('reads corpora large enough to mean something', () => {
    // 2026-12-07: 300+ documented invocations, 40+ help examples, 50+ test
    // vectors, several thousand generated probes.
    expect(DOCUMENTED.invocations.length).toBeGreaterThanOrEqual(250);
    expect(EXAMPLES.length).toBeGreaterThanOrEqual(40);
    expect(VECTORS.length).toBeGreaterThanOrEqual(30);
    expect(PROBES.length).toBeGreaterThanOrEqual(3000);
    expect(
      DOCUMENTED.unmatched,
      'NOT_INVOCATIONS that no longer exist'
    ).toEqual([]);
  });

  it.each(
    [...DOCUMENTED.invocations, ...EXAMPLES].map(
      (i) => [i.origin, i.args] as const
    )
  )('documented: %s', (_origin, args) => {
    const parsed = parseArgv(args);
    expect(
      parsed.kind === 'error'
        ? `${parsed.code}: ${parsed.message}`
        : 'accepted',
      `pcl ${args.join(' ')}`
    ).toBe('accepted');
    expect(inGrammar(args), `pcl ${args.join(' ')}`).toBe(true);
  });

  it('agrees with parseArgv on every vector of tests/cli', () => {
    const disagreements = VECTORS.filter(
      ({ args }) => inGrammar(args) !== expectedVerdict(args)
    ).map(
      ({ origin, args }) =>
        `${origin}: pcl ${args.join(' ')} — ${describeParse(args)}`
    );
    expect(disagreements).toEqual([]);
  });

  it('agrees with parseArgv on every generated probe', () => {
    const disagreements = PROBES.filter(
      ({ args }) => inGrammar(args) !== expectedVerdict(args)
    ).map(
      ({ origin, args }) =>
        `${origin}: pcl ${args.join(' ')} — grammar ${inGrammar(args) ? 'accepts' : 'refuses'}, ${describeParse(args)}`
    );
    expect(disagreements.slice(0, 20)).toEqual([]);
  });

  it('accepts and refuses on both sides of the probe set', () => {
    // A grammar that accepted everything, or nothing, would agree with a
    // parser that did the same; this says the probe set separates them.
    const accepted = PROBES.filter(
      ({ args }) => parseArgv(args).kind !== 'error'
    );
    const refused = PROBES.filter(
      ({ args }) => parseArgv(args).kind === 'error'
    );
    expect(accepted.length).toBeGreaterThan(500);
    expect(refused.length).toBeGreaterThan(1000);
  });
});

describe('parseArgv refuses what it does not read', () => {
  it.each(
    PATHS.flatMap((path) =>
      Object.values(OPTIONS)
        .filter((spec) => !optionUses(path.spec).has(spec.long))
        .filter((spec) => !(path.spec.sessionLine && spec.short))
        .map((spec) => [path.label, spec.long] as const)
    )
  )('pcl %s %s', (label, long) => {
    const path = PATHS.find((p) => p.label === label)!;
    const spec = OPTIONS[long]!;
    const parsed = parseArgv([
      ...minimal(path),
      long,
      ...goodValue(spec, undefined),
    ]);
    expect(parsed.kind === 'error' ? parsed.code : 'accepted').toBe(
      'inapplicable-option'
    );
  });

  it.each([
    [['run', 'f.pcl', '--persona', 'X'], 'inapplicable-option'],
    [['check', 'a.pcl', '--frob'], 'unknown-option'],
    [['--json', 'run', 'f.pcl'], 'misplaced-option'],
    [['run'], 'missing-argument'],
    [['parse', 'a.pcl', 'b.pcl'], 'extra-argument'],
    [['gen', 'f.pcl', '-t', 'cobol'], 'invalid-value'],
    [['run', 'f.pcl', '--input'], 'missing-value'],
    [['registry'], 'missing-subcommand'],
    [['registry', 'frob'], 'unknown-subcommand'],
    [['frob'], 'unknown-command'],
    [['registry', 'init', '--password', 'x'], 'secret-argument'],
    [['run', 'f.pcl', '--input', 'a', '--input', 'b'], 'duplicate-option'],
    [['sign', 'f.pcl'], 'missing-option'],
    [['repl', 'a.pcl', '--file', 'b.pcl'], 'conflicting-options'],
    [['repl', '--watch'], 'missing-option'],
    [['gen', 'f.pcl', '-t', 'json', '--persona', 'A'], 'conflicting-options'],
    [
      ['registry', 'export', 'out.json', '--db', 'r.json', '--backend', 'b'],
      'conflicting-options',
    ],
    [
      ['registry', 'init', '--backend', 'json-file', '--host', 'h'],
      'conflicting-options',
    ],
    [
      ['registry', 'init', '--backend', 'memory', '--db', 'r.json'],
      'conflicting-options',
    ],
    [
      ['registry', 'init', '--backend', 'postgres', '--pool-size', '0'],
      'invalid-value',
    ],
    [['registry', 'info', 'x', '--version', '1.0.0'], 'misplaced-option'],
    [['registry', 'list', '--sort', 'size'], 'invalid-value'],
    [['registry', 'search', 'q', '--field', 'author'], 'invalid-value'],
    [['skill', 'export', 's.md', '--format', 'yaml'], 'invalid-value'],
  ] as const)('pcl %j is refused: %s', (args, code) => {
    const parsed = parseArgv(args);
    expect(parsed.kind === 'error' ? parsed.code : 'accepted').toBe(code);
  });

  it('keeps every word of a session line, dashes included', () => {
    const parsed = parseArgv([
      'cmd',
      '-Auditor',
      '-v',
      '--file',
      'team.pcl',
      '-q',
    ]);
    expect(parsed.kind).toBe('command');
    if (parsed.kind !== 'command') return;
    expect(parsed.positionals).toEqual(['-Auditor', '-v']);
    expect(parsed.options).toEqual({ file: 'team.pcl', quiet: true });

    const direct = parseArgv(['-Auditor', '--file', 'team.pcl']);
    expect(direct.kind === 'command' && direct.direct).toBe(true);
    expect(direct.kind === 'command' && direct.positionals).toEqual([
      '-Auditor',
    ]);
  });

  it('checks every file it is given', () => {
    const parsed = parseArgv(['check', 'a.pcl', 'b.pcl', '--strict', 'c.pcl']);
    expect(parsed.kind === 'command' && parsed.positionals).toEqual([
      'a.pcl',
      'b.pcl',
      'c.pcl',
    ]);
  });

  it('keeps every value of a repeatable option, in order', () => {
    const parsed = parseArgv([
      'run',
      'f.pcl',
      '--tier',
      'a=1',
      '--tier',
      'b=2',
    ]);
    expect(parsed.kind === 'command' && parsed.options.tiers).toEqual([
      'a=1',
      'b=2',
    ]);
  });

  it('asks before it runs: --help anywhere is help', () => {
    expect(parseArgv(['init', '--force', '--help'])).toMatchObject({
      kind: 'help',
      topic: 'init',
    });
    expect(parseArgv(['tokenize', '-h'])).toMatchObject({
      kind: 'help',
      topic: 'lex',
    });
  });
});
