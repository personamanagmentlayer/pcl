/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — one enum program, through each of the five targets
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Each target is asserted on what it emits for the enum and for a condition
 * naming one of its members. The TypeScript spelling is pinned in detail in
 * tests/codegen/typescript-object-types.test.ts, the document fixed point in
 * tests/loader/type-declarations-fixed-point.test.ts and
 * tests/compose/named-values-enums.test.ts.
 *
 * On the wire an enum is a closed set of member NAMES (ADR-043 D7, F-U4): a
 * run's input carries "Sms", never its value "text". The TypeScript type is
 * the union of the names, and `ChannelValues` gives each name's value — the
 * text a prompt shows. Never a TypeScript `enum`, whose members are values.
 * A document writes a condition with the member, `Channel.Sms`: the one
 * spelling a condition compares an enum with.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { generate } from '../../src/codegen';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';

const ENUM = 'enum Channel { Email, Sms = "text", Fax = 3 }\n';
const REST =
  'persona Sender { intent: "Send notices" }\n' +
  'workflow Notify {\n' +
  '  input: { channel: Channel }\n' +
  '  when: input.channel != Channel.Fax\n' +
  '  steps: if input.channel == Channel.Sms then Sender else Sender\n' +
  '}\n';

function programOf(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  expect(analysis.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

const program = programOf(ENUM + REST);

describe('an enum program through every target', () => {
  it('prompt: the enum changes no persona’s prompt', () => {
    const withoutEnum = programOf(
      'persona Sender { intent: "Send notices" }\n'
    );
    expect(generate(program, { target: 'prompt' })).toBe(
      generate(withoutEnum, { target: 'prompt' })
    );
  });

  it('typescript: the type of the names, the values apart, and the input typed by it', () => {
    const ts = generate(program, { target: 'typescript' });
    expect(ts).toContain('export type Channel = "Email" | "Sms" | "Fax";');
    expect(ts).toContain(
      'export const ChannelValues: Readonly<Record<Channel, string | number | boolean>> = { Email: "Email", Sms: "text", Fax: 3 };'
    );
    expect(ts).toContain('async execute(input: { channel: Channel }, options');
  });

  it('json: the enums section, and each condition with the member it names', () => {
    const document = JSON.parse(generate(program, { target: 'json' }));
    expect(document.enums).toEqual({
      Channel: { Email: null, Sms: 'text', Fax: 3 },
    });
    expect(document.workflows.Notify.when).toBe('input.channel != Channel.Fax');
    expect(document.workflows.Notify.steps.condition).toBe(
      'input.channel == Channel.Sms'
    );
  });

  it('yaml: the same mapping', () => {
    const yaml = generate(program, { target: 'yaml' });
    expect(yaml).toContain(
      'enums:\n  Channel:\n    Email: null\n    Sms: text\n    Fax: 3\n'
    );
    expect(yaml).toContain('when: "input.channel != Channel.Fax"');
  });

  it('markdown: the declaration under Types, as written', () => {
    const markdown = generate(program, { target: 'markdown' });
    expect(markdown).toContain('- [Types](#types)\n  - [Channel](#channel)');
    expect(markdown).toContain(
      '### Channel\n\n```pcl\nenum Channel { Email, Sms = "text", Fax = 3 }\n```'
    );
  });
});
