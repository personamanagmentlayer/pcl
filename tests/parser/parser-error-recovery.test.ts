/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Parser Error Recovery Tests
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Tests parser's ability to recover from errors and provide helpful diagnostics.
 *
 * These tests asserted `result.ok` — which `parse()` returns whatever it found
 * — or `errors.length > 0`, which passes on the wrong error, or
 * `expect(result.ok).toBeDefined()`, which passes on anything. One guarded its
 * assertions with `if (errors.length > 0)` and so asserted nothing on the input
 * where the parser reported nothing at all. Every case now asserts the exact
 * diagnostics (code, position, first line of the message) or, for valid input,
 * that there are none and what the parser built.
 *
 * Cases that once asserted a defect, before it was fixed, say in a comment
 * what the behaviour used to be.
 */

import type * as AST from '../../src/ast';
import { Parser } from '../../src/parser';
import { asKind, present } from '../helpers/ast';
import {
  cleanParse,
  diagnosticsOf,
  renderExpression,
  renderSteps,
  type Diagnostic,
} from '../helpers/diagnostics';

/** The diagnostics of parsing `input` with recovery, the parser's default. */
function refusalOf(input: string): Diagnostic[] {
  return diagnosticsOf(new Parser(input, { errorRecovery: true }).parse());
}

/** The members of the one persona `input` declares; asserts no error. */
function personaMembers(input: string): readonly AST.PersonaMember[] {
  const { program } = cleanParse(input);
  return asKind(
    present(program.statements[0], 'a statement'),
    'PersonaDeclaration'
  ).body.members;
}

/** The initializer of property `name` of that persona. */
function initializerOf(input: string, name: string): AST.Expression {
  const property = personaMembers(input).find(
    (member) =>
      member.kind === 'PropertyDeclaration' && member.name.name === name
  );
  return present(
    asKind(present(property, `property ${name}`), 'PropertyDeclaration')
      .initializer,
    `the value of ${name}`
  );
}

/** The value of the single constraint of that persona, rendered. */
function constraintOf(input: string): string {
  const block = asKind(
    present(personaMembers(input)[0], 'the constraint block'),
    'ConstraintBlock'
  );
  const item = asKind(
    present(block.items[0], 'the constraint'),
    'ExprConstraint'
  );
  return `${item.field.name} ${item.op} ${renderExpression(item.value)}`;
}

const e = (code: string, at: string, message: string): Diagnostic => ({
  code,
  at,
  message,
});

describe('Parser Error Recovery', () => {
  describe('Malformed Declarations', () => {
    it('should recover from missing persona name', () => {
      expect(refusalOf(`persona { intent: "test" }`)).toEqual([
        e('E_PARSE_001', '1:9', 'Expected identifier at 1:9'),
      ]);
    });

    it('should recover from missing opening brace', () => {
      expect(refusalOf(`persona Test intent: "test" }`)).toEqual([
        e('E_PARSE_001', '1:14', 'Expected "{" to start persona body at 1:14'),
      ]);
    });

    it('should recover from missing closing brace', () => {
      expect(refusalOf(`persona Test { intent: "test"`)).toEqual([
        e('E_PARSE_002', '1:24', 'Expected "}" to end persona body at 1:24'),
      ]);
    });

    it('should recover from invalid property syntax', () => {
      // The bare `intent` is reported at the name (it has no value), and the
      // stray string after it is reported where it stands.
      expect(refusalOf(`persona Test { intent "test" }`)).toEqual([
        e('E_PARSE_003', '1:16', 'Property "intent" has no value at 1:16'),
        e('E_PARSE_001', '1:23', 'Expected property name at 1:23'),
      ]);
    });

    it('should recover from incomplete team declaration', () => {
      expect(refusalOf(`team CodeReview { members: [`)).toEqual([
        e('E_PARSE_002', '1:28', 'Expected "]" after members list at 1:28'),
      ]);
    });

    it('accepts a workflow with no steps, keeping its input', () => {
      const { program } = cleanParse(`workflow Analysis { input: String }`);
      const workflow = asKind(
        present(program.statements[0], 'a statement'),
        'WorkflowDeclaration'
      );
      expect(workflow.body.members.map((member) => member.kind)).toEqual([
        'WorkflowInputDeclaration',
      ]);
    });
  });

  describe('Invalid Tokens', () => {
    it('refuses a comma between persona properties, at the comma', () => {
      expect(
        refusalOf(`persona Test { intent: "test", tone: formal }`)
      ).toEqual([e('E_PARSE_001', '1:30', 'Expected property name at 1:30')]);
    });

    it('refuses `$` outside a template, once per character, at its column', () => {
      // `$` is not an identifier character (LANGUAGE.md:
      // Identifier ::= [a-zA-Z_][a-zA-Z0-9_]*); the lexer used to accept it.
      expect(refusalOf(`persona Test { intent: "test", $$$ }`)).toEqual([
        e('E_PARSE_003', '1:32', "Unexpected character: '$'"),
        e('E_PARSE_003', '1:33', "Unexpected character: '$'"),
        e('E_PARSE_003', '1:34', "Unexpected character: '$'"),
      ]);
    });

    it('should handle unclosed strings: the lexer refuses', () => {
      const result = new Parser(`persona Test { intent: "unclosed }`).parse();

      expect(result.ok).toBe(false);
      expect(diagnosticsOf(result)).toEqual([
        e('E_PARSE_005', '1:24', 'Unterminated string literal'),
      ]);
    });

    it('should handle unclosed template literals', () => {
      // The substitution is refused where it stops, in its own words
      // (ADR-042 D7), not as a body that never closed.
      expect(refusalOf('persona Test { intent: `template ${expr')).toEqual([
        e(
          'E_PARSE_001',
          '1:36',
          'Expected `}` to close the template substitution: `${…}` holds one name at 1:36'
        ),
      ]);
    });

    it('refuses an unclosed template literal without interpolation in the lexer', () => {
      expect(refusalOf('persona Test { intent: `abc')).toEqual([
        e('E_PARSE_003', '1:24', 'Unterminated template literal'),
      ]);
    });

    it('an invalid escape in a closed string is reported once, not as unterminated', () => {
      // Until 2026-10-18 the lexer reported E_PARSE_004 at the escape and then
      // E_PARSE_005 "Unterminated string literal" at 1:42, for a string that
      // is closed: it lost its place after the bad escape.
      // At the escape itself, and naming the form, not the characters
      // written after it (ADR-076 C6).
      expect(
        refusalOf(`persona Test { intent: "invalid \\x escape" }`)
      ).toEqual([
        e(
          'E_PARSE_004',
          '1:33',
          'Invalid hex escape sequence: \\x takes exactly two hexadecimal digits'
        ),
      ]);
    });
  });

  describe('Expression Parsing Errors', () => {
    it('should recover from incomplete binary expressions', () => {
      expect(
        refusalOf(`persona Test {
        constraints { max_tokens >= }
      }`)
      ).toEqual([
        e(
          'E_PARSE_001',
          '2:34',
          '`max_tokens >=` compares with nothing: write the bound after the operator, e.g. `max_tokens >= 1000` at 2:34'
        ),
      ]);
    });

    it('should recover from unbalanced parentheses', () => {
      expect(
        refusalOf(`persona Test {
        constraints { max_tokens >= (100 + 50 }
      }`)
      ).toEqual([e('E_PARSE_001', '2:47', 'Expected ")" at 2:47')]);
    });

    it('should recover from missing function arguments', () => {
      expect(
        refusalOf(`persona Test {
        fn process() -> String {
          return transform(
        }
      }`)
      ).toEqual([
        e('E_PARSE_001', '4:9', 'Expected a value before "}" at 4:9'),
      ]);
    });

    it('parses division by zero in a constraint; the parser does not evaluate it', () => {
      expect(
        constraintOf(`persona Test {
        constraints { response_time <= 1000 / 0 }
      }`)
      ).toBe('response_time <= (1000 / 0)');
    });
  });

  describe('Type Annotation Errors', () => {
    it('should recover from incomplete type annotations', () => {
      expect(
        refusalOf(`persona Test {
        data: Array<
      }`)
      ).toEqual([e('E_PARSE_001', '3:7', 'Expected identifier at 3:7')]);
    });

    it('should recover from invalid generic syntax', () => {
      expect(
        refusalOf(`persona Test {
        data: Map<String
      }`)
      ).toEqual([
        e(
          'E_PARSE_001',
          '3:7',
          'Expected ">" to close the type arguments at 3:7'
        ),
      ]);
    });

    it('should handle malformed union types', () => {
      expect(
        refusalOf(`persona Test {
        status: "active" | | "inactive"
      }`)
      ).toEqual([e('E_PARSE_001', '2:28', 'Unexpected token: PIPE at 2:28')]);
    });

    it('should handle malformed intersection types', () => {
      expect(
        refusalOf(`persona Test {
        data: Base & &
      }`)
      ).toEqual([e('E_PARSE_001', '2:22', 'Expected identifier at 2:22')]);
    });
  });

  describe('Workflow Expression Errors', () => {
    it('refuses a bracketed list as a step, at the bracket, naming the expression (ADR-076 D1)', () => {
      expect(
        refusalOf(`workflow Process {
        steps: [A, B] | [
      }`)
      ).toEqual([
        e(
          'E_PARSE_001',
          '2:16',
          '`steps` is an expression of steps, not a list at 2:16'
        ),
      ]);
    });

    it('should recover from incomplete sequence', () => {
      expect(
        refusalOf(`workflow Process {
        steps: A -> B ->
      }`)
      ).toEqual([e('E_PARSE_001', '3:7', 'Expected identifier at 3:7')]);
    });

    it('accepts a conditional without else', () => {
      const { program } = cleanParse(`workflow Process {
        steps: if (condition) then A
      }`);
      const workflow = asKind(
        present(program.statements[0], 'a statement'),
        'WorkflowDeclaration'
      );
      const steps = asKind(
        present(workflow.body.members[0], 'the steps'),
        'WorkflowStepsDeclaration'
      ).steps;
      expect(renderSteps(steps)).toBe('if condition then A');
    });

    it('refuses a block loop, at its misplaced bound (the count was dropped there)', () => {
      expect(
        refusalOf(`workflow Process {
        steps: loop 3 times {
          A -> B
      }`)
      ).toEqual([
        e(
          'E_PARSE_001',
          '2:23',
          '"3 times" puts the bound before the body: a loop is written loop <steps> times 3, and a { } block is not a step at 2:23'
        ),
        e('E_PARSE_002', '4:7', 'Expected "}" to end workflow body at 4:7'),
      ]);
    });
  });

  describe('Comment Edge Cases', () => {
    it('should handle unclosed block comments: the lexer refuses', () => {
      const result = new Parser(`/* This is unclosed
      persona Test { intent: "test" }`).parse();

      expect(result.ok).toBe(false);
      expect(diagnosticsOf(result)).toEqual([
        e('E_PARSE_003', '1:1', 'Unterminated block comment'),
      ]);
    });

    it('nests block comments: the persona after them is parsed', () => {
      const { program } = cleanParse(
        `/* outer /* inner */ still in outer */
      persona Test { intent: "test" }`,
        { preserveComments: true }
      );

      expect(program.statements.map((statement) => statement.kind)).toEqual([
        'PersonaDeclaration',
      ]);
      expect(program.comments).toHaveLength(1);
    });

    it('should preserve multiple comment types', () => {
      const { program } = cleanParse(
        `// Line comment
      /* Block comment */
      /// Doc comment
      persona Test { intent: "test" }`,
        { preserveComments: true }
      );

      expect(program.comments).toHaveLength(3);
    });
  });

  describe('Boundary Conditions', () => {
    it('should handle empty input', () => {
      expect(cleanParse('').program.statements).toEqual([]);
    });

    it('should handle whitespace-only input', () => {
      expect(cleanParse('   \n\t  \n  ').program.statements).toEqual([]);
    });

    it('should handle very long identifiers', () => {
      const longName = 'a'.repeat(1000);
      const { program } = cleanParse(`persona ${longName} { intent: "test" }`);

      expect(
        asKind(
          present(program.statements[0], 'a statement'),
          'PersonaDeclaration'
        ).id.name
      ).toBe(longName);
    });

    it('should handle deeply nested structures, down to the innermost value', () => {
      let input = 'persona Test { ';
      for (let i = 0; i < 100; i++) {
        input += `nested${i}: { `;
      }
      input += 'value: 42';
      for (let i = 0; i < 100; i++) {
        input += ' }';
      }
      input += ' }';

      let node = initializerOf(input, 'nested0');
      for (let depth = 1; depth < 100; depth++) {
        const object = asKind(node, 'ObjectExpression', `level ${depth}`);
        expect(object.properties).toHaveLength(1);
        node = asKind(
          present(object.properties[0], `level ${depth}`),
          'ObjectKeyValueProperty'
        ).value;
      }
      const innermost = asKind(
        node,
        'ObjectExpression',
        'the innermost object'
      );
      expect(
        asKind(
          present(innermost.properties[0], 'value'),
          'ObjectKeyValueProperty'
        ).value
      ).toMatchObject({ kind: 'NumberLiteral', value: 42 });
    });

    it('should handle maximum integer values', () => {
      const input = `persona Test {
        max_value: ${Number.MAX_SAFE_INTEGER}
        min_value: ${Number.MIN_SAFE_INTEGER}
      }`;

      expect(initializerOf(input, 'max_value')).toMatchObject({
        kind: 'NumberLiteral',
        value: Number.MAX_SAFE_INTEGER,
      });
      expect(renderExpression(initializerOf(input, 'min_value'))).toBe(
        `-${Number.MAX_SAFE_INTEGER}`
      );
    });

    it('reads Infinity and NaN as names, not as numbers', () => {
      // `${Number.POSITIVE_INFINITY}` interpolates the word `Infinity`: PCL has
      // no such literal. In a persona body a bare name with no `=` is a value
      // whatever its case (ADR-042 D3): `inf: Infinity` reads the name
      // `Infinity` — refused by the analyzer unless a constant declares it —
      // and `-Infinity` a negated name.
      const members = personaMembers(`persona Test {
        inf: ${Number.POSITIVE_INFINITY}
        neg_inf: ${Number.NEGATIVE_INFINITY}
        nan: ${Number.NaN}
      }`);

      expect(
        members.map((member) => {
          const property = asKind(member, 'PropertyDeclaration');
          return {
            name: property.name.name,
            type:
              property.type?.kind === 'TypeReference'
                ? property.type.typeName.parts.map((p) => p.name).join('.')
                : null,
            value: property.initializer
              ? renderExpression(property.initializer)
              : null,
          };
        })
      ).toEqual([
        { name: 'inf', type: null, value: 'Infinity' },
        { name: 'neg_inf', type: null, value: '-Infinity' },
        { name: 'nan', type: null, value: 'NaN' },
      ]);
    });
  });

  describe('Error Messages Quality', () => {
    it('should provide line and column information', () => {
      expect(refusalOf(`persona Test {\n  intent: \n}`)).toEqual([
        e('E_PARSE_001', '3:1', 'Expected a value before "}" at 3:1'),
      ]);
    });

    it('a property with no value is refused, at the property', () => {
      // `persona Test { intent }` parses to a property with neither a type
      // nor a value, and neither the parser nor the analyzer reports it. The
      // test this replaces asserted inside `if (errors.length > 0)`, so it
      // asserted nothing on exactly this input.
      expect(refusalOf(`persona Test { intent }`).map((d) => d.at)).toContain(
        '1:16'
      );
    });
  });

  describe('Multiple Errors', () => {
    it('should collect multiple errors in single pass, across declarations', () => {
      expect(
        refusalOf(`
      persona Test {
        intent
        skills {
        constraints { max_tokens >= }
      }

      team Missing {
        members: [
      `)
      ).toEqual([
        e('E_PARSE_003', '3:9', 'Property "intent" has no value at 3:9'),
        e('E_PARSE_001', '5:21', 'Unexpected token in skill block: { at 5:21'),
        e(
          'E_PARSE_002',
          '8:7',
          'Expected "}" to end persona body before "team Missing" at 8:7: the "{" at 2:20 is never closed'
        ),
        e('E_PARSE_002', '10:1', 'Expected "]" after members list at 10:1'),
      ]);
    });

    it('should not cascade errors on a trailing semicolon', () => {
      const { program } = cleanParse(`persona Test { intent: "test" };`);

      expect(program.statements.map((statement) => statement.kind)).toEqual([
        'PersonaDeclaration',
      ]);
    });
  });
});

describe('Parser Edge Cases', () => {
  describe('Escape Sequences', () => {
    it('should parse all valid escape sequences into their characters', () => {
      const input = String.raw`persona Test {
        str: "newline:\n tab:\t quote:\" backslash:\\ unicode:\u0041"
      }`;

      expect(initializerOf(input, 'str')).toMatchObject({
        kind: 'StringLiteral',
        value: 'newline:\n tab:\t quote:" backslash:\\ unicode:A',
      });
    });

    it('refuses r"…" raw strings once, at the `r`, without copying the text (ADR-076 D4)', () => {
      const result = new Parser(
        'persona Test { path: r"C:\\\\Users\\\\test" }'
      ).parse();

      expect(diagnosticsOf(result)).toEqual([
        e('E_PARSE_004', '1:22', 'PCL has no raw strings'),
      ]);
    });
  });

  describe('Number Formats', () => {
    it.each([
      ['hexadecimal', '0xFF', 255],
      ['binary', '0b1010', 10],
      ['octal', '0o755', 493],
      ['scientific', '1.23e10', 1.23e10],
      ['negative-exponent scientific', '4.56E-5', 4.56e-5],
    ])('should parse %s numbers', (_, literal, value) => {
      expect(
        initializerOf(`persona Test { n: ${literal} }`, 'n')
      ).toMatchObject({ kind: 'NumberLiteral', value, raw: literal });
    });

    it('should parse duration literals where a duration is read', () => {
      const { program } = cleanParse(`workflow Test {
        timeout: 100ms
        retry: { count: 2, delay: 30s, maxDelay: 5m }
      }`);
      const workflow = asKind(
        present(program.statements[0], 'a statement'),
        'WorkflowDeclaration'
      );
      const timeout = asKind(
        present(workflow.body.members[0], 'timeout'),
        'WorkflowTimeoutDeclaration'
      );
      const retry = asKind(
        present(workflow.body.members[1], 'retry'),
        'WorkflowRetryDeclaration'
      );

      expect(timeout.duration).toMatchObject({ value: 100, unit: 'ms' });
      expect(retry.config).toMatchObject({
        delay: { value: 30, unit: 's' },
        maxDelay: { value: 5, unit: 'm' },
      });
    });

    it('a duration written as a property value is not split into two properties', () => {
      // Until 2026-10-18 `b: 100ms` parsed as `b: 100` followed by a property `ms` with
      // no value, and nothing reports it: the unit is silently dropped.
      const names = personaMembers(`persona Test {
        b: 100ms
      }`).map((member) =>
        member.kind === 'PropertyDeclaration' ? member.name.name : member.kind
      );

      expect(names).toEqual(['b']);
    });
  });

  describe('Unicode Support', () => {
    it('refuses non-ASCII identifiers in the lexer', () => {
      const result = new Parser(`persona Тест { intent: "test" }`).parse();

      expect(result.ok).toBe(false);
    });

    it('an unexpected character is named at its own column', () => {
      // Until 2026-10-18 the lexer named the character *after* the offending one:
      // `T€st` reports 's' at 1:10, and `Тест` ends with "Unexpected
      // character: ' '" — a space.
      expect(refusalOf(`persona T€st { intent: "test" }`)).toEqual([
        e('E_PARSE_003', '1:10', "Unexpected character: '€'"),
      ]);
    });

    it('should support emoji in strings', () => {
      expect(
        initializerOf(`persona Test { status: "✅ Ready 🚀" }`, 'status')
      ).toMatchObject({ kind: 'StringLiteral', value: '✅ Ready 🚀' });
    });

    it('should handle RTL text', () => {
      expect(
        initializerOf(`persona Test { arabic: "مرحبا" }`, 'arabic')
      ).toMatchObject({ kind: 'StringLiteral', value: 'مرحبا' });
    });
  });

  describe('Operator Precedence', () => {
    it('should respect arithmetic precedence', () => {
      expect(
        constraintOf(`persona Test {
        constraints { value <= 2 + 3 * 4 }
      }`)
      ).toBe('value <= (2 + (3 * 4))');
    });

    it('refuses a constraint that is not field-op-value', () => {
      expect(
        refusalOf(`persona Test {
        constraints { (a || b) && c }
      }`)
      ).toEqual([
        e(
          'E_PARSE_001',
          '2:23',
          'Unexpected token in constraint block: ( at 2:23'
        ),
      ]);
    });

    it('should handle power operator', () => {
      expect(
        constraintOf(`persona Test {
        constraints { value <= 2 ** 10 }
      }`)
      ).toBe('value <= (2 ** 10)');
    });

    it('refuses the spaceship operator', () => {
      expect(
        refusalOf(`persona Test {
        constraints { version <=> "1.0.0" }
      }`)
      ).toEqual([
        e(
          'E_PARSE_001',
          '2:31',
          'Expected a comparison operator: ==, !=, <, <=, >, >=, in or matches at 2:31'
        ),
      ]);
    });
  });
});
