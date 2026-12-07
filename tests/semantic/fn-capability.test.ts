/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — what `pcl check` says about a `fn` (ADR-026 D1, D2, D5)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The rewrite's rules are pinned in tests/compose/capability-desugar.test.ts;
 * this suite pins what an author **reads**: the code, the place, and a
 * suggestion that names the file to create — a refusal that does not say where
 * the code goes sends the author guessing.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import type {
  CapabilityImplementationResolver,
  PCLError,
} from '../../src/types';

function implementing(...names: string[]): CapabilityImplementationResolver {
  return {
    resolve: (name) =>
      names.includes(name) ? [`/p/capabilities/${name}.ts`] : [],
    candidates: (name) => [
      `/p/capabilities/${name}.ts`,
      `/p/capabilities/${name}.cap.json`,
    ],
  };
}

function check(
  source: string,
  resolver?: CapabilityImplementationResolver
): PCLError[] {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  const analysis = analyze(parsed.value.program, {
    capabilityImplementations: resolver,
  });
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return [...analysis.value.errors];
}

const codes = (errors: readonly PCLError[]): string[] =>
  errors.map((error) => error.code);

describe('a fn that is a signature, implemented in the project', () => {
  it('passes, at the top level and in a persona that grants it', () => {
    expect(
      check(
        'type Report = { threats: Array<String>, riskScore: Int }\n' +
          'fn analyze(target: String, deep: Bool?) -> Report\n' +
          'persona SEC {\n' +
          '  intent: "Find vulnerabilities"\n' +
          '  fn scan(url: String, depth: Int?) -> { findings: Array<String> }\n' +
          '}',
        implementing('analyze', 'scan')
      )
    ).toEqual([]);
  });
});

describe('a `type` naming a shape carries the shape vocabulary', () => {
  it('resolves Array<T> inside an alias, as `output { }` does', () => {
    // "Unknown type: Array" used to refuse the alias a `fn` return type names.
    expect(
      check('type Report = { threats: Array<String>, score: Int }')
    ).toEqual([]);
  });

  it('refuses an Array without exactly one element type', () => {
    const errors = check('type Bad = { a: Array<String, Int> }');
    expect(codes(errors)).toEqual(['E_SEMANTIC_103']);
    expect(errors[0].message).toContain('exactly one element type');
  });
});

describe('E_SEMANTIC_060 — a body', () => {
  it('is refused once, at the body, naming where the code goes', () => {
    const errors = check(
      'fn analyze(target: String) -> { score: Int } {\n  return 1\n}',
      implementing('analyze')
    );
    // Exactly one diagnostic: the body is the fn's defect, and the imperative
    // statements inside it are not reported a second time (ADR-025 D2).
    expect(codes(errors)).toEqual(['E_SEMANTIC_060']);
    expect(errors[0].span?.start.line).toBe(1);
    expect(errors[0].message).toContain('"analyze" declares a body');
    expect(errors[0].message).toContain('capabilities/analyze.ts');
    expect(errors[0].message).toContain('capabilities/analyze.cap.json');
  });
});

describe('E_SEMANTIC_061 — no implementation', () => {
  it('names the paths that were looked for', () => {
    const errors = check(
      'fn analyze(target: String) -> { score: Int }',
      implementing()
    );
    expect(codes(errors)).toEqual(['E_SEMANTIC_061']);
    expect(errors[0].message).toContain(
      '/p/capabilities/analyze.ts, /p/capabilities/analyze.cap.json'
    );
  });

  it('refuses a fn checked outside any project — nothing is implemented there', () => {
    const errors = check('fn analyze(target: String) -> { score: Int }');
    expect(codes(errors)).toEqual(['E_SEMANTIC_061']);
    expect(errors[0].message).toContain('verified inside its project');
  });

  it('refuses a persona fn the same way', () => {
    const errors = check(
      'persona P {\n  intent: "x"\n  fn scan(url: String) -> { ok: Bool }\n}',
      implementing()
    );
    expect(codes(errors)).toEqual(['E_SEMANTIC_061']);
    expect(errors[0].span?.start.line).toBe(3);
  });
});

describe('E_SEMANTIC_062 — one name, one definition', () => {
  it('refuses a fn named like a capability', () => {
    const errors = check(
      'capability Search {\n  input { q: String }\n  output { r: String }\n}\n' +
        'fn Search(q: String) -> { r: String }',
      implementing('Search')
    );
    expect(codes(errors)).toEqual(['E_SEMANTIC_062']);
    expect(errors[0].span?.start.line).toBe(5);
  });

  it('refuses two implementation files for one name', () => {
    const errors = check('fn analyze(x: String) -> { y: String }', {
      resolve: () => [
        '/p/capabilities/analyze.ts',
        '/p/capabilities/analyze.mjs',
      ],
      candidates: () => [],
    });
    expect(codes(errors)).toEqual(['E_SEMANTIC_062']);
    expect(errors[0].message).toContain('implemented 2 times');
  });
});

describe('E_SEMANTIC_043 / 065 — a signature that is not a shape', () => {
  it('refuses a missing return type with the capability shape code', () => {
    expect(
      codes(check('fn analyze(x: String)', implementing('analyze')))
    ).toEqual(['E_SEMANTIC_043']);
  });

  it('refuses a scalar return, an untyped parameter and async', () => {
    expect(codes(check('fn a(x: String) -> Int', implementing('a')))).toEqual([
      'E_SEMANTIC_065',
    ]);
    expect(codes(check('fn a(x) -> { y: Int }', implementing('a')))).toEqual([
      'E_SEMANTIC_065',
    ]);
    expect(
      codes(check('async fn a(x: String) -> { y: Int }', implementing('a')))
    ).toEqual(['E_SEMANTIC_065']);
  });

  it('refuses async on a persona fn, where it arrives as a modifier', () => {
    const source =
      'persona P {\n  intent: "x"\n  async fn f(x: String) -> { y: String }\n}';
    expect(codes(check(source, implementing('f')))).toEqual([
      'E_SEMANTIC_065',
    ]);
  });
});
