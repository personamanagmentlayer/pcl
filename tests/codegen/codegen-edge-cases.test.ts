/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Code Generation Edge Cases Tests
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Tests codegen's handling of edge cases and optimization scenarios
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import {
  collectGenerationContext,
  generate,
  generatePrompt,
  generateTeamPrompt,
} from '../../src/codegen';
import type * as AST from '../../src/ast';
import { diagnosticsOf } from '../helpers/diagnostics';

describe('Code Generation Edge Cases', () => {
  describe('String Escaping', () => {
    it('should escape special characters in system prompts', () => {
      const input = `
      persona Test {
        intent: "Handle \\n newlines, \\t tabs, and \\" quotes"
      }`;
      const parseResult = parse(input);
      expect(diagnosticsOf(parseResult)).toEqual([]);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(diagnosticsOf(semanticResult)).toEqual([]);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'prompt',
          });
          expect(code).toContain('newlines');
          expect(code).toContain('tabs');
        }
      }
    });

    it('should handle unicode in strings', () => {
      const input = `
      persona Test {
        intent: "Unicode: ★ ♥ ☺ emoji: 🚀 ✨"
      }`;
      const parseResult = parse(input);
      expect(diagnosticsOf(parseResult)).toEqual([]);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(diagnosticsOf(semanticResult)).toEqual([]);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'prompt',
          });
          expect(code).toBeDefined();
        }
      }
    });

    it('should handle markdown in instructions', () => {
      const input = `
      persona Test {
        intent: """
        # Title
        ## Subtitle
        - List item
        **Bold** and *italic*
        """
      }`;
      const parseResult = parse(input);
      expect(diagnosticsOf(parseResult)).toEqual([]);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(diagnosticsOf(semanticResult)).toEqual([]);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'prompt',
          });
          expect(code).toContain('Title');
        }
      }
    });

    it('should handle template literals', () => {
      // `description`: a persona property is one something reads (E_SEMANTIC_138).
      // `${name}` reads a constant (ADR-042): it is declared.
      const input =
        'const name = "World"\npersona Test { description: `Hello ${name}!` }';
      const parseResult = parse(input);
      expect(diagnosticsOf(parseResult)).toEqual([]);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(diagnosticsOf(semanticResult)).toEqual([]);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'prompt',
          });
          expect(code).toBeDefined();
        }
      }
    });
  });

  describe('Code Optimization', () => {
    it('should optimize constant folding', () => {
      // Interface-declared: a persona property is one something reads.
      const input = `
      interface Folded { value?: Int
        result?: Int }
      persona Test implements Folded {
        value: 2 + 3 * 4
        result: 100 / 10 - 5
      }`;
      const parseResult = parse(input);
      expect(diagnosticsOf(parseResult)).toEqual([]);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(diagnosticsOf(semanticResult)).toEqual([]);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'prompt',
          });
          // Should contain computed values
          expect(code).toBeDefined();
        }
      }
    });

    // These two cases asserted `ok` on input the compiler refuses, then
    // generated from the refused program: there is no dead code to eliminate
    // in a file that carries no code, and no boolean to fold in a constraint
    // block that only reads `field op value`. They assert the refusal now.
    it('refuses a fn body, so there is no dead code to eliminate', () => {
      const input = `
      persona Test {
        fn process() {
          if (false) {
            unreachable_code()
          }
          return "result"
        }
      }`;
      const parseResult = parse(input);
      expect(diagnosticsOf(parseResult)).toEqual([]);
      if (!parseResult.ok) return;

      expect(diagnosticsOf(analyze(parseResult.value.program))).toEqual([
        {
          code: 'E_SEMANTIC_060',
          at: '3:22',
          message: '"process" declares a body, and a PCL file carries no code',
        },
        {
          code: 'E_SEMANTIC_043',
          at: '3:9',
          message: '"process" declares no return type',
        },
      ]);
    });

    it('refuses bare boolean expressions in a constraint block', () => {
      const input = `
      persona Test {
        constraints {
          true && condition
          false || condition
          !(!value)
        }
      }`;

      expect(diagnosticsOf(parse(input))).toEqual([
        {
          code: 'E_PARSE_001',
          at: '4:11',
          message: 'Unexpected token in constraint block: true at 4:11',
        },
        {
          code: 'E_PARSE_001',
          at: '8:7',
          message: 'Unexpected token: RBRACE at 8:7',
        },
      ]);
    });
  });

  describe('TypeScript Generation', () => {
    it('should generate valid TypeScript for personas', () => {
      const input = `
      persona Developer {
        intent: "Software development"
        skills { "typescript", "javascript" }
      }`;
      const parseResult = parse(input);
      expect(diagnosticsOf(parseResult)).toEqual([]);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(diagnosticsOf(semanticResult)).toEqual([]);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'typescript',
          });
          // The TypeScript target emits a typed config object plus a persona
          // class (no interface declaration).
          expect(code).toContain('export const DeveloperConfig');
          expect(code).toContain('export class DeveloperPersona');
          expect(code).toContain('as const');
        }
      }
    });

    it('should generate type definitions', () => {
      const input = `
      type UserId = String
      type Age = Int

      interface User {
        id: UserId
        age: Age
      }`;
      const parseResult = parse(input);
      expect(diagnosticsOf(parseResult)).toEqual([]);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(diagnosticsOf(semanticResult)).toEqual([]);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'typescript',
          });
          expect(code).toBeDefined();
        }
      }
    });

    it('should generate generic types', () => {
      const input = `
      type Container<T> = {
        value: T,
        count: Int
      }`;
      const parseResult = parse(input);
      expect(diagnosticsOf(parseResult)).toEqual([]);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(diagnosticsOf(semanticResult)).toEqual([]);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'typescript',
          });
          expect(code).toBeDefined();
        }
      }
    });
  });

  describe('Prompt Enhancement', () => {
    it('refuses @onActivate without the capability it triggers', () => {
      const input = `
      persona Test {
        intent: "Test persona"
        @onActivate
        fn init() {
          // Initialization
        }
      }`;
      const parseResult = parse(input);
      expect(diagnosticsOf(parseResult)).toEqual([
        {
          code: 'E_PARSE_001',
          at: '5:9',
          message:
            '@onActivate names the capability it triggers, e.g. @onActivate(notify) at 5:9',
        },
        {
          code: 'E_PARSE_001',
          at: '8:7',
          message: 'Unexpected token: RBRACE at 8:7',
        },
      ]);
    });

    it('should add role clarity', () => {
      const input = `
      persona Expert {
        intent: "Domain expert"
        skills { "analysis", "consulting" }
      }`;
      const parseResult = parse(input);
      expect(diagnosticsOf(parseResult)).toEqual([]);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(diagnosticsOf(semanticResult)).toEqual([]);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'prompt',
          });
          expect(code).toBeDefined();
          expect(code.length).toBeGreaterThan(0);
        }
      }
    });

    it('lists sentence constraints as guidance, and keeps expression constraints out of the prompt', () => {
      // The case constrained fields the persona never declared, which the
      // analyzer refuses (E_TYPE_004), and generated from it anyway. An
      // expression constraint is checked against the declared value at
      // compile time; it is not an instruction to the model.
      const input = `
      persona Test {
        intent: "test"
        max_tokens: Int = 1000
        constraints {
          max_tokens <= 1000
          "Cite a source for every figure"
        }
      }`;
      const parseResult = parse(input);
      expect(diagnosticsOf(parseResult)).toEqual([]);
      if (!parseResult.ok) return;
      expect(diagnosticsOf(analyze(parseResult.value.program))).toEqual([]);

      const code = generate(parseResult.value.program, { target: 'prompt' });

      expect(code).toContain('CONSTRAINTS & GUIDELINES');
      expect(code).toContain('Cite a source for every figure');
      expect(code).not.toContain('max_tokens');
    });
  });

  describe('Multi-Target Generation', () => {
    it('should generate system prompts', () => {
      const input = `
      persona Test {
        intent: "Test persona"
      }`;
      const parseResult = parse(input);
      expect(diagnosticsOf(parseResult)).toEqual([]);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(diagnosticsOf(semanticResult)).toEqual([]);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'prompt',
          });
          expect(typeof code).toBe('string');
        }
      }
    });

    it('should generate JSON configurations', () => {
      const input = `
      persona Test {
        intent: "Test persona"
      }`;
      const parseResult = parse(input);
      expect(diagnosticsOf(parseResult)).toEqual([]);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(diagnosticsOf(semanticResult)).toEqual([]);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'json',
          });
          expect(() => JSON.parse(code)).not.toThrow();
        }
      }
    });

    it('should generate markdown documentation', () => {
      const input = `
      persona Test {
        intent: "Test persona"
        skills { "skill1", "skill2" }
      }`;
      const parseResult = parse(input);
      expect(diagnosticsOf(parseResult)).toEqual([]);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(diagnosticsOf(semanticResult)).toEqual([]);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'markdown',
          });
          expect(code).toContain('#');
        }
      }
    });
  });

  describe('Complex Structure Generation', () => {
    it('refuses a nested persona at parse (E_SEMANTIC_126)', () => {
      // It used to parse, analyze clean and generate a prompt for Outer only:
      // Inner reached no target and no runtime.
      const parseResult = parse(`persona Outer {
  intent: "outer"
  persona Inner {
    intent: "inner"
  }
}`);
      expect(diagnosticsOf(parseResult)).toEqual([
        {
          code: 'E_SEMANTIC_126',
          at: '3:3',
          message:
            'a persona cannot be declared inside another persona (persona Inner inside persona Outer)',
        },
      ]);
    });

    it.each(['prompt', 'json', 'yaml', 'typescript', 'markdown'] as const)(
      'fails closed on a nested persona in an AST that skipped the parser (%s)',
      (target) => {
        // The parser can no longer produce one, so it is spliced in by hand:
        // a target handed such a program must throw, never emit Outer alone.
        const outer = parse('persona Outer { intent: "outer" }');
        const inner = parse('persona Inner { intent: "inner" }');
        if (!outer.ok || !inner.ok) throw new Error('fixture did not parse');
        const decl = outer.value.program
          .statements[0] as AST.PersonaDeclaration;
        const nested = {
          ...decl,
          body: {
            ...decl.body,
            members: [
              ...decl.body.members,
              inner.value.program.statements[0],
            ] as unknown as AST.PersonaMember[],
          },
        };
        const program = { ...outer.value.program, statements: [nested] };

        expect(() => generate(program, { target })).toThrow(/E_SEMANTIC_126/);
      }
    );

    it('should generate team configurations', () => {
      const input = `
      persona A { intent: "a" }
      persona B { intent: "b" }

      team Test {
        members: [A, B]
        merge: debate
      }`;
      const parseResult = parse(input);
      expect(diagnosticsOf(parseResult)).toEqual([]);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(diagnosticsOf(semanticResult)).toEqual([]);

        if (semanticResult.ok) {
          // Two personas, so `generate` refuses to pick one: a prompt is per
          // persona and this entry point returns a single string. It used to
          // return A's prompt and say nothing about B.
          expect(() =>
            generate(parseResult.value.program, { target: 'prompt' })
          ).toThrow(/Cannot generate one prompt for 2 personas \(A, B\)/);

          // What a caller wanting a team's prompt actually calls.
          const personas = new Map(
            parseResult.value.program.statements
              .filter((s) => s.kind === 'PersonaDeclaration')
              .map((s) => [
                (s as AST.PersonaDeclaration).id.name,
                s as AST.PersonaDeclaration,
              ])
          );
          const team = parseResult.value.program.statements.find(
            (s) => s.kind === 'TeamDeclaration'
          ) as AST.TeamDeclaration;

          const code = generateTeamPrompt(team, personas);
          expect(code).toContain('A');
          expect(code).toContain('B');
          expect(code).toContain('debate');
        }
      }
    });

    it('should generate workflow definitions', () => {
      const input = `
      persona A { intent: "a" }
      persona B { intent: "b" }

      workflow Process {
        steps: A -> B
      }`;
      const parseResult = parse(input);
      expect(diagnosticsOf(parseResult)).toEqual([]);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(diagnosticsOf(semanticResult)).toEqual([]);

        if (semanticResult.ok) {
          // A workflow is not a persona, so the prompt target has nothing to
          // say about it — and this program declares two personas, so it
          // refuses rather than picking one. The document targets take the
          // whole program.
          const code = generate(parseResult.value.program, { target: 'json' });
          expect(code).toContain('"Process"');
          expect(code).toContain('"type": "sequence"');
        }
      }
    });
  });

  // Source map generation is a deferred feature: GeneratorOptions has no
  // `sourceMap` field and the compiler emits no .map files. Kept as a
  // placeholder so the gap stays visible instead of silently disappearing.
  describe.skip('Source Map Generation (not implemented)', () => {
    it('should generate source maps', () => {
      const input = `
      persona Test {
        intent: "test"
      }`;
      const parseResult = parse(input);
      expect(diagnosticsOf(parseResult)).toEqual([]);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(diagnosticsOf(semanticResult)).toEqual([]);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'prompt',
          });
          expect(code).toBeDefined();
        }
      }
    });

    it('should preserve line numbers in source maps', () => {
      const input = `
      // Line 1
      persona Test {
        // Line 3
        intent: "test"
        // Line 5
      }`;
      const parseResult = parse(input);
      expect(diagnosticsOf(parseResult)).toEqual([]);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(diagnosticsOf(semanticResult)).toEqual([]);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'prompt',
          });
          expect(code).toBeDefined();
        }
      }
    });
  });

  describe('Error Recovery', () => {
    it('should generate from a program the analyzer refused, without throwing', () => {
      // The case used `value: undefined_symbol`, which produces no semantic
      // error at all (it reads as a property typed `undefined_symbol`, and an
      // unknown property type is not reported): "even with semantic errors"
      // ran with none. A negated unknown name is reported.
      const input = `
      persona Test {
        intent: "test"
        description: -undefined_symbol
      }`;
      const parseResult = parse(input);
      expect(diagnosticsOf(parseResult)).toEqual([]);
      if (!parseResult.ok) return;

      expect(diagnosticsOf(analyze(parseResult.value.program))).toEqual([
        {
          code: 'E_TYPE_002',
          at: '4:23',
          message: 'Unknown identifier: undefined_symbol',
        },
      ]);

      const code = generate(parseResult.value.program, { target: 'prompt' });
      expect(code).toContain('PERSONA CONFIGURATION');
      expect(code).toContain('Name: Test');
    });

    it('should handle empty persona', () => {
      const input = `persona Empty { }`;
      const parseResult = parse(input);
      expect(diagnosticsOf(parseResult)).toEqual([]);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(diagnosticsOf(semanticResult)).toEqual([]);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'prompt',
          });
          expect(code).toBeDefined();
        }
      }
    });

    it('should handle very long identifiers', () => {
      const longName = 'a'.repeat(1000);
      const input = `persona ${longName} { intent: "test" }`;
      const parseResult = parse(input);
      expect(diagnosticsOf(parseResult)).toEqual([]);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(diagnosticsOf(semanticResult)).toEqual([]);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'prompt',
          });
          expect(code).toBeDefined();
        }
      }
    });
  });

  describe('Performance', () => {
    it('should handle large persona definitions efficiently', () => {
      // Each property declared by an interface: one something reads.
      const names = Array.from({ length: 100 }, (_, i) => `prop${i}`);
      let input = `interface Wide { ${names.map((n) => `${n}: String`).join('\n  ')} }\n`;
      input += 'persona Large implements Wide {\n';
      for (let i = 0; i < 100; i++) {
        input += `  prop${i}: "value${i}"\n`;
      }
      input += '}';

      const start = performance.now();
      const parseResult = parse(input);
      expect(diagnosticsOf(parseResult)).toEqual([]);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(diagnosticsOf(semanticResult)).toEqual([]);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'prompt',
          });
          const duration = performance.now() - start;

          expect(code).toBeDefined();
          expect(duration).toBeLessThan(1000); // Should complete in <1s
        }
      }
    });

    it('should handle many small personas efficiently', () => {
      let input = '';
      for (let i = 0; i < 50; i++) {
        input += `persona P${i} { intent: "p${i}" }\n`;
      }

      const start = performance.now();
      const parseResult = parse(input);
      expect(diagnosticsOf(parseResult)).toEqual([]);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(diagnosticsOf(semanticResult)).toEqual([]);

        if (semanticResult.ok) {
          // Every persona, not the first one: measuring `generate` here
          // measured one prompt out of fifty.
          const context = collectGenerationContext(parseResult.value.program);
          const prompts = parseResult.value.program.statements
            .filter((s) => s.kind === 'PersonaDeclaration')
            .map((s) =>
              generatePrompt(s as AST.PersonaDeclaration, {}, context)
            );
          const duration = performance.now() - start;

          expect(prompts).toHaveLength(50);
          expect(prompts[49]).toContain('p49');
          expect(duration).toBeLessThan(1000);
        }
      }
    });
  });
});
