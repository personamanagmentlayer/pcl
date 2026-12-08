/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a module survives export and re-import (ADR-041 D10, ADR-006 D6)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * No document target emitted a module member before ADR-041 (the target-coverage
 * suite pinned it as a recorded defect). A JSON or YAML document now carries a
 * recursive `modules:` section: each entry its `exports`, the sections of a
 * document root, and its nested modules. The guard is a fixed point — read,
 * write, read is the same program and the same text — and the reader's
 * refusals, each with its code.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { generateJSON, generateYAML } from '../../src/codegen';
import { programAsLoaded } from '../../src/compose/loaded-program';
import {
  canonicalDeclarations,
  indexProgramScopes,
} from '../../src/compose/scope';
import { parseSource } from '../../src/loader';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import type { CapabilityImplementationResolver } from '../../src/types';

/** Every scenario-24 shape at once. */
const SOURCE = `
persona Top { intent: "Chair the review" }
team Board { members: [Top, Review::Critic] }
module Review {
  export persona Base {
    intent: "Base"
    fn search(q: String) -> { hits: Array<String> }
  }
  export persona Critic extends Base {
    intent: "Find the weak argument"
    fn search(q: String) -> { hits: Array<String> }
  }
  persona Helper { intent: "Private to Review" }
  persona Top { intent: "Shadows the top-level Top" }
  team Panel { members: [Critic, Helper, Top] }
  export module Inner { }
  module Deep {
    export persona Leaf { intent: "leaf" }
  }
  team Deeper { members: [Deep::Leaf] }
}
`;

const EVERYTHING: CapabilityImplementationResolver = {
  resolve: (key) => [`/p/capabilities/${key.split('::').join('/')}.ts`],
  candidates: () => [],
};

function programOf(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

function errorsOf(program: AST.Program): string[] {
  const analysis = analyze(program, { capabilityImplementations: EVERYTHING });
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value.errors.map((error) => `${error.code} ${error.message}`);
}

/** The program a run sees: each declaration by key, with what a module exports. */
function shapeOf(program: AST.Program): unknown {
  const scopes = indexProgramScopes(programAsLoaded(program).statements);
  // By key: the reader places modules before personas, which decides no
  // resolution (ADR-041 D10) — the set, not the order, is the program.
  const entries = [...canonicalDeclarations(scopes)].sort((a, b) =>
    a.key.localeCompare(b.key)
  );
  return entries.map(({ key, declaration }) => {
    const holder = scopes.scopeOf(declaration)!;
    const name = key.slice(key.length - key.split('::').pop()!.length);
    return {
      key,
      kind: declaration.kind,
      exported: holder.path.length > 0 ? holder.own(name)?.exported : null,
    };
  });
}

function read(text: string, format: 'json' | 'yaml'): AST.Program {
  const parsed = parseSource(text, { format });
  if (!parsed.ok) throw new Error('parseSource() is expected to return Ok');
  expect(parsed.value.errors.map((e) => `${e.code} ${e.message}`)).toEqual([]);
  return parsed.value.program;
}

describe.each([
  ['JSON', 'json', generateJSON],
  ['YAML', 'yaml', generateYAML],
] as const)('scenario 24 — %s is a fixed point', (_label, format, write) => {
  it('read → write → read is the same program, and written again the same text', () => {
    const source = programOf(SOURCE);
    expect(errorsOf(source)).toEqual([]);

    const first = write(source);
    const reread = read(first, format);
    expect(errorsOf(reread)).toEqual([]);
    expect(shapeOf(reread)).toEqual(shapeOf(source));
    expect(write(reread)).toBe(first);
  });

  it('writes the module section ADR-041 D10 specifies', () => {
    const document = write(programOf(SOURCE));
    if (format === 'json') {
      const parsed = JSON.parse(document) as {
        teams: { Board: { members: string[] } };
        modules: Record<string, Record<string, unknown>>;
      };
      // References are written as in the source, never canonicalised.
      expect(parsed.teams.Board.members).toEqual(['Top', 'Review::Critic']);
      const review = parsed.modules.Review as {
        exports: string[];
        capabilities: Record<string, unknown>;
        teams: { Panel: { members: string[] } };
        modules: Record<string, unknown>;
      };
      expect(Object.keys(review)[0]).toBe('exports');
      // Base's own fn is hoisted beside it, under its export; Critic's
      // override is an owned key, which no path reaches and nothing exports.
      // In the order the reader declares them — capabilities, modules,
      // personas — so the document is a fixed point (ADR-006 D6).
      expect(review.exports).toEqual(['search', 'Inner', 'Base', 'Critic']);
      expect(Object.keys(review.capabilities)).toEqual([
        'search',
        'Critic::search',
      ]);
      expect(review.teams.Panel.members).toEqual(['Critic', 'Helper', 'Top']);
      expect(review.modules).toEqual({
        Inner: {},
        Deep: {
          exports: ['Leaf'],
          personas: { Leaf: { intent: 'leaf' } },
        },
      });
      expect(Object.keys(review).at(-1)).toBe('modules');
    } else {
      expect(document).toContain(
        'modules:\n  Review:\n    exports: [search, Inner, Base, Critic]'
      );
      expect(document).toContain('      Inner: {}');
    }
  });

  it('keeps the shadowing member apart from the top-level declaration', () => {
    const reread = read(write(programOf(SOURCE)), format);
    const keys = shapeOf(reread) as { key: string }[];
    expect(keys.map((entry) => entry.key)).toEqual(
      expect.arrayContaining(['Top', 'Review::Top'])
    );
  });
});

describe('scenario 25 — what the reader refuses in a module entry', () => {
  function errorsReading(document: unknown): string[] {
    const parsed = parseSource(JSON.stringify(document), { format: 'json' });
    if (!parsed.ok) throw new Error('parseSource() is expected to return Ok');
    const read = parsed.value.errors.map((e) => e.code);
    const analysis = analyze(parsed.value.program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    return [...read, ...analysis.value.errors.map((e) => e.code)];
  }

  const persona = { personas: { P: { intent: 'p' } } };

  it('a qualified module key — E_SEMANTIC_136, as `module a::b` is', () => {
    expect(errorsReading({ modules: { 'a::b': {} } })).toEqual([
      'E_SEMANTIC_136',
    ]);
  });

  it('a version or a $schema inside a module — the root’s, not a module’s', () => {
    expect(
      errorsReading({ modules: { Review: { version: '1.0.0', ...persona } } })
    ).toEqual(['E_PARSE_011']);
  });

  it('an unknown key', () => {
    expect(
      errorsReading({ modules: { Review: { nonsense: {}, ...persona } } })
    ).toEqual(['E_PARSE_011']);
  });

  it('an export the module does not declare — E_TYPE_002, as in the source', () => {
    expect(
      errorsReading({ modules: { Review: { exports: ['Ghost'], ...persona } } })
    ).toEqual(['E_TYPE_002']);
  });

  it('an export listed twice', () => {
    expect(
      errorsReading({
        modules: { Review: { exports: ['P', 'P'], ...persona } },
      })
    ).toEqual(['E_PARSE_013']);
  });

  it('a module that is not a mapping', () => {
    expect(errorsReading({ modules: { Review: ['P'] } })).toEqual([
      'E_PARSE_012',
    ]);
  });

  it('a section of a module that is not a mapping', () => {
    expect(errorsReading({ modules: { Review: { personas: ['P'] } } })).toEqual(
      ['E_PARSE_012']
    );
  });

  it('an empty module reads back as a declaration that reserves its name', () => {
    const parsed = parseSource(JSON.stringify({ modules: { Inner: {} } }), {
      format: 'json',
    });
    if (!parsed.ok) throw new Error('parseSource() is expected to return Ok');
    expect(parsed.value.program.statements.map((s) => s.kind)).toEqual([
      'ModuleDeclaration',
    ]);
  });
});
