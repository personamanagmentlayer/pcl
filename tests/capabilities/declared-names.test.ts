/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Which capability names a parsed program declares
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `pcl run` loads only these names, so a missed container means an
 * implementation that is declared, granted and never loaded. The four places a
 * capability can be declared are each exercised, `fn` included (ADR-026 D1–D3:
 * it desugars into the same `CapabilityDeclaration`).
 *
 * Probed before writing: the parser emits `CapabilityDeclaration` at the top
 * level and inside a `module`, but `FunctionDeclaration` for a top-level `fn`
 * and a persona-body `fn` — the names below come from the desugared program.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { declaredCapabilityNames } from '../../src/capabilities';
import { parse } from '../../src/parser';
import type { Program } from '../../src/ast';

function programOf(source: string): Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

const CAPABILITY = (name: string) => `capability ${name} {
  description: "d"
  input { q: String }
  output { r: String }
}`;

describe('declaredCapabilityNames', () => {
  it('finds a top-level capability', () => {
    expect(declaredCapabilityNames(programOf(CAPABILITY('Search')))).toEqual([
      'Search',
    ]);
  });

  it('finds a capability declared inside a module, by its module path (ADR-041 D3)', () => {
    const program = programOf(`module tools {
  ${CAPABILITY('Lookup')}
}`);

    expect(declaredCapabilityNames(program)).toEqual(['tools::Lookup']);
  });

  it('keeps two modules’ capabilities of one name apart, and a nested one under its whole path', () => {
    const program = programOf(`module A {
  ${CAPABILITY('lookup')}
}
module B {
  ${CAPABILITY('lookup')}
  export module C {
    fn lookup(q: String) -> { r: String }
  }
}
${CAPABILITY('lookup')}`);

    expect(declaredCapabilityNames(program)).toEqual([
      'A::lookup',
      'B::C::lookup',
      'B::lookup',
      'lookup',
    ]);
  });

  it('puts the module path before an owned key (ADR-040 under ADR-041)', () => {
    const program = programOf(`module M {
  interface Searchable { fn search(q: String) -> { hits: Array<String> } }
  persona P implements Searchable {
    intent: "p"
    fn search(q: String) -> { hits: Array<String> }
  }
}`);

    expect(declaredCapabilityNames(program)).toEqual([
      'M::P::search',
      'M::Searchable::search',
    ]);
  });

  it('finds a top-level fn', () => {
    const program = programOf(
      'fn analyze(target: String) -> { threats: Array<String> }'
    );

    expect(program.statements.map((s) => s.kind)).toEqual([
      'FunctionDeclaration',
    ]);
    expect(declaredCapabilityNames(program)).toEqual(['analyze']);
  });

  it('finds a fn declared in a persona body', () => {
    const program = programOf(`persona SEC {
  intent: "x"
  fn scan(url: String) -> { findings: Array<String> }
}`);

    expect(declaredCapabilityNames(program)).toEqual(['scan']);
  });

  it('returns every form together, sorted and deduplicated', () => {
    const program = programOf(`${CAPABILITY('Search')}
module tools {
  ${CAPABILITY('Lookup')}
}
fn analyze(target: String) -> { threats: Array<String> }
persona SEC {
  intent: "x"
  fn scan(url: String) -> { findings: Array<String> }
}
persona OPS {
  intent: "y"
  capabilities: [Search]
}`);

    expect(declaredCapabilityNames(program)).toEqual([
      'Search',
      'analyze',
      'scan',
      'tools::Lookup',
    ]);
  });

  it('walks the desugared program: a top-level fn and a zero-parameter persona fn', () => {
    // Regression: walking the raw parse found no `fn` at all — they are still
    // FunctionDeclaration / MethodDeclaration there — so `pcl run` never
    // loaded a fn's implementation.
    const program = programOf(`fn a(x: String) -> { y: String }
persona P {
  intent: "x"
  fn b() -> { z: Int }
}
${CAPABILITY('C')}`);

    expect(declaredCapabilityNames(program)).toEqual(['C', 'a', 'b']);
  });

  it('a program declaring nothing declares nothing', () => {
    expect(
      declaredCapabilityNames(programOf('persona A {\n  intent: "x"\n}'))
    ).toEqual([]);
  });

  it('does not mutate the parsed program', () => {
    const program = programOf(
      'fn analyze(target: String) -> { threats: Array<String> }'
    );
    const before = JSON.stringify(program);

    declaredCapabilityNames(program);

    expect(JSON.stringify(program)).toBe(before);
  });
});
