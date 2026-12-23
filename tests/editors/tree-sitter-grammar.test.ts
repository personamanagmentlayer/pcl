/**
 * ═══════════════════════════════════════════════════════════════════════════
 * The tree-sitter grammar covers the PCL the compiler accepts (ADR-034)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `extensions/tree-sitter-pcl/grammar.js` is a second description of the
 * language, written for editors. A second description drifts, so this file
 * holds it against the first one — the parser.
 *
 * Why this is not just `tree-sitter test`: the generator's CLI is an npm
 * package and this host has no route to the registry (EACCES on
 * registry.npmjs.org, measured 2026-10-17), and it also needs a C compiler
 * that is not installed. So the real generator, the LR conflict check and
 * `tree-sitter test` have **not been run**. What runs here instead, in
 * `grammar-model.ts` and `earley.ts`, is a model that executes `grammar.js`
 * against a stand-in for tree-sitter's DSL and recognises text with the rules
 * as a context-free grammar. It proves:
 *
 *   - the grammar is well formed: every referenced rule exists, every rule is
 *     reachable, none matches the empty string, every keyword is a word token;
 *   - it ACCEPTS every PCL file in the repository that the real parser
 *     accepts, and every `pcl` block of the documentation that is made of
 *     declarations;
 *   - it REJECTS text the language has no rule for;
 *   - every node a query names exists, and every corpus case parses the way
 *     its expected tree says.
 *
 * It does not prove the absence of LR conflicts: only
 * `npx tree-sitter generate` does. That command is the first thing to run on
 * a host that can; `docs/guides/EDITORS.md` has it.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';

import { corpusFiles, parseCorpus, writeCorpus } from './corpus';
import { EarleyRecogniser, locate } from './earley';
import {
  GRAMMAR_DIR,
  REPO_ROOT,
  loadGrammar,
  namedRules,
  nullableRules,
  references,
  stringLiterals,
  walk,
} from './grammar-model';

const model = loadGrammar();
const recogniser = new EarleyRecogniser(model);

describe('grammar.js is well formed', () => {
  it('declares a grammar named pcl with an identifier word token', () => {
    expect(model.name).toBe('pcl');
    expect(model.word).toBe('identifier');
    expect(model.rules.get('identifier')?.type).toBe('PATTERN');
  });

  it('refers only to rules it defines', () => {
    const undefinedRules: string[] = [];
    for (const [name, rule] of model.rules) {
      for (const reference of references(rule)) {
        if (!model.rules.has(reference)) {
          undefinedRules.push(`${name} -> ${reference}`);
        }
      }
    }
    expect(undefinedRules).toEqual([]);
  });

  it('has no rule that nothing reaches', () => {
    const reached = new Set<string>(['source_file']);
    const queue = ['source_file'];
    // Extras are reached by the lexer, not by a rule.
    for (const extra of model.extras) {
      if (extra.type === 'SYMBOL') {
        reached.add(extra.name);
        queue.push(extra.name);
      }
    }
    if (model.word) queue.push(model.word);

    while (queue.length > 0) {
      const rule = model.rules.get(queue.pop()!);
      if (!rule) continue;
      for (const reference of references(rule)) {
        if (!reached.has(reference)) {
          reached.add(reference);
          queue.push(reference);
        }
      }
    }

    // A declared rule with no consumer is declared-inert surface.
    expect(
      [...model.rules.keys()].filter((name) => !reached.has(name))
    ).toEqual([]);
  });

  it('has no rule that matches the empty string, except the start rule', () => {
    // tree-sitter refuses these at generate time.
    expect(
      [...nullableRules(model)].filter((name) => name !== 'source_file')
    ).toEqual([]);
  });

  it('makes every alphabetic literal a valid word, so keyword extraction applies', () => {
    const word = new RegExp(
      `^${(model.rules.get('identifier') as { value: string }).value}$`
    );
    const alphabetic = [...stringLiterals(model)].filter((literal) =>
      /^[A-Za-z]/.test(literal)
    );
    expect(alphabetic.filter((literal) => !word.test(literal))).toEqual([]);
  });

  it('declares no conflict it does not need', () => {
    // Conflicts are GLR escape hatches; this grammar is meant to be LR(1).
    expect(model.conflicts).toEqual([]);
  });
});

/** Every `.pcl` file under `dir`, skipping node_modules. */
function pclFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...pclFiles(full));
    else if (entry.endsWith('.pcl')) out.push(full);
  }
  return out;
}

/** Every ```pcl fenced block of every page under `docs/`. */
function docBlocks(): { id: string; text: string }[] {
  const out: { id: string; text: string }[] = [];
  const walkDocs = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walkDocs(full);
      else if (entry.endsWith('.md')) {
        const text = readFileSync(full, 'utf8');
        let index = 0;
        for (const match of text.matchAll(/```pcl\r?\n([\s\S]*?)```/g)) {
          out.push({
            id: `${relative(REPO_ROOT, full).split(sep).join('/')}#${index}`,
            text: match[1],
          });
          index += 1;
        }
      }
    }
  };
  walkDocs(join(REPO_ROOT, 'docs'));
  return out;
}

/**
 * Statement kinds the grammar models at the top level. Anything else
 * (`intent = "x"`, `if (a) { }`, a bare expression) is accepted by the parser
 * so that the analyzer can refuse it with a span (ADR-025); the grammar has no
 * rule for it on purpose.
 */
const DECLARATION_KINDS = new Set([
  'PersonaDeclaration',
  'TeamDeclaration',
  'WorkflowDeclaration',
  'SkillDeclaration',
  'CapabilityDeclaration',
  'RouterDeclaration',
  'TypeDeclaration',
  'InterfaceDeclaration',
  'EnumDeclaration',
  'FunctionDeclaration',
  // A named value (ADR-042): a declaration, modelled at the top level.
  'ConstDeclaration',
  'ImportDeclaration',
  'ExportDeclaration',
  'ModuleDeclaration',
]);

/**
 * Forms the parser reads only so the analyzer can refuse them at their span,
 * and that the grammar therefore has no rule for (ADR-039): a decorator, and
 * type parameters or arguments outside a `type` alias — and (ADR-040) an index
 * signature, a bare method or `readonly` in an interface body.
 */
const ANALYZER_REFUSED_FORMS = new Set([
  'E_SEMANTIC_124',
  'E_SEMANTIC_125',
  'E_SEMANTIC_131',
  // A `${…}` holding anything but a name (ADR-042 D7): the grammar's
  // template substitution takes a name only.
  'E_SEMANTIC_141',
]);

/** True when the real parser accepts `text` and it is made of declarations. */
function isDeclarativeFile(text: string): boolean {
  const result = parse(text);
  if (!result.ok || result.value.errors.length > 0) return false;
  if (
    !result.value.program.statements.every((statement) =>
      DECLARATION_KINDS.has(statement.kind)
    )
  ) {
    return false;
  }
  const analysis = analyze(result.value.program);
  return !(
    analysis.ok &&
    analysis.value.errors.some((error) =>
      ANALYZER_REFUSED_FORMS.has(error.code)
    )
  );
}

describe('grammar.js accepts the PCL the compiler accepts', () => {
  const files = [
    ...pclFiles(join(REPO_ROOT, 'examples')),
    ...pclFiles(join(REPO_ROOT, 'stdlib')),
  ];

  it('finds shipped examples to check', () => {
    expect(files.length).toBeGreaterThan(5);
  });

  it('accepts every shipped .pcl file that compiles', () => {
    const rejected: string[] = [];
    let checked = 0;
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      if (!isDeclarativeFile(text)) continue;
      checked += 1;
      const result = recogniser.recognise(text);
      if (!result.ok) {
        rejected.push(
          `${relative(REPO_ROOT, file)} at ${locate(text, result.furthest)}; expected ${result.expected.join(' ')}`
        );
      }
    }
    expect(checked).toBeGreaterThan(5);
    expect(rejected).toEqual([]);
  }, 120_000);

  it('accepts every documentation block made of declarations that compiles', () => {
    const rejected: string[] = [];
    let checked = 0;
    for (const block of docBlocks()) {
      if (!isDeclarativeFile(block.text)) continue;
      checked += 1;
      const result = recogniser.recognise(block.text);
      if (!result.ok) {
        rejected.push(
          `${block.id} at ${locate(block.text, result.furthest)}; expected ${result.expected.join(' ')}`
        );
      }
    }
    expect(checked).toBeGreaterThan(100);
    expect(rejected).toEqual([]);
  }, 120_000);
});

describe('grammar.js accepts an interface fn (ADR-040)', () => {
  it.each([
    [
      'a fn in an interface',
      'interface Searchable {\n  fn search(q: String) -> { hits: Array<String> }\n}',
    ],
    [
      'an implementer redefining it',
      'persona A implements Searchable {\n  intent: "x"\n  fn search(q: String) -> { hits: Array<String> }\n}',
    ],
  ])('%s', (_name, text) => {
    expect(recogniser.recognise(text).ok).toBe(true);
  });
});

describe('grammar.js rejects text the language has no rule for', () => {
  const REFUSED: [string, string][] = [
    ['a persona with no name', 'persona { tone: calm }'],
    ['an unclosed body', 'persona A { tone: calm'],
    ['a member with no key', 'persona A { : calm }'],
    [
      'a workflow step list with a dangling operator',
      'workflow W { steps: A -> }',
    ],
    ['a top-level statement', 'intent = "x"'],
    ['an unterminated string', 'persona A { intent: "oops }'],
    // ADR-039: not PCL, so an editor marks them as the compiler does.
    ['a decorator', '@deprecated("x") persona A { intent: "a" }'],
    ['a decorator on a member', 'persona A { @secret intent: "a" }'],
    ['type parameters on a persona', 'persona A<T> { intent: "a" }'],
    [
      'type arguments on extends',
      'persona B extends A<String> { intent: "b" }',
    ],
    [
      'a nested persona',
      'persona A { intent: "a"\n persona B { intent: "b" } }',
    ],
    ['a #Name value', 'persona A { backup: #B }'],
    ['a skills @ref', 'persona A { skills { @lib::review } }'],
    // ADR-040: refused in an interface body, so not modelled there.
    [
      'an index signature in an interface',
      'interface I { [key: String]: String }',
    ],
  ];

  it.each(REFUSED)('%s', (_name, text) => {
    expect(recogniser.recognise(text).ok).toBe(false);
  });
});

/** A line of a tree-sitter query without its `;` comment (a `;` in quotes stays). */
function stripQueryComment(line: string): string {
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '\\' && quoted) index += 1;
    else if (char === '"') quoted = !quoted;
    else if (char === ';' && !quoted) return line.slice(0, index);
  }
  return line;
}

describe('queries name only nodes the grammar defines', () => {
  const queryFiles = readdirSync(join(GRAMMAR_DIR, 'queries')).filter((file) =>
    file.endsWith('.scm')
  );
  const named = namedRules(model);
  const literals = stringLiterals(model);

  /** Fields declared anywhere in the grammar. */
  const fields = new Set<string>();
  for (const rule of model.rules.values()) {
    walk(rule, (node) => {
      if (node.type === 'FIELD') fields.add(node.name);
    });
  }

  it('ships highlights, folds, indents and locals', () => {
    expect(queryFiles.sort()).toEqual([
      'folds.scm',
      'highlights.scm',
      'indents.scm',
      'locals.scm',
    ]);
  });

  describe.each(queryFiles)('%s', (file) => {
    // Comments (";" to end of line) and strings are removed before reading
    // node names, so a quoted literal is never mistaken for one.
    const source = readFileSync(join(GRAMMAR_DIR, 'queries', file), 'utf8');
    const code = source.split('\n').map(stripQueryComment).join('\n');

    it('uses only node types that exist', () => {
      const unknown = new Set<string>();
      for (const match of code.matchAll(/\(\s*([a-z_][a-z0-9_]*)/g)) {
        const name = match[1];
        if (['match', 'eq', 'any'].includes(name)) continue;
        if (!named.has(name) && !model.rules.has(name)) unknown.add(name);
      }
      expect([...unknown]).toEqual([]);
    });

    it('uses only fields that exist', () => {
      const unknown = new Set<string>();
      for (const match of code.matchAll(/\b([a-z_]+):/g)) {
        if (!fields.has(match[1])) unknown.add(match[1]);
      }
      expect([...unknown]).toEqual([]);
    });

    it('uses only anonymous nodes that exist', () => {
      const unknown = new Set<string>();
      // "..." strings that are not predicate arguments: those follow `#`.
      const withoutPredicates = code.replace(/\(#[^)]*\)/g, '');
      for (const match of withoutPredicates.matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
        if (!literals.has(match[1])) unknown.add(match[1]);
      }
      expect([...unknown]).toEqual([]);
    });
  });
});

/**
 * `UPDATE_CORPUS=1 npx vitest run tests/editors/tree-sitter-grammar.test.ts`
 * rewrites every expected tree from the model, after a deliberate grammar
 * change. Cases with a comment in their source keep their hand-written tree:
 * the model does not place comments, which tree-sitter keeps as extras. Review
 * the diff, then run `npx tree-sitter test` where the generator is available:
 * a tree the model derived is not a tree the generator printed.
 */
if (process.env.UPDATE_CORPUS === '1') {
  for (const file of corpusFiles()) {
    writeCorpus(
      file,
      parseCorpus(file).map((testCase) => {
        const result = recogniser.recognise(testCase.source);
        const hasComment = /\/\/|\/\*/.test(testCase.source);
        return {
          ...testCase,
          expected:
            !hasComment && result.ok && result.tree
              ? result.tree
              : testCase.expected,
        };
      })
    );
  }
}

describe('the corpus', () => {
  const files = corpusFiles();
  const named = namedRules(model);

  it('has cases to run', () => {
    expect(files.length).toBeGreaterThan(3);
    expect(files.flatMap((file) => parseCorpus(file)).length).toBeGreaterThan(
      30
    );
  });

  describe.each(files)('%s', (file) => {
    const cases = parseCorpus(file);

    it.each(cases.map((c) => [c.name, c] as const))('%s', (_name, testCase) => {
      // 1. The source is PCL: the real parser accepts it without a diagnostic.
      const real = parse(testCase.source);
      expect(real.ok && real.value.errors.map((e) => e.message)).toEqual([]);

      // 2. The expected tree names only nodes the grammar defines.
      const nodes = [
        ...testCase.expected.matchAll(/\(([a-z_][a-z0-9_]*)/g),
      ].map((m) => m[1]);
      expect(nodes.filter((n) => !named.has(n))).toEqual([]);

      // 3. The grammar derives exactly the expected tree. Comments are extras
      //    and the model does not place them, so they are dropped from both.
      const result = recogniser.recognise(testCase.source);
      expect(result.ok, locate(testCase.source, result.furthest)).toBe(true);
      const withoutComments = (tree: string) =>
        tree
          .split('\n')
          .filter((line) => !/^\s*\((comment|doc_comment)\)\s*$/.test(line))
          .join('\n');
      expect(withoutComments(result.tree ?? '')).toBe(
        withoutComments(testCase.expected)
      );
    });
  });

  it('is laid out the way tree-sitter test reads it', () => {
    for (const file of files) {
      const text = readFileSync(join(GRAMMAR_DIR, 'test/corpus', file), 'utf8');
      // Every case: header rule, name, header rule, blank, source, dashes.
      const headers = text.match(/^={3,}$/gm)?.length ?? 0;
      const separators = text.match(/^-{3,}$/gm)?.length ?? 0;
      expect(headers, `${file}: header rules`).toBe(2 * separators);
    }
  });
});

describe('the package around the grammar', () => {
  it('ships the files the tree-sitter CLI needs, and no generated output', () => {
    for (const file of [
      'grammar.js',
      'tree-sitter.json',
      'package.json',
      'README.md',
      'queries/highlights.scm',
    ]) {
      expect(existsSync(resolve(GRAMMAR_DIR, file)), file).toBe(true);
    }
    // Generated by `tree-sitter generate`, ignored by git, never committed.
    expect(existsSync(resolve(GRAMMAR_DIR, 'src/parser.c'))).toBe(false);
  });

  it('registers the pcl scope and file type consistently', () => {
    const config = JSON.parse(
      readFileSync(resolve(GRAMMAR_DIR, 'tree-sitter.json'), 'utf8')
    ) as {
      grammars: { name: string; scope: string; 'file-types': string[] }[];
    };
    expect(config.grammars).toHaveLength(1);
    expect(config.grammars[0]).toMatchObject({
      name: 'pcl',
      scope: 'source.pcl',
      'file-types': ['pcl'],
    });
  });
});
