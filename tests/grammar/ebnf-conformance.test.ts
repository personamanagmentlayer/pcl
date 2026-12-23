/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — src/grammar/pcl.ebnf agrees with the parser
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `pcl.ebnf` is the language's written grammar, shipped in the npm package. It
 * once described an imperative language — `while`, `try`/`catch`, arrow
 * functions, `match` — that PCL refuses, and nothing noticed, because nothing
 * read the file. This test reads it and runs it:
 *
 * 1. **Well-formed.** It is parsed as ISO/IEC 14977 EBNF; every rule it names
 *    is defined, defined once, and reachable; the token-level grammar reaches
 *    no character-level rule except through a declared token class.
 * 2. **Closed vocabularies are the source's.** Its keyword and reserved-word
 *    lists are the lexer's sets, its hook names, duration units, access
 *    predicates, merge modes, backoff strategies and risk spellings are the
 *    constants the parser and analyzer read.
 * 3. **It is the parser's language.** It is run as a recognizer over the real
 *    lexer's tokens, against every `.pcl` example, every ```pcl block of
 *    `docs/`, and a probe set: what parses and compiles is in `pcl_file`, what
 *    parses is in `parsed_file`, and what the analyzer refuses as a form is
 *    not in `pcl_file`.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ACCESS_PREDICATES } from '../../src/access/vocabulary';
import {
  KEYWORDS,
  RESERVED,
  TokenType,
  tokenize,
  type Token,
} from '../../src/lexer';
import { parse } from '../../src/parser';
import {
  reachableFrom as reachableRules,
  readEbnf,
  recognizes as recognize,
  refsOf,
  terminalsOf,
} from './ebnf';
import { analyze } from '../../src/semantic';
import {
  DURATION_UNITS,
  HOOK_TYPES,
  MERGE_MODES,
  RISK_SPELLINGS,
  SUPPORTED_BACKOFF_STRATEGIES,
} from '../../src/types';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const GRAMMAR_FILE = join(ROOT, 'src/grammar/pcl.ebnf');

const GRAMMAR = readEbnf(readFileSync(GRAMMAR_FILE, 'utf8'));

// ─────────────────────────────────────────────────────────────────────────────
//  Recognizer over the real token stream
// ─────────────────────────────────────────────────────────────────────────────

/** A token, or one character of a `>`-compound the parser splits. */
interface Piece {
  readonly token: Token;
  readonly value: string;
  /** Pieces of one split token share an origin. */
  readonly origin: number;
}

/** The token classes the grammar's section 2 names, bound to token types. */
const TOKEN_CLASSES: Readonly<Record<string, readonly TokenType[]>> = {
  identifier: [TokenType.IDENTIFIER, TokenType.PERSONA_ID],
  string_literal: [TokenType.STRING],
  integer_literal: [
    TokenType.NUMBER_INT,
    TokenType.NUMBER_HEX,
    TokenType.NUMBER_OCTAL,
    TokenType.NUMBER_BINARY,
  ],
  decimal_integer: [TokenType.NUMBER_INT],
  float_literal: [TokenType.NUMBER_FLOAT],
  boolean_literal: [TokenType.BOOLEAN],
  null_literal: [TokenType.NULL],
  template_whole: [TokenType.TEMPLATE_LITERAL],
  template_head: [TokenType.TEMPLATE_HEAD],
  template_middle: [TokenType.TEMPLATE_MIDDLE],
  template_tail: [TokenType.TEMPLATE_TAIL],
  keyword_token: [TokenType.KEYWORD],
  command_prefix_token: [TokenType.COMMAND_PREFIX],
};

/** Token types a quoted terminal never matches: their text is data. */
const DATA_TOKENS: ReadonlySet<TokenType> = new Set([
  TokenType.STRING,
  TokenType.TEMPLATE_LITERAL,
  TokenType.TEMPLATE_HEAD,
  TokenType.TEMPLATE_MIDDLE,
  TokenType.TEMPLATE_TAIL,
  TokenType.NUMBER_INT,
  TokenType.NUMBER_FLOAT,
  TokenType.NUMBER_HEX,
  TokenType.NUMBER_OCTAL,
  TokenType.NUMBER_BINARY,
  TokenType.BOOLEAN,
  TokenType.NULL,
  TokenType.COMMAND_PREFIX,
]);

const SPLIT_ANGLE: ReadonlySet<TokenType> = new Set([
  TokenType.GT_GT,
  TokenType.GT_GT_GT,
  TokenType.GT_EQ,
  TokenType.GT_GT_EQ,
]);

function piecesOf(tokens: readonly Token[]): Piece[] {
  const pieces: Piece[] = [];
  tokens.forEach((token, origin) => {
    if (token.type === TokenType.EOF) return;
    if (SPLIT_ANGLE.has(token.type)) {
      for (const char of token.value)
        pieces.push({ token, value: char, origin });
    } else {
      pieces.push({ token, value: token.value, origin });
    }
  });
  return pieces;
}

/** The token stream as the shared recognizer’s alphabet. */
function recognizes(start: string, pieces: readonly Piece[]): boolean {
  return recognize(GRAMMAR, start, {
    length: pieces.length,
    terminal(value, at) {
      const first = pieces[at];
      if (!first || DATA_TOKENS.has(first.token.type)) return null;
      if (first.value === value) return at + 1;
      // A compound operator over the pieces of one split token: ">>", ">=".
      let text = '';
      let i = at;
      while (i < pieces.length && pieces[i]!.origin === first.origin) {
        text += pieces[i]!.value;
        i++;
        if (text === value) return i;
      }
      return null;
    },
    cls(name, at) {
      const types = TOKEN_CLASSES[name];
      if (!types) return undefined;
      const piece = pieces[at];
      return piece && types.includes(piece.token.type) ? at + 1 : null;
    },
  });
}

function tokensOf(source: string): Piece[] | null {
  const lexed = tokenize(source);
  return lexed.ok ? piecesOf(lexed.value) : null;
}

// ─────────────────────────────────────────────────────────────────────────────
//  The corpus
// ─────────────────────────────────────────────────────────────────────────────

interface Sample {
  readonly origin: string;
  readonly source: string;
}

function filesUnder(dir: string, suffix: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full, suffix));
    else if (entry.name.endsWith(suffix)) out.push(full);
  }
  return out;
}

function docBlocks(): Sample[] {
  const samples: Sample[] = [];
  for (const file of filesUnder(join(ROOT, 'docs'), '.md')) {
    const lines = readFileSync(file, 'utf8').split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]!.trim() !== '```pcl') continue;
      let end = i + 1;
      while (end < lines.length && lines[end]!.trim() !== '```') end++;
      samples.push({
        origin: `${file.slice(ROOT.length + 1)}:${i + 2}`,
        source: lines.slice(i + 1, end).join('\n'),
      });
      i = end;
    }
  }
  return samples;
}

const FILES: Sample[] = [
  ...filesUnder(join(ROOT, 'examples'), '.pcl'),
  ...filesUnder(join(ROOT, 'docs/examples'), '.pcl'),
].map((file) => ({
  origin: file.slice(ROOT.length + 1),
  source: readFileSync(file, 'utf8'),
}));

const CORPUS: Sample[] = [...FILES, ...docBlocks()];

/**
 * Diagnostics the analyzer gives to a **form** this grammar leaves out of
 * `pcl_file`: a source carrying one is outside the language, by construction.
 */
const FORM_REFUSALS: ReadonlySet<string> = new Set([
  'E_SEMANTIC_011', // loop or <-> without a bound
  'E_SEMANTIC_022', // break, continue in a workflow
  'E_SEMANTIC_026', // a command in a file
  'E_SEMANTIC_060', // a fn body
  'E_SEMANTIC_063', // an imperative construct, let and var included
  'E_SEMANTIC_075', // a hook body
  'E_SEMANTIC_106', // a modifier other than pub
  'E_SEMANTIC_114', // an import or export form
  'E_SEMANTIC_124', // a decorator (ADR-039 D1)
  'E_SEMANTIC_125', // type parameters outside a type alias, type arguments on a name (D2)
  'E_SEMANTIC_131', // an index signature, a bare method, readonly in an interface (ADR-040 D5)
  'E_SEMANTIC_134', // an enum value that is not a literal, a float included
  'E_SEMANTIC_135', // an enum with no member
]);

/**
 * Diagnostics that fall on a form the grammar narrows *and* on content it
 * leaves to the analyzer — a condition outside the evaluator's subset, a
 * capitalised merge mode, a fn without a return type or with `async`, a merge
 * configuration block or a merge argument no mode reads. A source carrying one
 * is not required to be in `pcl_file`, nor out of it; the probes pin the form.
 */
const MAY_NARROW: ReadonlySet<string> = new Set([
  'E_SEMANTIC_007',
  'E_SEMANTIC_019',
  'E_SEMANTIC_043',
  'E_SEMANTIC_065',
  'E_SEMANTIC_081',
  // `override fn` in a persona is in the language and refused only when
  // nothing is inherited; before a top-level or interface fn it is a form.
  'E_SEMANTIC_133',
  // ADR-042: a `${…}` holding something other than a name, and a constant
  // whose value is not a constant expression, are forms the grammar leaves
  // out — and a name that is not a constant (`${input}`, `const X = A`
  // naming a persona) is content the analyzer decides.
  'E_SEMANTIC_141',
  'E_SEMANTIC_145',
  // ADR-043: a step argument that is no member reference nor input.field is
  // a form the grammar narrows; one of another enum, an unknown parameter or
  // a bound argument naming none is content the analyzer decides.
  'E_SEMANTIC_153',
  // ADR-044: a slot without a bound is a form the grammar leaves out; a
  // shape outside Name/Identifier or a bound outside 1..64 is content the
  // analyzer decides on the AST.
  'E_SEMANTIC_156',
  // ADR-054 D6: an action written as a call, `notify()`, is a form the
  // grammar leaves out; a name that is no capability, or a capability whose
  // input is not the transition payload, is content the analyzer decides.
  'E_SEMANTIC_182',
]);

interface Verdict {
  readonly parses: boolean;
  readonly codes: ReadonlySet<string>;
  readonly hasCommand: boolean;
}

function verdictOf(source: string): Verdict {
  const parsed = parse(source);
  if (!parsed.ok || parsed.value.errors.length > 0) {
    return { parses: false, codes: new Set(), hasCommand: false };
  }
  // `analyze()` returns ok:true *with* diagnostics — `result.ok` proves nothing.
  const analysis = analyze(parsed.value.program);
  const codes = new Set(
    analysis.ok ? analysis.value.errors.map((e) => e.code) : []
  );
  return { parses: true, codes, hasCommand: codes.has('E_SEMANTIC_026') };
}

// ─────────────────────────────────────────────────────────────────────────────
//  1. Well-formed
// ─────────────────────────────────────────────────────────────────────────────

function reachableFrom(roots: readonly string[]): Set<string> {
  // A token class (section 2) is a leaf: its body is prose, not a rule.
  return reachableRules(GRAMMAR, roots, new Set(Object.keys(TOKEN_CLASSES)));
}

/** Rules nothing else references, each for a stated reason. */
const ROOTS = [
  'pcl_file', // the language
  'parsed_file', // what the parser reads, refusals included
  'token', // the lexical grammar
  'comment',
  'whitespace',
  'risk_level', // a vocabulary the analyzer checks; the parser reads a name
];

describe('pcl.ebnf is well-formed', () => {
  it('defines every rule it references', () => {
    const undefinedRefs = [...GRAMMAR.values()]
      .flatMap((body) => [...refsOf(body)])
      .filter((name) => !GRAMMAR.has(name));
    expect([...new Set(undefinedRefs)]).toEqual([]);
  });

  it('has no rule unreachable from its roots', () => {
    const reached = reachableFrom(ROOTS);
    expect([...GRAMMAR.keys()].filter((name) => !reached.has(name))).toEqual(
      []
    );
  });

  it('keeps the token-level grammar off the character-level rules', () => {
    // A token class (section 2) is a leaf: the recognizer binds it to a token
    // type and never descends into the lexical rules it names in prose.
    const lexical = reachableFrom(['token', 'comment', 'whitespace']);
    const syntactic = reachableFrom(['pcl_file', 'parsed_file']);
    expect([...syntactic].filter((name) => lexical.has(name))).toEqual([]);
  });

  it('binds every token class of section 2, and only those', () => {
    const classes = [...GRAMMAR.entries()]
      .filter(([, body]) => body.t === 'special')
      .map(([name]) => name)
      .filter(
        (name) =>
          !['source_character', 'line_terminator', 'ascii_letter'].includes(
            name
          )
      );
    expect(classes.sort()).toEqual(Object.keys(TOKEN_CLASSES).sort());
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  2. Closed vocabularies
// ─────────────────────────────────────────────────────────────────────────────

const vocabulary = (rule: string): string[] =>
  terminalsOf(GRAMMAR.get(rule)!).sort();

describe('the closed vocabularies of pcl.ebnf are the source code’s', () => {
  it('keyword is the lexer’s KEYWORDS, less the four words read first as literals', () => {
    const literals = ['true', 'false', 'null', 'none'];
    // The set lists them, and the lexer classifies them as literals before it
    // consults it: none of the four is ever a KEYWORD token.
    for (const word of literals) {
      expect(KEYWORDS.has(word)).toBe(true);
      const lexed = tokenize(word);
      if (!lexed.ok) throw new Error('tokenize() is expected to return Ok');
      expect(lexed.value[0]!.type).not.toBe(TokenType.KEYWORD);
    }
    expect(vocabulary('keyword')).toEqual(
      [...KEYWORDS].filter((w) => !literals.includes(w)).sort()
    );
  });

  it.each([
    ['reserved_word', [...RESERVED]],
    ['hook_name', [...HOOK_TYPES]],
    ['duration_unit', [...DURATION_UNITS]],
    ['access_predicate', [...ACCESS_PREDICATES]],
    ['merge_mode_name', [...MERGE_MODES]],
    ['risk_level', Object.keys(RISK_SPELLINGS)],
  ])('%s', (rule, expected) => {
    expect(vocabulary(rule)).toEqual([...expected].sort());
  });

  it('retry backoff strategies are the ones the runtime implements', () => {
    const backoff = terminalsOf(GRAMMAR.get('retry_option')!).filter((t) =>
      ['constant', 'linear', 'exponential', 'fibonacci', 'random'].includes(t)
    );
    expect(backoff.sort()).toEqual([...SUPPORTED_BACKOFF_STRATEGIES].sort());
  });

  it.each(vocabulary('comparison_operator'))(
    'constraint operator %s parses to itself',
    (op) => {
      const value = op === 'in' ? '["a"]' : '"a"';
      const parsed = parse(
        `persona P {\n  intent: "p"\n  constraints { tone ${op} ${value} }\n}`
      );
      if (!parsed.ok) throw new Error('parse() is expected to return Ok');
      expect(parsed.value.errors).toEqual([]);
    }
  );

  it.each(vocabulary('condition_function'))(
    'condition function %s is applied, not refused',
    (fn) => {
      const parsed = parse(
        `persona A { intent: "a" }\nworkflow W {\n  input: String\n  when: ${fn}(input)\n  steps: A\n}`
      );
      if (!parsed.ok) throw new Error('parse() is expected to return Ok');
      const analysis = analyze(parsed.value.program);
      if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
      expect(analysis.value.errors.map((e) => e.code)).toEqual([]);
    }
  );
});

// ─────────────────────────────────────────────────────────────────────────────
//  3. The parser's language
// ─────────────────────────────────────────────────────────────────────────────

describe('pcl.ebnf recognizes what the parser and the analyzer accept', () => {
  it('reads a corpus large enough to mean something', () => {
    expect(FILES.length).toBeGreaterThanOrEqual(10);
    expect(CORPUS.length).toBeGreaterThanOrEqual(150);

    // The assertions below skip what they cannot judge; this says how much
    // they do judge, so a corpus that stopped compiling cannot pass in silence.
    let inLanguage = 0;
    let refusedForm = 0;
    for (const { source } of CORPUS) {
      if (tokensOf(source) === null) continue;
      const verdict = verdictOf(source);
      if (!verdict.parses) continue;
      const codes = [...verdict.codes];
      if (codes.some((c) => FORM_REFUSALS.has(c))) refusedForm++;
      else if (!codes.some((c) => MAY_NARROW.has(c))) inLanguage++;
    }
    // 254 and 26 on 2026-12-07, out of 370 samples.
    expect(inLanguage).toBeGreaterThanOrEqual(240);
    expect(refusedForm).toBeGreaterThanOrEqual(20);
  });

  const cases = CORPUS.map((sample) => [sample.origin, sample.source] as const);

  it.each(cases)('%s', (_origin, source) => {
    const pieces = tokensOf(source);
    if (pieces === null) return; // a lexical error: no token stream to judge
    const verdict = verdictOf(source);
    if (!verdict.parses) return;

    if (!verdict.hasCommand) {
      expect(
        recognizes('parsed_file', pieces),
        'parsed, so in parsed_file'
      ).toBe(true);
    }
    const refused = [...verdict.codes].filter((c) => FORM_REFUSALS.has(c));
    if (refused.length > 0) {
      expect(
        recognizes('pcl_file', pieces),
        `refused as a form (${refused.join(', ')}), so not in pcl_file`
      ).toBe(false);
    } else if (![...verdict.codes].some((c) => MAY_NARROW.has(c))) {
      expect(recognizes('pcl_file', pieces), 'compiles, so in pcl_file').toBe(
        true
      );
    }
  });
});

const PERSONAS = 'persona A { intent: "a" }\npersona B { intent: "b" }\n';

/** Forms the language accepts, one construct each. */
/** A state machine whose `on_transition` entry is `${action}` (ADR-054). */
const machineWith = (action: string): string =>
  'persona Author { intent: "write" capabilities: [notify] }\n' +
  'capability notify { input { machine: String, from: String, to: String, outcome: String } output { sent: Bool } }\n' +
  'state_machine M {\n initial: A\n final: [B]\n states { A { run: Author } B }\n' +
  ` transitions { A -> B }\n on_transition { ${action} } }`;

const ACCEPTED: readonly (readonly [string, string])[] = [
  // ADR-054: a state machine — outcomes, a bound, an action named.
  [
    'a state machine',
    'persona Author { intent: "write" capabilities: [notify] }\npersona Reviewer { intent: "review" }\n' +
      'capability notify { input { machine: String, from: String, to: String, outcome: String } output { sent: Bool } }\n' +
      'state_machine Review {\n initial: Draft\n final: [Done, Rejected]\n max_transitions: 6\n' +
      ' states { Draft { run: Author } Check { run: Reviewer, outcomes: [ok, redo, no] } Done Rejected }\n' +
      ' transitions { Draft -> Check  Check -> Done on ok  Check -> Draft on redo  Check -> Rejected on [no] }\n' +
      ' on_transition { Draft -> Check: notify } }',
  ],
  ['a state machine action named', machineWith('A -> B: notify')],
  // ADR-043: a parameter, read in a template, bound to a fn argument, bound
  // by a step, fixed by a descendant.
  [
    'persona parameters',
    'enum Lang { Ts = "TypeScript", Py = "Python" }\nenum Region { Eu = "eu", Us = "us" }\npersona R {\n param language: Lang = Lang.Ts\n param region: Region\n intent: `Review ${language} code`\n fn search(q: String, region: Region = region) -> { hits: Array<String> } }\npersona Py extends R { const language = Lang.Py }\nworkflow W { input: { language: Lang }\n steps: R(language: input.language, region: Region.Eu) }',
  ],
  // ADR-044: a template's slots, read in its intent and a descendant's.
  [
    'template slots',
    'persona Concierge {\n slot customer: Name(max: 48)\n slot tenant: Identifier(max: 16)\n intent: `Assist ${customer} of ${tenant}`\n}\npersona Child extends Concierge { intent: `Hello ${customer}` }',
  ],
  ['triple-quoted string', 'persona Z { intent: """multi\nline""" }'],
  ['single quotes', "persona Z { intent: 'single' }"],
  // ADR-042: a template substitutes a name, never an expression.
  ['template', 'const Name = "z"\npersona Z { intent: `hello ${Name}` }'],
  [
    'constants: file, typed, exported, read bare and in a template',
    'const Company = "Acme"\nconst Rounds: Int = 3\nexport const Max = -1\nconst Tags = ["a", Company]\nconst Limits = { a: Company, b: 2 }\npersona Z { intent: `For ${Company}`\n description: Company\n metadata: { rounds: Rounds, max: Max, tags: Tags, limits: Limits } }',
  ],
  [
    'a module constant read by path',
    'const Company = "Acme"\nmodule Brand { export const Tagline = `${Company}, reviewed` }\npersona Z { intent: Brand::Tagline\n description: `${Brand::Tagline}` }',
  ],
  [
    'a persona constant redefined by a child, override optional',
    'persona R { const language = "TypeScript"\n intent: `Review ${language} code` }\npersona P extends R { const language = "Python" }\npersona J extends R { override const language = "Java" }',
  ],
  [
    'templates in constraints and skill instructions',
    'const Lang = "TypeScript"\nskill S { description: "s"\n instructions: `Use ${Lang}` }\npersona Z requires(S) { intent: "z"\n verify { secrets: "no-secrets" }\n constraints { `Only ${Lang}` `No ${Lang} secrets` -> secrets } }',
  ],
  [
    'an enum member in a constant and a template',
    'enum Channel { Email, Sms = "text" }\nconst Main = Channel.Sms\npersona Z { intent: `Answer by ${Channel.Email} or ${Main}` }',
  ],
  [
    'an uppercase bare name in a persona is a value (ADR-042 D3)',
    'const Company = "Acme"\npersona Z { intent: Company\n output_format: ADR }',
  ],
  ['hex number', 'persona Z { intent: "z"\n max_tokens: 0x10 }'],
  ['property with =', 'persona Z { intent = "z" }'],
  ['pub', 'pub persona Q { intent: "q" }'],
  ['export a declaration', 'export persona Q { intent: "q" }'],
  ['export a list', `${PERSONAS}export { A, B }`],
  ['module', 'module ns { export module sub { persona M { intent: "m" } } }'],
  [
    'module path',
    'module R { export persona C { intent: "c" } }\nteam T { members: [R::C] }',
  ],
  // ADR-041 A: a path in a value, P1/P2 of the addendum.
  [
    'a path in a value (when, if)',
    `module Review { export enum Channel { Email, Sms } }\n${PERSONAS}workflow W { input: { c: Review::Channel }\n when: input.c != Review::Channel.Sms\n steps: if input.c == Review::Channel.Email then A else B }`,
  ],
  [
    'a path in a value through nested modules',
    `module Outer { export module Inner { export enum Channel { Email } } }\n${PERSONAS}workflow W { when: input == Outer::Inner::Channel.Email steps: A }`,
  ],
  // P3: after a loop bound, `::` is still the composition operator.
  ...[
    'loop A while input.ready :: B',
    'loop A until iteration > 2 :: B',
    'loop A for x in input.items :: B',
    'loop A while input.c == Review::Channel.Email :: B',
  ].map(
    (steps) =>
      [
        `a loop bound then "::" (${steps})`,
        `module Review { export enum Channel { Email } }\n${PERSONAS}workflow W { steps: ${steps} }`,
      ] as const
  ),
  ['type alias', 'type Out = { a: String, b: Int? }'],
  ['literal union', 'type Mode = "draft" | "final"'],
  ['generic alias', 'type Box<T> = { value: T }'],
  ['nested generic', 'type N = Array<Array<Int>>'],
  ['tuple and array', 'type T = [String, Int]\ntype U = (String | Int)[]'],
  ['interface', 'interface Reviewer { intent: String\n verify { secrets } }'],
  ['enum', 'enum Level { Low, High }'],
  [
    'enum values',
    'enum Channel { email, sms = "text", fax = 3, low = -1, on = true }',
  ],
  [
    'object type fields',
    'type N = { readonly id: Int, "x-y": Bool, lang?: String }',
  ],
  [
    'capability',
    'capability Search { description: "s"\n input { q: String }\n output { hits: Array<String> } }',
  ],
  [
    'team',
    `${PERSONAS}team T { members: [A, B, 3 x A]\n merge: debate\n topic: "plan"\n timeout: 45s }`,
  ],
  [
    'team weights',
    `${PERSONAS}team T { members: [A, B]\n merge: weighted\n weights { A: 0.6  B: 0.4 } }`,
  ],
  [
    'team quorum and conflict',
    `${PERSONAS}team T { members: [A, B]\n merge: vote\n quorum: 2/2\n conflict: A > B }`,
  ],
  [
    'team delegate',
    `${PERSONAS}team T { members: [A, B]\n delegate { billing: A, "tech support": B } }`,
  ],
  [
    'team retry',
    `${PERSONAS}team T { members: [A, B]\n quorum: 1/2\n retry: 2 }`,
  ],
  [
    'team retry configuration',
    `${PERSONAS}team T { members: [A, B]\n retry: { count: 3, delay: 500ms, backoff: exponential, maxDelay: 5s, jitter: true } }`,
  ],
  [
    'merge with arguments',
    `${PERSONAS}team T { members: [A, B]\n merge: debate(rounds: 3) }`,
  ],
  [
    'router',
    `${PERSONAS}router R { rules: [ { topic: "x", tags: ["a", "b"], route: A } ] fallback: B }`,
  ],
  [
    'experiment (ADR-067 D6)',
    `${PERSONAS}experiment E {\n assign_by: caller\n seed: "2026-12"\n arms { x: A 87.5%  y: B 12.5% }\n}`,
  ],
  [
    'experiment with a constant seed, targeted by a router and route(E)',
    `${PERSONAS}const Seed = "s"\nexperiment E { assign_by: caller; seed: Seed; arms { x: A 50%, y: B 50% } }\nrouter R { rules: [ { topic: "x", route: E } ] fallback: A }\nworkflow W { steps: route(E) -> route(R) }`,
  ],
  [
    'experiment used as an ordinary name',
    `persona experiment { intent: "a name, not a declaration" }`,
  ],
  [
    'workflow operators',
    `${PERSONAS}workflow W { steps: (A || B) -> merge(consensus) ~> A >>> B }`,
  ],
  [
    'bounded feedback',
    `${PERSONAS}workflow W { steps: (A <->(3) B) <->(2) A }`,
  ],
  [
    'loops',
    `${PERSONAS}workflow W { input: String\n steps: loop A times 3 -> loop B until isEmpty(result) }`,
  ],
  [
    'if step',
    `${PERSONAS}workflow W { input: String\n steps: if isEmpty(input) then A else B }`,
  ],
  [
    'workflow policies',
    `${PERSONAS}workflow W { input: String\n when: !isEmpty(input)\n timeout: 5m\n retry: { count: 2, delay: 1s, backoff: exponential, jitter: true }\n fallback: B\n on_failure: escalate(B, 2)\n steps: A }`,
  ],
  [
    'gates, route, approval',
    `${PERSONAS}router R { rules: [ { topic: "x", route: A } ] fallback: B }\nworkflow W {\n gates { tests: "typescript.test" }\n request { topic: "x" }\n steps: A -> gate(tests) -> route(R) -> approval("ship it", 30m, role("release-manager"))\n}`,
  ],
  [
    'persona governance',
    `capability Search { description: "s"\n input { q: String }\n output { hits: Array<String> } }
persona R {
  intent: "r"
  risk: high because "writes to production"
  verify { secrets: "output.no-secrets" }
  on_violation: regenerate(2)
  on_stream: buffer
  providers { anthropic: 0.7  openai: 0.3 }
  capabilities: [Search]
  approval { default within 15m  role("release-manager")  capability Search within 5m }
  memory { see: session  dedupe: exact }
  cache: exact(ttl: 10m)
  @onActivate(Search)
  constraints { "never leak a credential" -> secrets  depth <= 3 }
  skills { "review" }
  tags { security }
  lock: "production seal"
}`,
  ],
  [
    'override fn',
    'interface I { fn s(q: String) -> { r: String } }\npersona P implements I { intent: "p"\n override fn s(q: String) -> { r: String } }',
  ],
  [
    'inline lists',
    'persona L { intent: "l"\n skills { "a", "b" }\n constraints: ["c"]\n tags: ["t"] }',
  ],
  [
    'skill',
    'skill S { instructions: "x"\n tools: ["Read"]\n constraints { "be brief" }\n examples: [ { description: "d", code: "c" } ] }',
  ],
];

/** Forms the parser reads and the analyzer refuses, with the code it gives. */
const REFUSED: readonly (readonly [string, string, string])[] = [
  // ADR-054 D6: an action names a capability; the call is code in a file.
  [
    'a state machine action called',
    machineWith('A -> B: notify()'),
    'E_SEMANTIC_182',
  ],
  [
    'a state machine action called with arguments',
    machineWith('A -> B: notify("x", 1)'),
    'E_SEMANTIC_182',
  ],
  ['if statement', 'if (a) { b() }', 'E_SEMANTIC_063'],
  ['try/catch', 'try { a() } catch (e) { b() }', 'E_SEMANTIC_063'],
  ['let', 'let x = 1', 'E_SEMANTIC_063'],
  ['var', 'var x = 1', 'E_SEMANTIC_063'],
  // ADR-042: a template substitutes a name; a constant names a literal.
  ['a literal in ${…}', 'persona Z { intent: `hello ${1}` }', 'E_SEMANTIC_141'],
  [
    'an operator in ${…}',
    'const A = "a"\npersona Z { intent: `hello ${A + A}` }',
    'E_SEMANTIC_141',
  ],
  [
    'a call in ${…}',
    'persona Z { intent: `hello ${length(input)}` }',
    'E_SEMANTIC_141',
  ],
  [
    'an operator in a constant',
    'const X = 1 + 2\npersona Z { intent: "z"\n max_tokens: X }',
    'E_SEMANTIC_145',
  ],
  ['bare expression', 'f(1)', 'E_SEMANTIC_063'],
  [
    'ternary value',
    'persona Z { intent: "z"\n tone: a ? "x" : "y" }',
    'E_SEMANTIC_063',
  ],
  ['arrow value', 'persona Z { intent: "z"\n f: (x) => x }', 'E_SEMANTIC_063'],
  ['match', 'match x { 1 => a, _ => b }', 'E_SEMANTIC_063'],
  [
    'call step',
    `${PERSONAS}workflow W { steps: A -> Foo(1) }`,
    'E_SEMANTIC_063',
  ],
  [
    'break step',
    `${PERSONAS}workflow W { steps: A -> break }`,
    'E_SEMANTIC_022',
  ],
  [
    'unbounded loop',
    `${PERSONAS}workflow W { steps: loop A }`,
    'E_SEMANTIC_011',
  ],
  [
    'unbounded feedback',
    `${PERSONAS}workflow W { steps: A <-> B }`,
    'E_SEMANTIC_011',
  ],
  [
    'hook body',
    'persona H { intent: "h"\n @onActivate { foo() } }',
    'E_SEMANTIC_075',
  ],
  [
    'fn body',
    'fn scan(url: String) -> { n: Int } { return 1 }',
    'E_SEMANTIC_060',
  ],
  ['priv', 'priv persona Q { intent: "q" }', 'E_SEMANTIC_106'],
  [
    'override on a top-level fn',
    'override fn s(q: String) -> { r: String }',
    'E_SEMANTIC_133',
  ],
  [
    'override on an interface fn',
    'interface I { override fn s(q: String) -> { r: String } }',
    'E_SEMANTIC_133',
  ],
  [
    'override on a property',
    'persona Q { override intent: "q" }',
    'E_SEMANTIC_106',
  ],
  ['default import', 'import A from "./x.pcl"', 'E_SEMANTIC_114'],
  [
    'export default',
    'export default persona Q { intent: "q" }',
    'E_SEMANTIC_114',
  ],
  [
    'merge configuration',
    `${PERSONAS}team T { members: [A, B]\n merge: { mode: debate } }`,
    'E_SEMANTIC_081',
  ],
  // ADR-039: parsed so the refusal carries the span, and refused by the analyzer.
  [
    'a decorator on a persona',
    '@deprecated("x") persona Q { intent: "q" }',
    'E_SEMANTIC_124',
  ],
  [
    'a decorator on a member',
    'persona Q { @secret intent: "q" }',
    'E_SEMANTIC_124',
  ],
  [
    'a misspelt hook before a member',
    'persona Q {\n @onActivte(notify)\n intent: "q" }',
    'E_SEMANTIC_124',
  ],
  [
    'a decorator on a fn parameter',
    'fn f(@x q: String) -> { r: String }',
    'E_SEMANTIC_124',
  ],
  [
    'type parameters on a persona',
    'persona Q<T> { intent: "q" }',
    'E_SEMANTIC_125',
  ],
  [
    'type parameters on a team',
    `${PERSONAS}team T<X> { members: [A] }`,
    'E_SEMANTIC_125',
  ],
  [
    'type parameters on an interface',
    'interface I<T> { intent: String }',
    'E_SEMANTIC_125',
  ],
  [
    'type arguments on extends',
    `${PERSONAS}persona Q extends A<String> { intent: "q" }`,
    'E_SEMANTIC_125',
  ],
  ['a computed enum value', 'enum E { a = 1 + 2 }', 'E_SEMANTIC_134'],
  ['a named enum value', 'enum E { a = other }', 'E_SEMANTIC_134'],
  [
    'type arguments on requires',
    'skill S { instructions: "x" }\npersona Q requires(S<Int>) { intent: "q" }',
    'E_SEMANTIC_125',
  ],
];

/** Token sequences the parser refuses outright. */
const UNPARSED: readonly (readonly [string, string])[] = [
  // Read whole by the parser and refused there, E_SEMANTIC_136 (ADR-041 D7).
  ['a qualified module name', 'module a::b { }'],
  ['a second parent', 'persona A extends B, C { intent: "a" }'],
  // ADR-042 D1, D2: one name, one value, in a file, a module or a persona.
  ['a const pattern (E_SEMANTIC_146)', 'const { a } = x'],
  ['several constants in one statement (E_SEMANTIC_146)', 'const a = 1, b = 2'],
  ['a const with no value (E_SEMANTIC_146)', 'const a'],
  [
    'a const named by a reserved word, never readable as a value (E_SEMANTIC_146)',
    'const Map = { a: 1 }',
  ],
  [
    'a const in a team body (E_SEMANTIC_146)',
    `${PERSONAS}team T { members: [A]\n const x = 1 }`,
  ],
  [
    'a const in a workflow body (E_SEMANTIC_146)',
    `${PERSONAS}workflow W { steps: A\n const x = 1 }`,
  ],
  [
    'a const in a skill body (E_SEMANTIC_146)',
    'skill S { instructions: "x"\n const x = 1 }',
  ],
  [
    'a const in an interface body (E_SEMANTIC_146)',
    'interface I { const x = 1 }',
  ],
  [
    'a const in a router body (E_SEMANTIC_146)',
    `${PERSONAS}router R { const x = 1\n rules: [ { topic: "x", route: A } ] fallback: B }`,
  ],
  // ADR-043 D1, D2: one name, one enum, one optional member, in a persona.
  [
    'a param in a team body (E_SEMANTIC_152)',
    `${PERSONAS}team T { param x: E\n members: [A] }`,
  ],
  [
    'a param in a workflow body (E_SEMANTIC_152)',
    `${PERSONAS}workflow W { param x: E\n steps: A }`,
  ],
  [
    'a param in a skill body (E_SEMANTIC_152)',
    'skill S { param x: E\n instructions: "x" }',
  ],
  [
    'a param in an interface body (E_SEMANTIC_152)',
    'interface I { param x: E }',
  ],
  [
    'a param in a router body (E_SEMANTIC_152)',
    `${PERSONAS}router R { param x: E\n rules: [ { topic: "x", route: A } ] fallback: B }`,
  ],
  ['a param at the top of a file (E_SEMANTIC_152)', 'param x: E'],
  ['a param in a module (E_SEMANTIC_152)', 'module M { param x: E }'],
  [
    'several parameters in one member (E_SEMANTIC_152)',
    'persona P { param a, b: E\n intent: "p" }',
  ],
  [
    'a param with no type (E_SEMANTIC_152)',
    'persona P { param a\n intent: "p" }',
  ],
  [
    'a param default that is no member (E_SEMANTIC_152)',
    'persona P { param a: E = "x"\n intent: "p" }',
  ],
  [
    'a param named by a reserved word (E_SEMANTIC_152)',
    'persona P { param tone: E\n intent: "p" }',
  ],
  [
    'override param (E_SEMANTIC_152)',
    'persona P { override param a: E\n intent: "p" }',
  ],
  [
    'a param typed with a literal union (E_SEMANTIC_149)',
    'persona P { param a: "x" | "y"\n intent: "p" }',
  ],
  // ADR-044 D1, D2: one name, one shape, one bound, in a persona body.
  [
    'a slot in a team body (E_SEMANTIC_154)',
    `${PERSONAS}team T { slot x: Name(max: 4)\n members: [A] }`,
  ],
  [
    'a slot in a workflow body (E_SEMANTIC_154)',
    `${PERSONAS}workflow W { slot x: Name(max: 4)\n steps: A }`,
  ],
  [
    'a slot in a skill body (E_SEMANTIC_154)',
    'skill S { slot x: Name(max: 4)\n instructions: "x" }',
  ],
  [
    'a slot in an interface body (E_SEMANTIC_154)',
    'interface I { slot x: Name(max: 4) }',
  ],
  [
    'a slot in a router body (E_SEMANTIC_154)',
    `${PERSONAS}router R { slot x: Name(max: 4)\n rules: [ { topic: "x", route: A } ] fallback: B }`,
  ],
  ['a slot at the top of a file (E_SEMANTIC_154)', 'slot x: Name(max: 4)'],
  ['a slot in a module (E_SEMANTIC_154)', 'module M { slot x: Name(max: 4) }'],
  [
    'several slots in one member (E_SEMANTIC_154)',
    'persona P { slot a, b: Name(max: 4)\n intent: `${a}` }',
  ],
  [
    'a slot with no shape (E_SEMANTIC_154)',
    'persona P { slot a\n intent: "p" }',
  ],
  [
    'a slot with a default (E_SEMANTIC_154)',
    'persona P { slot a: Name(max: 4) = "Acme"\n intent: `${a}` }',
  ],
  [
    'a slot named by a reserved word (E_SEMANTIC_154)',
    'persona P { slot team: Name(max: 4)\n intent: "p" }',
  ],
  [
    'override slot (E_SEMANTIC_154)',
    'persona P { override slot a: Name(max: 4)\n intent: `${a}` }',
  ],
  [
    'a slot bound under another key (E_SEMANTIC_156)',
    'persona P { slot a: Name(len: 4)\n intent: `${a}` }',
  ],
  // ADR-042 D7: a substitution holds one name and is closed.
  ['two names in one ${…}', 'persona Z { intent: `a ${b c} d` }'],
  ['a function type', 'type F = (x: Int) -> String'],
  ['keyof', 'type K = keyof Config'],
  ['a float literal type', 'type F = 1.5'],
  ['a method in an object type', 'type F = { f(x: String): Int }'],
  [
    'an index signature in an object type',
    'type M = { a: String, [k: String]: Int }',
  ],
  [
    'is as a constraint operator',
    'persona P { intent: "p"\n constraints { tone is "x" } }',
  ],
  ['a property without a value', 'persona P { intent }'],
  ['a quoted persona name', 'persona "My Persona" { intent: "p" }'],
  [
    'a unit-less duration',
    'persona A { intent: "a" }\nworkflow W { timeout: 30\n steps: A }',
  ],
  // ADR-039: refused by the parser itself, with their own codes.
  [
    'a nested persona (E_SEMANTIC_126)',
    'persona O { intent: "o"\n persona I { intent: "i" } }',
  ],
  [
    'a #Name value (E_SEMANTIC_127)',
    `${PERSONAS}persona Q { intent: "q"\n backup: #A }`,
  ],
  ['a #Name member (E_SEMANTIC_127)', `${PERSONAS}team T { members: [#A] }`],
  [
    'a skills @ref (E_SEMANTIC_128)',
    'persona Q { intent: "q"\n skills { @lib::review } }',
  ],
  [
    'a decorator before "}" (E_SEMANTIC_124)',
    'persona Q { intent: "q"\n @onActivte(notify) }',
  ],
  [
    'a decorator on skills { } (E_SEMANTIC_124)',
    'persona Q { intent: "q"\n @x skills { "a" } }',
  ],
  [
    'a modifier on skills { } (E_SEMANTIC_132)',
    'persona Q { intent: "q"\n override skills { "a" } }',
  ],
];

describe('probes', () => {
  it.each(ACCEPTED)('accepted: %s', (_name, source) => {
    const verdict = verdictOf(source);
    expect(verdict.parses, 'the parser accepts it').toBe(true);
    expect(
      [...verdict.codes].filter(
        (c) => FORM_REFUSALS.has(c) || MAY_NARROW.has(c)
      ),
      'the analyzer refuses no form of it'
    ).toEqual([]);
    expect(recognizes('pcl_file', tokensOf(source)!)).toBe(true);
  });

  it.each(REFUSED)('refused: %s', (_name, source, code) => {
    const verdict = verdictOf(source);
    expect(verdict.parses, 'the parser reads it').toBe(true);
    expect([...verdict.codes]).toContain(code);
    const pieces = tokensOf(source)!;
    expect(recognizes('pcl_file', pieces), 'not in the language').toBe(false);
    expect(recognizes('parsed_file', pieces), 'in what the parser reads').toBe(
      true
    );
  });

  it.each(UNPARSED)('unparsed: %s', (_name, source) => {
    expect(verdictOf(source).parses, 'the parser refuses it').toBe(false);
    const pieces = tokensOf(source);
    if (pieces !== null) {
      expect(recognizes('pcl_file', pieces)).toBe(false);
    }
  });
});
