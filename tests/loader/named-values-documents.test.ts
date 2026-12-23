/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — named values in JSON and YAML documents (ADR-042 D8)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A document carries the program **as declared**: that a value comes from a
 * constant is data. Read → write → read is a fixed point with constants at
 * the three levels, a redefinition with `override`, templates in a property, a
 * constraint (both forms) and a skill, a constant path and an enum member in a
 * property. A name is never written as plain text that would read back as
 * text, and the reader refuses a source that is not a constant expression.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type * as AST from '../../src/ast';
import { generate } from '../../src/codegen';
import { parseSource } from '../../src/loader';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode } from '../../src/types';

const SOURCE = `enum Channel { Email, Sms = "text" }
interface Routed { channel: Channel }
const Company = "Acme Corp"
const Rounds: Int = 3
const Lang = "TypeScript"
module Brand {
  export const Tagline = \`\${Company}, reviewed\`
}
skill Careful {
  description: Company
  instructions: \`Follow the \${Company} style guide\`
  constraints { \`Cite \${Brand::Tagline}\` }
}
persona Reviewer implements Routed requires(Careful) {
  const language = "TypeScript"
  intent: \`Review \${language} code for \${Company}\`
  description: Company
  channel: Channel.Email
  max_tokens: Rounds
  verify { secrets: "no-secrets" }
  constraints {
    \`Only review \${Lang} code\`
    \`Never leak \${Company} secrets\` -> secrets
  }
}
persona PythonReviewer extends Reviewer {
  override const language = "Python"
  verify { secrets: "no-secrets" }
}
`;

function read(text: string, format: 'pcl' | 'json' | 'yaml'): AST.Program {
  const parsed = format === 'pcl' ? parse(text) : parseSource(text, { format });
  if (!parsed.ok) {
    throw new Error(parsed.error.map((e) => e.message).join('\n'));
  }
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  expect(analysis.value.errors.map((e) => `${e.code} ${e.message}`)).toEqual(
    []
  );
  return parsed.value.program;
}

describe.each(['json', 'yaml'] as const)('%s', (format) => {
  const first = generate(read(SOURCE, 'pcl'), { target: format });

  it('is a fixed point: read → write → read → write gives the same text', () => {
    const second = generate(read(first, format), { target: format });
    expect(second).toBe(first);
  });

  it('carries the constants, the override and the templates as written', () => {
    for (const fragment of [
      'Company',
      'Int = 3',
      '`${Company}, reviewed`',
      'override \\"Python\\"',
      '`Review ${language} code for ${Company}`',
      'Only review ${Lang} code',
      'Cite ${Brand::Tagline}',
      'Follow the ${Company} style guide',
      'Channel.Email',
    ]) {
      const plain =
        format === 'yaml' ? fragment.replace(/\\"/g, '"') : fragment;
      expect(first).toContain(plain);
    }
  });

  it('writes a constant read as a value as its source, never as plain text', () => {
    const document =
      format === 'json'
        ? JSON.parse(first)
        : (JSON.parse(generate(read(first, 'yaml'), { target: 'json' })) as {
            personas: Record<string, Record<string, unknown>>;
          });
    const reviewer = document.personas.Reviewer;
    expect(reviewer.description).toBeUndefined();
    expect(reviewer.properties.description).toBe('Company');
    // A skill's description is text: a constant travels as a template.
    expect(document.skills.Careful.description).toEqual({
      template: '${Company}',
    });
  });

  it('a bound with no reference spelling is written folded: equal in meaning', () => {
    const document = JSON.parse(
      generate(read(SOURCE, 'pcl'), { target: 'json' })
    );
    // `max_tokens: Rounds` reads as source too — a property has one.
    expect(document.personas.Reviewer.properties.max_tokens).toBe('Rounds');
  });

  it('folds the re-read program to the same substituted text', () => {
    const markdown = generate(read(first, format), { target: 'markdown' });
    expect(markdown).toContain('Review Python code for Acme Corp');
    expect(markdown).toContain('Review TypeScript code for Acme Corp');
  });
});

describe('the reader refuses what a constant cannot be', () => {
  it('a source that is not a constant expression (E_PARSE_012)', () => {
    const parsed = parseSource(
      JSON.stringify({
        constants: { X: '1 + 2' },
        personas: { P: { intent: 'p' } },
      }),
      { format: 'json' }
    );
    if (!parsed.ok) throw new Error('parseSource() is expected to return Ok');
    expect(parsed.value.errors.map((e) => e.code)).toEqual([
      ErrorCode.PARSE_INVALID_FIELD_TYPE,
    ]);
    expect(parsed.value.errors[0]!.message).toContain('constants.X');
  });

  it('a runtime name reads as a name, refused by the analyzer (E_SEMANTIC_145)', () => {
    const parsed = parseSource(
      JSON.stringify({
        constants: { X: 'input' },
        personas: { P: { intent: 'p', properties: { description: 'X' } } },
      }),
      { format: 'json' }
    );
    if (!parsed.ok) throw new Error('parseSource() is expected to return Ok');
    expect(parsed.value.errors).toEqual([]);
    const analysis = analyze(parsed.value.program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    expect(analysis.value.errors.map((e) => e.code)).toContain(
      ErrorCode.SEMANTIC_CONSTANT_NOT_CONSTANT
    );
  });

  it('a template body that does not read (E_PARSE_012)', () => {
    const parsed = parseSource(
      JSON.stringify({
        personas: {
          P: { intent: 'p', constraints: [{ template: 'a ${b c} d' }] },
        },
      }),
      { format: 'json' }
    );
    if (!parsed.ok) throw new Error('parseSource() is expected to return Ok');
    expect(parsed.value.errors.map((e) => e.code)).toContain(
      ErrorCode.PARSE_INVALID_FIELD_TYPE
    );
  });

  it('a plain string stays text, ${ included', () => {
    const parsed = parseSource(
      JSON.stringify({
        personas: {
          P: { intent: 'cost ${name} as text', constraints: ['use ${x}'] },
        },
      }),
      { format: 'json' }
    );
    if (!parsed.ok) throw new Error('parseSource() is expected to return Ok');
    expect(parsed.value.errors).toEqual([]);
    const persona = parsed.value.program
      .statements[0] as AST.PersonaDeclaration;
    const intent = persona.body.members.find(
      (m): m is AST.PropertyDeclaration =>
        m.kind === 'PropertyDeclaration' && m.name.name === 'intent'
    )!;
    expect(intent.initializer).toMatchObject({
      kind: 'StringLiteral',
      value: 'cost ${name} as text',
    });
  });

  it('the golden skill keeps its literal ${name}: a string is never a template', () => {
    const golden = readFileSync(
      join(__dirname, '..', 'skills', 'golden', 'python-expert.pcl'),
      'utf8'
    );
    expect(golden).toContain('a template such as ${name} is text');
    const program = read(golden, 'pcl');
    const document = generate(program, { target: 'json' });
    expect(document).toContain('a template such as ${name} is text');
    expect(document).not.toContain('"template"');
  });
});
