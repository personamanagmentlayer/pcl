/**
 * ADR-044 D7, D12 — a template in the five targets, and in the documents
 * that are inputs too (ADR-006).
 *
 * - prompt (every dialect) and Markdown: the **family** — each slot a typed,
 *   bounded hole — and the statement that the host fills it;
 * - TypeScript: the slot types, the shapes, the family and the one way to
 *   create an agent — the runtime's `instantiate`. Never a persona class:
 *   a standalone instance would run the holes, or fold a value by a second
 *   implementation of the fold;
 * - JSON and YAML: `slots:` written and read back to the nodes the grammar
 *   produces, a fixed point; no agent is ever written — agents are the
 *   host's runtime data, not program.
 */

import { parse } from '../../src/parser';
import type * as AST from '../../src/ast';
import { generate } from '../../src/codegen';
import { parseSource } from '../../src/loader';
import { analyze } from '../../src/semantic';
import { ErrorCode } from '../../src/types';

const SOURCE = `persona Concierge {
  slot customer: Name(max: 48)
  slot tenant: Identifier(max: 16)
  intent: \`Assist the customers of \${customer} (tenant \${tenant}) with their bookings\`
  tone: friendly
}
`;
const HOLES =
  'Assist the customers of ⟨customer: Name, ≤ 48 chars, ≤ 8 words⟩ (tenant ⟨tenant: Identifier, ≤ 16 chars⟩) with their bookings';

function program(source = SOURCE): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  return parsed.value.program;
}

const strip = (node: unknown): unknown =>
  JSON.parse(
    JSON.stringify(node, (key, value) => (key === 'span' ? undefined : value))
  );

function slotsOf(source: AST.Program): unknown {
  const persona = source.statements.find(
    (statement): statement is AST.PersonaDeclaration =>
      statement.kind === 'PersonaDeclaration'
  )!;
  return strip(
    persona.body.members.filter((member) => member.kind === 'SlotDeclaration')
  );
}

describe('the prompt target writes the family', () => {
  it('the intent with its holes, under a box saying who fills them', () => {
    const prompt = generate(program(), { target: 'prompt' });
    const [box, body] = prompt.split('\n\n', 2) as [string, string];
    expect(box).toContain(
      "# Template Concierge — instantiated by the host, one agent at a time — each ⟨…⟩ is one agent's value, never part of this file"
    );
    // Below the box, the text the runtime sends an agent, holes in place of
    // the values (ADR-044 D7, ADR-045 D6).
    expect(
      body.startsWith(`You are a persona with the following intent: ${HOLES}`)
    ).toBe(true);
  });
});

describe('the TypeScript target never builds a template', () => {
  const code = generate(program(), { target: 'typescript' });

  it('types the slots and states each shape and bound', () => {
    expect(code).toContain(
      'export type ConciergeSlots = {\n  readonly customer: string;\n  readonly tenant: string;\n};'
    );
    expect(code).toContain(
      'export const ConciergeSlotShapes = {"customer":{"shape":"Name","max":48},"tenant":{"shape":"Identifier","max":16}} as const;'
    );
    expect(code).toContain(
      `export const ConciergeFamily = ${JSON.stringify(HOLES)};`
    );
  });

  it('creates an agent only through the runtime, whose validator is the boundary', () => {
    expect(code).toContain('export function instantiateConcierge(');
    expect(code).toContain(
      'return runtime.instantiate("Concierge", agent, slots, options);'
    );
  });

  it('emits no configuration and no persona class for the template', () => {
    expect(code).not.toContain('ConciergeConfig');
    expect(code).not.toContain('class ConciergePersona');
    expect(code).not.toContain("createPersona('Concierge'");
  });
});

describe('the Markdown target documents the slots and D8’s warning', () => {
  const doc = generate(program(), { target: 'markdown' });

  it('lists each slot with its shape and bound', () => {
    expect(doc).toContain('#### Slots — template, instantiated by the host');
    expect(doc).toContain('| `customer` | Name | ≤ 48 chars, ≤ 8 words |');
    expect(doc).toContain('| `tenant` | Identifier | ≤ 16 chars |');
  });

  it('states what a value can and cannot do', () => {
    expect(doc).toContain(
      'Text an end user typed, copied into a slot, reopens prompt injection — bounded by the shape, never prevented.'
    );
    expect(doc).toContain(`**Purpose:** ${HOLES}`);
  });
});

describe('JSON and YAML: `slots:` read back, a fixed point', () => {
  it.each(['json', 'yaml'] as const)('%s', (format) => {
    const first = generate(program(), { target: format });
    const read = parseSource(first, { format });
    if (!read.ok) throw new Error('parseSource() is expected to return Ok');
    expect(read.value.errors).toEqual([]);
    // The nodes a .pcl produces, not merely a stable text.
    expect(slotsOf(read.value.program)).toEqual(slotsOf(program()));
    expect(generate(read.value.program, { target: format })).toBe(first);
    const analysis = analyze(read.value.program);
    expect(analysis.ok && analysis.value.errors).toEqual([]);
  });

  it('writes `{ shape, max }` per slot, and no agent', () => {
    const json = JSON.parse(generate(program(), { target: 'json' })) as {
      personas: Record<string, Record<string, unknown>>;
    };
    expect(json.personas.Concierge!.slots).toEqual({
      customer: { shape: 'Name', max: 48 },
      tenant: { shape: 'Identifier', max: 16 },
    });
    expect(JSON.stringify(json)).not.toContain('agents');
  });

  it('refuses an entry that is no slot, with its place', () => {
    const read = parseSource(
      JSON.stringify({
        personas: {
          A: {
            slots: {
              c: { shape: 'Name' },
              d: { shape: 'Name', max: 4, default: 'x' },
            },
            intent: 'x',
          },
        },
      }),
      { format: 'json' }
    );
    if (!read.ok) throw new Error('parseSource() is expected to return Ok');
    expect(read.value.errors.map((error) => error.code)).toEqual([
      ErrorCode.PARSE_INVALID_FIELD_TYPE,
      ErrorCode.PARSE_INVALID_FIELD_TYPE,
    ]);
    expect(read.value.errors[1]!.message).toContain(
      '"default" is not one of its fields'
    );
  });

  it('reads a refused shape as written, and the analyzer refuses it as for a .pcl', () => {
    const read = parseSource(
      JSON.stringify({
        personas: {
          A: {
            slots: { c: { shape: 'String', max: 65 } },
            properties: { intent: '`${c}`' },
          },
        },
      }),
      { format: 'json' }
    );
    if (!read.ok) throw new Error('parseSource() is expected to return Ok');
    expect(read.value.errors).toEqual([]);
    const analysis = analyze(read.value.program);
    expect(
      analysis.ok && analysis.value.errors.map((error) => error.code)
    ).toEqual(['E_SEMANTIC_156', 'E_SEMANTIC_156']);
  });

  it('refuses to write a persona whose slot the language refuses', () => {
    expect(() =>
      generate(
        program('persona A {\n  slot c: String(max: 4)\n  intent: `${c}`\n}'),
        {
          target: 'json',
        }
      )
    ).toThrow('E_SEMANTIC_156');
  });
});
