/**
 * ADR-020 A1 — `memory { manage: [...] }` refusals, at compile time, each
 * with its code (E_SEMANTIC_082) and the condition of the 2026-12-19 security
 * review it proves: what each right acts on must be declared, `rules` never
 * under the wall clock, never with `compress`, never at risk high and above
 * (user decision), a child never gains a right (C15), the three tool names
 * reserved whatever is declared (C13), a policy that refuses every memory
 * tool refused (C14).
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import {
  readSessionSettings,
  wideningOf,
} from '../../src/compose/session-settings';
import type * as AST from '../../src/ast';

function errorsOf(source: string): { code: string; message: string }[] {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse');
  expect(parsed.value.errors).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze');
  return analysis.value.errors.map((e) => ({
    code: e.code,
    message: e.message.split('\n')[0]!,
  }));
}

const persona = (body: string, header = 'persona A') =>
  `${header} {\n  intent: "a"\n${body}\n}`;

const OK_MEMORY =
  '  memory { threads: topic  prioritize: keywords("incident")  manage: [merge, split, rules] }';

describe('memory { manage } — what is accepted', () => {
  it('accepts the three rights with what they act on', () => {
    expect(errorsOf(persona(OK_MEMORY))).toEqual([]);
  });

  it('reads the rights, in order', () => {
    const parsed = parse(persona(OK_MEMORY));
    if (!parsed.ok) throw new Error('parse');
    const decl = parsed.value.program.statements[0] as AST.PersonaDeclaration;
    expect(readSessionSettings(decl.body.members).memory?.manage).toEqual([
      'merge',
      'split',
      'rules',
    ]);
  });
});

describe('memory { manage } — E_SEMANTIC_082', () => {
  it.each([
    [
      '  memory { threads: topic  manage: [] }',
      'memory "manage" is a list of merge, split and rules',
    ],
    [
      '  memory { threads: topic  manage: [forget] }',
      'memory "manage" is a list of merge, split and rules',
    ],
    [
      '  memory { threads: topic  manage: [merge, merge] }',
      'memory "manage" names "merge" twice',
    ],
    [
      '  memory { manage: [merge] }',
      'memory "manage: [merge | split]" needs threads: topic',
    ],
    [
      '  memory { manage: [rules] }',
      'memory "manage: [rules]" needs prioritize: keywords("…")',
    ],
    [
      '  memory { prioritize: recency  manage: [rules] }',
      'memory "manage: [rules]" cannot rank under prioritize: recency, which reads the wall clock: the view would not be reproducible',
    ],
    [
      '  memory { threads: topic  compress: summary(at: 0.8, keep: 10)  manage: [merge] }',
      'memory "manage" cannot be declared with compress: a fabricated summary could replace an entry the floor keeps',
    ],
  ])('refuses %s', (body, message) => {
    const errors = errorsOf(persona(body));
    expect(errors).toContainEqual({ code: 'E_SEMANTIC_082', message });
  });

  it('refuses manage at risk high and above (user decision, C16)', () => {
    for (const level of ['high', 'critical']) {
      const errors = errorsOf(
        persona(`  risk: ${level} because "touches production"\n${OK_MEMORY}`)
      );
      expect(errors).toContainEqual({
        code: 'E_SEMANTIC_082',
        message: `Persona "A" runs at risk ${level} and declares memory { manage: … }: a governed persona does not reshape its own view`,
      });
    }
    expect(
      errorsOf(persona(`  risk: medium because "drafts"\n${OK_MEMORY}`)).filter(
        (e) => e.message.includes('manage')
      )
    ).toEqual([]);
  });

  it('refuses a child that gains a right its parent does not grant (C15)', () => {
    const source = [
      persona('  memory { threads: topic  manage: [merge] }', 'persona Parent'),
      persona(
        '  memory { threads: topic  manage: [merge, split] }',
        'persona Child extends Parent'
      ),
    ].join('\n');
    expect(errorsOf(source)).toContainEqual({
      code: 'E_SEMANTIC_082',
      message:
        'Persona "Child" manages split, which its parent does not grant ("Parent")',
    });
    const parsed = parse(source);
    if (!parsed.ok) throw new Error('parse');
    const [parent, child] = parsed.value.program
      .statements as AST.PersonaDeclaration[];
    expect(
      wideningOf(
        readSessionSettings(parent!.body.members),
        readSessionSettings(child!.body.members)
      ).map((w) => w.message)
    ).toEqual(['manages split, which its parent does not grant']);
  });

  it('reserves the three tool names whatever the persona declares (C13)', () => {
    for (const tool of [
      'memory_merge_threads',
      'memory_split_thread',
      'memory_add_priority',
    ]) {
      const source = [
        `capability ${tool} { input { x: String } output { y: String } }`,
        persona(`  capabilities: [${tool}]`),
      ].join('\n');
      expect(errorsOf(source)).toContainEqual({
        code: 'E_SEMANTIC_082',
        message: `Persona "A" grants a capability named "${tool}", a name reserved for the governed memory tools (ADR-020 A1.3)`,
      });
    }
  });

  it('refuses a tool policy that excludes a tool a declared right needs (C14)', () => {
    const errors = errorsOf(
      persona(
        `  tools: { denylist: [{ id: "memory_merge_threads" }, { id: "memory_split_thread" }, { id: "memory_add_priority" }] }\n${OK_MEMORY}`
      )
    );
    expect(errors).toContainEqual({
      code: 'E_SEMANTIC_082',
      message:
        'Persona "A" declares memory { manage: … } and its tool policy excludes memory_merge_threads, memory_split_thread, memory_add_priority',
    });
  });

  it('refuses a policy that excludes only one of the declared rights’ tools (C14)', () => {
    const errors = errorsOf(
      persona(
        `  tools: { denylist: [{ id: "memory_split_thread" }] }
${OK_MEMORY}`
      )
    );
    expect(errors).toContainEqual({
      code: 'E_SEMANTIC_082',
      message:
        'Persona "A" declares memory { manage: … } and its tool policy excludes memory_split_thread',
    });
  });

  it('counts manage as a consumer of max_capability_rounds', () => {
    expect(
      errorsOf(persona(`  max_capability_rounds: 2\n${OK_MEMORY}`)).filter(
        (e) => e.message.includes('bounds capability rounds')
      )
    ).toEqual([]);
  });

  it('cannot depend on a persona parameter: the block takes words only (C15)', () => {
    const errors = errorsOf(
      persona('  memory { threads: topic  manage: [merge, Language] }')
    );
    expect(errors.map((e) => e.message)).toContain(
      'memory "manage" is a list of merge, split and rules'
    );
  });
});
