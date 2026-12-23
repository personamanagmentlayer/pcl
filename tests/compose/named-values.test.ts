/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the named-value fold, in load mode (ADR-042 D5, D6)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `programAsLoaded` and `Runtime.load` fold every constant, constant path and
 * template into its literal. A program that skipped `analyze()` — built by a
 * host, read past the parser — must fail **where it is loaded**, its code in
 * the message, never where a value is read: a cycle, an amplification, a path
 * through a module that does not export the name, a name that names nothing,
 * a template that computes.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { programAsLoaded } from '../../src/compose/loaded-program';
import {
  namedValueTrace,
  resolveNamedValues,
} from '../../src/compose/named-values';
import { resolveEffectivePersona } from '../../src/compose/persona-inheritance';
import { lookupsFromProgram } from '../../src/compose/capability-desugar';
import { createRuntime } from '../../src/runtime';
import { ErrorCode } from '../../src/types';
import { parseAnalysed, itByHost, hostVouched } from '../helpers/analysed';

function parsed(source: string): AST.Program {
  const result = parseAnalysed(source);
  if (!result.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(result.value.errors).toEqual([]);
  return result.value.program;
}

function persona(program: AST.Program, name: string): AST.PersonaDeclaration {
  return program.statements.find(
    (s): s is AST.PersonaDeclaration =>
      s.kind === 'PersonaDeclaration' && s.id.name === name
  )!;
}

function property(
  decl: AST.PersonaDeclaration,
  name: string
): AST.Expression | null {
  return (
    decl.body.members.find(
      (m): m is AST.PropertyDeclaration =>
        m.kind === 'PropertyDeclaration' && m.name.name === name
    )?.initializer ?? null
  );
}

describe('an AST nobody analysed fails closed at load', () => {
  itByHost.each([
    [
      'a cycle',
      'const A = `${B}`\nconst B = `${A}`\npersona P { intent: A }',
      ErrorCode.SEMANTIC_CONSTANT_CYCLE,
    ],
    [
      'an amplification',
      [
        'const K0 = "' + 'x'.repeat(1000) + '"',
        ...Array.from(
          { length: 20 },
          (_, i) => `const K${i + 1} = \`\${K${i}}\${K${i}}\``
        ),
        'persona P { intent: K20 }',
      ].join('\n'),
      ErrorCode.SEMANTIC_NAMED_VALUE_LIMIT,
    ],
    [
      'a path to a member the module does not export',
      'module Brand { const Tagline = "x"\n export persona Q { intent: Tagline } }\npersona P { intent: Brand::Tagline }',
      ErrorCode.SEMANTIC_PATH_UNRESOLVED,
    ],
    [
      'a name that names nothing in a template',
      'persona P { intent: `a ${Ghost}` }',
      ErrorCode.TYPE_UNKNOWN,
    ],
    [
      'a template that computes',
      'const A = "a"\npersona P { intent: `a ${A + A}` }',
      ErrorCode.SEMANTIC_TEMPLATE_SUBSTITUTION_NOT_A_NAME,
    ],
    [
      'a runtime value in a template',
      'persona P { intent: `a ${input.topic}` }',
      ErrorCode.SEMANTIC_TEMPLATE_SUBSTITUTION_NOT_A_NAME,
    ],
    [
      'a persona constant in a constraint',
      'persona P { const language = "x"\n intent: language\n constraints { `Only ${language}` } }',
      ErrorCode.SEMANTIC_PERSONA_CONSTANT_OUT_OF_PROPERTY,
    ],
  ])(
    '%s: Runtime.load and programAsLoaded throw with its code',
    (_case, source, code) => {
      const program = parsed(source);
      expect(() => createRuntime().load(program, hostVouched())).toThrow(code);
      expect(() => programAsLoaded(program)).toThrow(code);
    }
  );

  itByHost('refuses a late-binding cycle in the persona that closes it', () => {
    const program = parsed(`persona Base {
  const a = \`\${b}\`
  const b = "x"
  intent: a
}
persona Child extends Base {
  const b = \`\${a}\`
}`);
    expect(() => createRuntime().load(program, hostVouched())).toThrow(
      ErrorCode.SEMANTIC_CONSTANT_CYCLE
    );
  });
});

describe('the fold', () => {
  const SOURCE = `const Company = "Acme"
module Brand { export const Tagline = \`\${Company}, reviewed\` }
persona Reviewer {
  const language = "TypeScript"
  intent: \`Review \${language} code for \${Company}\`
  description: Brand::Tagline
}
persona PythonReviewer extends Reviewer { const language = "Python" }
`;

  it('replaces each value by its literal, keeping the span of the reference', () => {
    const loaded = resolveNamedValues(parsed(SOURCE));
    const reviewer = persona(loaded, 'Reviewer');
    expect(property(reviewer, 'intent')).toMatchObject({
      kind: 'StringLiteral',
      value: 'Review TypeScript code for Acme',
    });
    const description = property(reviewer, 'description')!;
    expect(description).toMatchObject({
      kind: 'StringLiteral',
      value: 'Acme, reviewed',
    });
    const source = parsed(SOURCE);
    const written = property(persona(source, 'Reviewer'), 'description')!;
    expect(description.span).toEqual(written.span);
  });

  it('records what each folded value read', () => {
    const loaded = resolveNamedValues(parsed(SOURCE));
    const trace = namedValueTrace(
      property(persona(loaded, 'Reviewer'), 'intent')!
    )!;
    expect(trace.source.kind).toBe('TemplateLiteral');
    expect(trace.uses.map((use) => use.key)).toEqual([
      'Reviewer.language',
      'Company',
    ]);
  });

  it('is idempotent: a folded program folds to itself', () => {
    const once = resolveNamedValues(parsed(SOURCE));
    expect(resolveNamedValues(once)).toBe(once);
    const plain = parsed('persona P { intent: "p" }');
    expect(resolveNamedValues(plain)).toBe(plain);
  });

  it('binds an inherited member late, in resolveEffectivePersona', () => {
    const loaded = programAsLoaded(parsed(SOURCE));
    const effective = resolveEffectivePersona(
      persona(loaded, 'PythonReviewer'),
      lookupsFromProgram(loaded)
    );
    const intent = effective.members.find(
      (entry) =>
        entry.member.kind === 'PropertyDeclaration' &&
        (entry.member as AST.PropertyDeclaration).name.name === 'intent'
    )!;
    expect(intent.from).toBe('Reviewer');
    expect(
      (intent.member as AST.PropertyDeclaration).initializer
    ).toMatchObject({
      kind: 'StringLiteral',
      value: 'Review Python code for Acme',
    });
    expect(
      effective.constants.map((constant) => [
        constant.name,
        constant.from,
        (constant.value as AST.StringLiteral).value,
      ])
    ).toEqual([['language', null, 'Python']]);
  });
});
