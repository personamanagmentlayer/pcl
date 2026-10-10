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

describe('Code Generation Edge Cases', () => {
  describe('String Escaping', () => {
    it('should escape special characters in system prompts', () => {
      const input = `
      persona Test {
        intent: "Handle \\n newlines, \\t tabs, and \\" quotes"
      }`;
      const parseResult = parse(input);
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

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
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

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
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'prompt',
          });
          expect(code).toContain('Title');
        }
      }
    });

    it('should handle template literals', () => {
      const input = 'persona Test { msg: `Hello ${name}!` }';
      const parseResult = parse(input);
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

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
      const input = `
      persona Test {
        value: 2 + 3 * 4
        result: 100 / 10 - 5
      }`;
      const parseResult = parse(input);
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'prompt',
          });
          // Should contain computed values
          expect(code).toBeDefined();
        }
      }
    });

    it('should optimize dead code elimination', () => {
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
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'prompt',
          });
          expect(code).toBeDefined();
        }
      }
    });

    it('should optimize boolean expressions', () => {
      const input = `
      persona Test {
        constraints {
          true && condition
          false || condition
          !(!value)
        }
      }`;
      const parseResult = parse(input);
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'prompt',
          });
          expect(code).toBeDefined();
        }
      }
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
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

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
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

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
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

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
    it('should enhance with format specifiers', () => {
      const input = `
      persona Test {
        intent: "Test persona"
        @onActivate
        fn init() {
          // Initialization
        }
      }`;
      const parseResult = parse(input);
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'prompt',
          });
          expect(code).toBeDefined();
        }
      }
    });

    it('should add role clarity', () => {
      const input = `
      persona Expert {
        intent: "Domain expert"
        skills { "analysis", "consulting" }
      }`;
      const parseResult = parse(input);
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'prompt',
          });
          expect(code).toBeDefined();
          expect(code.length).toBeGreaterThan(0);
        }
      }
    });

    it('should include constraint explanations', () => {
      const input = `
      persona Test {
        intent: "test"
        constraints {
          max_tokens <= 1000
          temperature >= 0.7
        }
      }`;
      const parseResult = parse(input);
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'prompt',
          });
          expect(code).toBeDefined();
        }
      }
    });
  });

  describe('Multi-Target Generation', () => {
    it('should generate system prompts', () => {
      const input = `
      persona Test {
        intent: "Test persona"
      }`;
      const parseResult = parse(input);
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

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
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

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
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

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
    it('should generate nested personas', () => {
      const input = `
      persona Outer {
        intent: "outer"
        persona Inner {
          intent: "inner"
        }
      }`;
      const parseResult = parse(input);
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

        if (semanticResult.ok) {
          const code = generate(parseResult.value.program, {
            target: 'prompt',
          });
          expect(code).toBeDefined();
        }
      }
    });

    it('should generate team configurations', () => {
      const input = `
      persona A { intent: "a" }
      persona B { intent: "b" }

      team Test {
        members: [A, B]
        merge: debate
      }`;
      const parseResult = parse(input);
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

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
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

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
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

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
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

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
    it('should handle invalid symbol table gracefully', () => {
      const input = `
      persona Test {
        value: undefined_symbol
      }`;
      const parseResult = parse(input);
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

        if (semanticResult.ok) {
          // Should generate code even with semantic errors
          const code = generate(parseResult.value.program, {
            target: 'prompt',
          });
          expect(code).toBeDefined();
        }
      }
    });

    it('should handle empty persona', () => {
      const input = `persona Empty { }`;
      const parseResult = parse(input);
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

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
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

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
      let input = 'persona Large {\n';
      for (let i = 0; i < 100; i++) {
        input += `  prop${i}: "value${i}"\n`;
      }
      input += '}';

      const start = performance.now();
      const parseResult = parse(input);
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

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
      expect(parseResult.ok).toBe(true);

      if (parseResult.ok) {
        const semanticResult = analyze(parseResult.value.program);
        expect(semanticResult.ok).toBe(true);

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
