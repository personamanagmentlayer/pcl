/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — A parse or an analysis is never judged by `ok` alone
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `parse()`, `parseSource()` and `analyze()` return `Ok` **with** their
 * diagnostics; `ok` is false only when the lexer gave up, and `analyze` never
 * returns `Err`. `parseProgram()` was worse: it returned `Ok(program)` and
 * dropped the errors entirely (since 2026-10-18 it answers `Err` with them,
 * `tests/lsp/import-test.test.ts`). A test that asserts
 * `expect(result.ok).toBe(true)` on one of the others therefore passes on
 * input the compiler refused.
 *
 * Found on 2026-10-18: 250 tests asserted that and read no diagnostic, and 76
 * of them were "should parse X" or "should analyze X" cases whose input
 * produced errors — loops, parallel lists and imports the grammar does not
 * have, and fixtures with typos (`members { A, B }`, `quorum: 2`) that hid
 * real defects behind the same `ok`. A further eleven asserted
 * `expect(result.ok).toBeDefined()`, which a boolean always is.
 *
 * This guard reads every test file and refuses the pattern:
 *
 *   - a truthy claim on `.ok` (`toBe(true)`, `toBeTruthy()`, `toEqual(true)`,
 *     `not.toBe(false)`) of a `parse` / `parseSource` / `analyze` /
 *     `Parser#parse` result, in a test that reads no diagnostic — no
 *     `.errors`, no `.warnings`, no helper from `tests/helpers/diagnostics.ts`
 *     or `tests/helpers/ast.ts` that asserts them;
 *   - `expect(x.ok).toBeDefined()`, on anything.
 *
 * `expect(result.ok).toBe(false)` is not refused: the lexer's refusal is the
 * one case `ok` does report. Nor is `ok` on a result that reports every
 * error through it — `compile()`, and `parseProgram()` since 2026-10-18:
 * there, `ok` *is* the diagnostic, and the contract is pinned below.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { parse, parseProgram } from '../src/parser';
import { personaOf, programOf } from './helpers/ast';
import { cleanParse } from './helpers/diagnostics';

const TESTS = import.meta.dirname;

/** Calls whose `ok` says nothing about the diagnostics. */
const DIAGNOSTIC_RESULTS = new Set(['parse', 'parseSource', 'analyze']);

/** Helpers that assert the diagnostics of what they are given. */
const DIAGNOSTIC_READERS = new Set([
  'diagnosticsOf',
  'warningsOf',
  'cleanParse',
  'cleanAnalysis',
  'cleanCompile',
  'compileReport',
  'compileDiagnostics',
  'programOf',
  'personaOf',
  'teamOf',
  'workflowOf',
  'statementOf',
]);

export interface VacuousAssertion {
  readonly file: string;
  readonly line: number;
  readonly test: string;
  readonly assertion: string;
}

function unwrap(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isAwaitExpression(current) ||
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

/** `parse`, `analyze`, …, or `Parser#parse` for `new Parser(x).parse()`. */
function resultKind(expression: ts.Expression): string | null {
  const call = unwrap(expression);
  if (!ts.isCallExpression(call)) return null;
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'parse') {
    const receiver = unwrap(callee.expression);
    if (ts.isNewExpression(receiver)) return 'parse';
    if (ts.isIdentifier(receiver) && /parser/i.test(receiver.text)) {
      return 'parse';
    }
  }
  return null;
}

/** True when the matcher chain after `expect(x.ok)` claims success. */
function claimsSuccess(matcherCall: ts.CallExpression): boolean {
  const access = matcherCall.expression;
  if (!ts.isPropertyAccessExpression(access)) return false;
  const matcher = access.name.text;
  const negated =
    ts.isPropertyAccessExpression(access.expression) &&
    access.expression.name.text === 'not';
  const argument = matcherCall.arguments[0];
  const isTrue = argument?.kind === ts.SyntaxKind.TrueKeyword;
  const isFalse = argument?.kind === ts.SyntaxKind.FalseKeyword;

  if (negated) return (matcher === 'toBe' || matcher === 'toEqual') && isFalse;
  if (matcher === 'toBeTruthy') return true;
  return (
    (matcher === 'toBe' ||
      matcher === 'toEqual' ||
      matcher === 'toStrictEqual') &&
    isTrue
  );
}

function readsDiagnostics(body: ts.Node): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isIdentifier(node) && DIAGNOSTIC_READERS.has(node.text)) {
      found = true;
      return;
    }
    if (
      ts.isPropertyAccessExpression(node) &&
      (node.name.text === 'errors' || node.name.text === 'warnings')
    ) {
      found = true;
      return;
    }
    // `const { errors } = result.value`
    if (
      ts.isBindingElement(node) &&
      ['errors', 'warnings'].includes(
        (node.propertyName ?? node.name).getText()
      )
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  return found;
}

/** Every vacuous `.ok` assertion in `source`. */
export function vacuousOkAssertions(
  source: string,
  file: string
): VacuousAssertion[] {
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true
  );
  const found: VacuousAssertion[] = [];

  const inspectTest = (title: string, body: ts.Node): void => {
    const bindings = new Map<string, string>();
    const readsAny = readsDiagnostics(body);

    const visit = (node: ts.Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer
      ) {
        const kind = resultKind(node.initializer);
        if (kind !== null) bindings.set(node.name.text, kind);
      }

      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression)
      ) {
        // Walk `expect(x.ok)[.not].matcher(...)` back to its `expect` call.
        let receiver: ts.Expression = node.expression.expression;
        if (
          ts.isPropertyAccessExpression(receiver) &&
          receiver.name.text === 'not'
        ) {
          receiver = receiver.expression;
        }
        if (
          ts.isCallExpression(receiver) &&
          ts.isIdentifier(receiver.expression) &&
          receiver.expression.text === 'expect'
        ) {
          const subject = receiver.arguments[0];
          if (
            subject &&
            ts.isPropertyAccessExpression(subject) &&
            subject.name.text === 'ok'
          ) {
            const target = unwrap(subject.expression);
            const kind = ts.isIdentifier(target)
              ? (bindings.get(target.text) ?? null)
              : resultKind(target);
            const matcher = node.expression.name.text;
            const vacuous =
              matcher === 'toBeDefined' ||
              (claimsSuccess(node) &&
                kind !== null &&
                DIAGNOSTIC_RESULTS.has(kind) &&
                !readsAny);
            if (vacuous) {
              found.push({
                file,
                line:
                  sourceFile.getLineAndCharacterOfPosition(
                    node.getStart(sourceFile)
                  ).line + 1,
                test: title,
                assertion: node.getText(sourceFile),
              });
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(body);
  };

  const findTests = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee) &&
            ts.isIdentifier(callee.expression)
          ? callee.expression.text
          : null;
      const body = node.arguments[node.arguments.length - 1];
      if (
        (name === 'it' || name === 'test') &&
        body &&
        (ts.isArrowFunction(body) || ts.isFunctionExpression(body))
      ) {
        const title = node.arguments[0];
        inspectTest(
          title && ts.isStringLiteralLike(title)
            ? title.text
            : (title?.getText(sourceFile) ?? '?'),
          body.body
        );
        return;
      }
    }
    ts.forEachChild(node, findTests);
  };
  findTests(sourceFile);
  return found;
}

function testFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (entry !== 'node_modules') found.push(...testFiles(path));
    } else if (entry.endsWith('.test.ts')) {
      found.push(path);
    }
  }
  return found;
}

describe('the detector', () => {
  const flagged = (body: string) =>
    vacuousOkAssertions(
      `it('case', () => {\n${body}\n});`,
      'fixture.test.ts'
    ).map((finding) => finding.assertion);

  it('flags `ok` on a parse result when nothing reads the diagnostics', () => {
    expect(flagged('const r = parse(src);\nexpect(r.ok).toBe(true);')).toEqual([
      'expect(r.ok).toBe(true)',
    ]);
  });

  it('flags every truthy spelling, and Parser#parse, and analyze', () => {
    expect(
      flagged(
        [
          'const parser = new Parser(src);',
          'const a = parser.parse();',
          'const b = new Parser(src).parse();',
          'const c = analyze(program);',
          'expect(a.ok).toBeTruthy();',
          'expect(b.ok).not.toBe(false);',
          'expect(c.ok).toEqual(true);',
          'expect(parseSource(x).ok).toBe(true);',
        ].join('\n')
      )
    ).toEqual([
      'expect(a.ok).toBeTruthy()',
      'expect(b.ok).not.toBe(false)',
      'expect(c.ok).toEqual(true)',
      'expect(parseSource(x).ok).toBe(true)',
    ]);
  });

  it('flags toBeDefined on any ok', () => {
    expect(
      flagged(
        [
          'const r = compile(src);',
          'expect(r.ok).toBeDefined();',
          'const p = parseProgram(src);',
          'expect(p.ok).toBeDefined();',
        ].join('\n')
      )
    ).toEqual(['expect(r.ok).toBeDefined()', 'expect(p.ok).toBeDefined()']);
  });

  it('accepts ok on parseProgram, whose ok reports every parse error', () => {
    expect(
      flagged('const p = parseProgram(src);\nexpect(p.ok).toBe(true);')
    ).toEqual([]);
  });

  it('accepts a test that reads the diagnostics', () => {
    expect(
      flagged(
        'const r = parse(src);\nexpect(r.ok).toBe(true);\nexpect(diagnosticsOf(r)).toEqual([]);'
      )
    ).toEqual([]);
    expect(
      flagged(
        'const r = parse(src);\nexpect(r.ok).toBe(true);\nif (r.ok) expect(r.value.errors).toEqual([]);'
      )
    ).toEqual([]);
    expect(
      flagged(
        'const r = analyze(p);\nexpect(r.ok).toBe(true);\nconst { errors } = r.value;\nexpect(errors).toEqual([]);'
      )
    ).toEqual([]);
  });

  it('is not fooled by the word "error" in a string or a comment', () => {
    expect(
      flagged(
        '// Should generate code even with semantic errors\nconst r = parse("errors");\nexpect(r.ok).toBe(true);'
      )
    ).toEqual(['expect(r.ok).toBe(true)']);
  });

  it('accepts ok on a result that reports failure through it, and a false claim', () => {
    expect(
      flagged('const r = compile(src);\nexpect(r.ok).toBe(true);')
    ).toEqual([]);
    expect(flagged('const r = parse(src);\nexpect(r.ok).toBe(false);')).toEqual(
      []
    );
  });
});

describe('the helpers the detector trusts', () => {
  // The detector accepts a test that calls one of DIAGNOSTIC_READERS. That is
  // only sound while each of them fails on a parse that reported an error.
  const refused = parse('persona Alice {\n  intent "missing colon"\n}');

  it.each([
    ['programOf', () => programOf(refused)],
    ['personaOf', () => personaOf(refused)],
    [
      'cleanParse',
      () => cleanParse('persona Alice {\n  intent "missing colon"\n}'),
    ],
  ])('%s fails on a parse that reported an error', (_, read) => {
    expect(read).toThrow();
  });

  // The detector accepts `ok` on parseProgram. That is only sound while its
  // `ok` is false whenever the parser reported an error.
  it('parseProgram is not ok on a parse that reported an error', () => {
    const result = parseProgram('persona Alice {\n  intent "missing colon"\n}');

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.length).toBeGreaterThan(0);
  });
});

describe('the test suite', () => {
  it('asserts no parse or analysis by `ok` alone', { timeout: 120_000 }, () => {
    const findings = testFiles(TESTS).flatMap((path) => {
      const source = readFileSync(path, 'utf8');
      // Only a file that writes `.ok)` can hold the pattern; parsing the
      // others would only cost time.
      return source.includes('.ok)')
        ? vacuousOkAssertions(source, relative(TESTS, path))
        : [];
    });

    expect(
      findings.map(
        (finding) =>
          `tests/${finding.file.split('\\').join('/')}:${finding.line} "${finding.test}": ${finding.assertion}`
      )
    ).toEqual([]);
  });
});
