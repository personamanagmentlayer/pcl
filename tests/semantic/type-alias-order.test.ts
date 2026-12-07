/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a type alias may name one declared further down; a cycle is refused
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Aliases were resolved in declaration order, so `type A = B` above
 * `type B = String` reported "Unknown type: B" (measured 2026-10-17). Line
 * order is not a rule an author can predict — the same reason `extends`
 * resolves forward. A reference to an alias not yet collected now collects it
 * first, in the scope it is declared in.
 *
 * Resolution expands structurally, so an alias defined in terms of itself —
 * directly, through other aliases, or through a field — has no finite
 * expansion. That is decided explicitly: it is refused (`E_SEMANTIC_107`), at
 * the reference that closes the cycle, with the chain named, and resolution
 * terminates instead of recursing. `next: Node?` is refused too: optional
 * makes finite *values* possible, not a finite *type*, and a shape is a JSON
 * schema of fixed depth (ADR-026 D1).
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import type { PCLError } from '../../src/types';

function errorsOf(source: string): PCLError[] {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value.errors;
}

function spanText(source: string, error: PCLError): string {
  return source.slice(error.span!.start.offset, error.span!.end.offset);
}

describe('forward references between aliases', () => {
  it.each([
    ['a plain alias', 'type A = { b: B }\ntype B = String'],
    ['a generic alias', 'type A = Box<Int>\ntype Box<T> = { value: T }'],
    ['inside a module', 'module M {\n  type A = B\n  type B = Int\n}'],
    ['from a module to the file', 'module M {\n  type A = B\n}\ntype B = Int'],
  ])('resolves %s', (_case, source) => {
    expect(errorsOf(source)).toEqual([]);
  });

  it('types a workflow input named by an alias declared after it', () => {
    const source =
      'persona P { intent: "p" }\n' +
      'workflow W {\n  input: Req\n  when: input.topci == "x"\n  steps: P\n}\n' +
      'type Req = { topic: String }';
    const errors = errorsOf(source);

    // The alias resolved: the read is checked against its fields.
    expect(errors.map((e) => e.code)).toEqual(['E_TYPE_004']);
    expect(spanText(source, errors[0]!)).toBe('topci');
  });

  it('still reports the second of two declarations of one name', () => {
    const source = 'type A = B\ntype B = String\ntype B = Int';
    const errors = errorsOf(source);
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_104']);
    expect(spanText(source, errors[0]!)).toBe('type B = Int');
  });
});

describe('E_SEMANTIC_107 — an alias defined in terms of itself', () => {
  it.each([
    ['itself', 'type A = A', 'A → A', 9],
    ['through another alias', 'type A = B\ntype B = A', 'A → B → A', 20],
    [
      'through three aliases',
      'type A = { b: B }\ntype B = { c: C }\ntype C = A',
      'A → B → C → A',
      45,
    ],
    [
      'through a field',
      'type Node = { value: Int, next: Node }',
      'Node → Node',
      32,
    ],
    [
      'through an optional field',
      'type Node = { value: Int, next: Node? }',
      'Node → Node',
      32,
    ],
    ['through Array', 'type List = Array<List>', 'List → List', 18],
    [
      'through its own instantiation',
      'type L<T> = { head: T, tail: L<T> }',
      'L → L',
      29,
    ],
  ])(
    'is refused %s, at the reference closing the cycle',
    (_case, source, chain, offset) => {
      const errors = errorsOf(source);

      expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_107']);
      expect(errors[0]!.message).toContain(
        `is defined in terms of itself: ${chain}`
      );
      expect(errors[0]!.message).toContain('Suggestion:');
      expect(errors[0]!.span!.start.offset).toBe(offset);
    }
  );
});
