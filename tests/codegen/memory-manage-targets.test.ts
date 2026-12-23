/**
 * ADR-020 A1 — `memory { manage: [...] }` through the targets and the
 * document formats: a JSON or YAML export re-reads to the same declaration
 * (ADR-006 D6), and the prompt target describes what the persona may reshape.
 */

import { generate } from '../../src/codegen';
import type * as AST from '../../src/ast';
import { readSessionSettings } from '../../src/compose/session-settings';
import { parseSource } from '../../src/loader';
import { parse } from '../../src/parser';

const SOURCE = `persona Analyst {
  intent: "Analyse incidents"
  memory { threads: topic  prioritize: keywords("incident")  manage: [merge, split, rules] }
}`;

function program(): AST.Program {
  const parsed = parse(SOURCE);
  if (!parsed.ok) throw new Error('parse');
  expect(parsed.value.errors).toEqual([]);
  return parsed.value.program;
}

function manageOf(program: AST.Program): readonly string[] {
  const decl = program.statements.find(
    (s): s is AST.PersonaDeclaration => s.kind === 'PersonaDeclaration'
  )!;
  return readSessionSettings(decl.body.members).memory?.manage ?? [];
}

describe('memory { manage } in the targets', () => {
  it.each(['json', 'yaml'] as const)(
    'a %s export re-reads with the same rights, and exports the same again',
    (format) => {
      const text = generate(program(), { target: format } as never);
      const reread = parseSource(text, { format });
      if (!reread.ok) throw new Error('re-read');
      expect(reread.value.errors).toEqual([]);
      expect(manageOf(reread.value.program)).toEqual([
        'merge',
        'split',
        'rules',
      ]);
      expect(generate(reread.value.program, { target: format } as never)).toBe(
        text
      );
    }
  );

  it('the documentation target says what the persona may reshape', () => {
    const prompt = generate(program(), { target: 'markdown' } as never);
    expect(prompt).toContain(
      'Manages its own view: merge, split, rules — governed tools, effective from the next message, never removing an entry the floor keeps (ADR-020 A1)'
    );
  });
});
