/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — interfaces and owned keys survive export and re-import (ADR-040, ADR-006)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Two holes this closes. The JSON and YAML targets wrote a persona's
 * `implements: [I]` and no interface at all, so a re-import refused every
 * implementer with E_SEMANTIC_036 — and since ADR-040 an interface provides
 * capabilities, so losing it would lose tools. And a `fn` was written as a
 * plain capability: re-imported, it became a host `capability` and lost the
 * implementation check a `fn` promises (ADR-026 D5).
 *
 * The guard is a fixed point on what matters to a run: the effective
 * capabilities — tool, key, origin, override — of every persona, before and
 * after the round trip, through each document target.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import {
  generateJSON,
  generateMarkdown,
  generateYAML,
} from '../../src/codegen';
import { lookupsFromProgram } from '../../src/compose/capability-desugar';
import { programAsLoaded } from '../../src/compose/loaded-program';
import { resolveEffectivePersona } from '../../src/compose/persona-inheritance';
import { parseSource } from '../../src/loader';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import {
  ErrorCode,
  type CapabilityImplementationResolver,
} from '../../src/types';

const SOURCE = `
interface Toned { tone: String }
interface Searchable extends Toned {
  verify { secrets }
  fn search(q: String, limit: Int?) -> { hits: Array<String> }
}
persona Librarian implements Searchable {
  intent: "lend"
  tone: formal
  verify { secrets: "output.no-secrets" }
}
persona Archivist implements Searchable {
  intent: "keep"
  tone: concise
  verify { secrets: "output.no-secrets" }
  fn search(q: String, limit: Int?) -> { hits: Array<String> }
  fn note(text: String) -> { ok: Bool }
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

/** Every persona's effective capabilities, as the runtime would read them. */
function capabilitiesOf(program: AST.Program) {
  const loaded = programAsLoaded(program);
  const lookups = lookupsFromProgram(loaded);
  const out: Record<string, unknown> = {};
  for (const statement of loaded.statements) {
    if (statement.kind !== 'PersonaDeclaration') continue;
    const persona = statement as AST.PersonaDeclaration;
    const effective = resolveEffectivePersona(persona, lookups);
    expect(effective.problems).toEqual([]);
    out[persona.id.name] = effective.capabilities.map(
      ({ tool, key, from, redefines, replaces, declaration }) => ({
        tool,
        key,
        from,
        redefines,
        replaces,
        spelling: declaration?.spelling,
        origin: declaration?.origin.kind,
      })
    );
  }
  return out;
}

function reread(text: string, format: 'json' | 'yaml'): AST.Program {
  const read = parseSource(text, { format });
  if (!read.ok) throw new Error(`${format} did not re-read`);
  expect(read.value.errors.map((error) => error.message)).toEqual([]);
  return read.value.program;
}

describe('interfaces and owned keys are a fixed point (T17)', () => {
  const original = programOf(SOURCE);
  const expected = capabilitiesOf(original);

  it('describes what the run would read', () => {
    expect(expected).toEqual({
      Librarian: [
        {
          tool: 'search',
          key: 'Searchable::search',
          from: { kind: 'interface', name: 'Searchable' },
          redefines: false,
          replaces: [],
          spelling: 'fn',
          origin: 'interface',
        },
      ],
      Archivist: [
        {
          tool: 'search',
          key: 'Archivist::search',
          from: { kind: 'own', name: 'Archivist' },
          redefines: true,
          replaces: ['Searchable::search'],
          spelling: 'fn',
          origin: 'persona',
        },
        {
          tool: 'note',
          key: 'note',
          from: { kind: 'own', name: 'Archivist' },
          redefines: false,
          replaces: [],
          spelling: 'fn',
          origin: 'persona',
        },
      ],
    });
  });

  it.each(['json', 'yaml'] as const)(
    '%s: out and back in, identical',
    (format) => {
      const text =
        format === 'json' ? generateJSON(original) : generateYAML(original);
      const first = reread(text, format);
      expect(capabilitiesOf(first)).toEqual(expected);

      // The interface came back whole: what it extends and requires.
      const iface = first.statements.find(
        (s) =>
          s.kind === 'InterfaceDeclaration' &&
          (s as AST.InterfaceDeclaration).id.name === 'Searchable'
      ) as AST.InterfaceDeclaration;
      expect(iface.extends.map((r) => r.typeName.parts[0]!.name)).toEqual([
        'Toned',
      ]);
      expect(iface.members.map((m) => m.kind)).toEqual([
        'InterfaceContractDeclaration',
      ]);

      // A fixed point, not merely a round trip: written again, the same text.
      const again =
        format === 'json' ? generateJSON(first) : generateYAML(first);
      expect(again).toBe(text);

      // And the re-imported program passes the checks the source passes — the
      // interface requirement (E_SEMANTIC_035) included.
      const analysis = analyze(first, {
        capabilityImplementations: EVERYTHING,
      });
      expect(analysis.ok && analysis.value.errors).toEqual([]);
    }
  );

  it('keeps the fn promise: a re-imported fn is still looked for in the project', () => {
    const first = reread(generateJSON(original), 'json');
    const analysis = analyze(first, {
      capabilityImplementations: { resolve: () => [], candidates: () => [] },
    });
    const errors = analysis.ok ? analysis.value.errors : analysis.error;
    expect(
      errors
        .filter((e) => e.code === ErrorCode.SEMANTIC_FN_WITHOUT_IMPLEMENTATION)
        .map((e) => e.message.split(' ')[0])
        .sort()
    ).toEqual(['"Archivist::search"', '"Searchable::search"', '"note"']);
  });

  it('refuses an owned key whose owner the document does not declare', () => {
    const read = parseSource(
      JSON.stringify({
        version: '1.0.0',
        personas: { A: { intent: 'x' } },
        capabilities: {
          'Ghost::search': {
            spelling: 'fn',
            input: { q: 'String' },
            output: { hits: 'Array<String>' },
          },
        },
      }),
      { format: 'json' }
    );
    if (!read.ok) throw new Error('parseSource is expected to return Ok');
    expect(read.value.errors.map((error) => error.message)).toEqual([
      expect.stringContaining(
        'names Ghost as its owner, which this document does not declare'
      ),
    ]);
  });

  it("documents interfaces, and each persona's capability with its origin, in Markdown", () => {
    const text = generateMarkdown(original);
    expect(text).toContain('## Interfaces');
    expect(text).toContain('### Searchable');
    expect(text).toContain('**Extends:** `Toned`');
    expect(text).toContain(
      '- `search` — `Searchable::search`, implemented in `capabilities/Searchable/search.ts`'
    );
    expect(text).toContain(
      '- `search` — inherited from interface Searchable (`Searchable::search`)'
    );
    expect(text).toContain(
      '- `search` — own, redefining `Searchable::search` (`Archivist::search`)'
    );
    expect(text).toContain('### Archivist::search');
  });
});
