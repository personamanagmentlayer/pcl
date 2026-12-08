/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Parser Complex Structures Tests
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Tests parser's ability to handle complex nested and combined structures
 */

import { Parser } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { diagnosticsOf } from '../helpers/diagnostics';

describe('Parser Complex Structures', () => {
  describe('Nested Personas', () => {
    it('refuses a persona declared inside another (E_SEMANTIC_126)', () => {
      // Parsed, kept and read by nothing before ADR-039: Inner reached no
      // runtime and no target. It is parsed whole for recovery, then dropped.
      const input = `
      persona Outer {
        intent: "outer persona"

        persona Inner {
          intent: "inner persona"
          skills { "data-analysis" }
        }
      }`;
      const result = new Parser(input).parse();

      expect(diagnosticsOf(result)).toEqual([
        {
          code: 'E_SEMANTIC_126',
          at: '5:9',
          message:
            'a persona cannot be declared inside another persona (persona Inner inside persona Outer)',
        },
      ]);
      if (result.ok) {
        const [outer] = result.value.program.statements as any[];
        expect(outer.body.members.map((m: any) => m.kind)).toEqual([
          'PropertyDeclaration',
        ]);
      }
    });

    it('refuses each level of nesting, naming its own outer persona', () => {
      const input = `
      persona Level1 {
        intent: "level 1"
        persona Level2 {
          intent: "level 2"
          persona Level3 {
            intent: "level 3"
          }
        }
      }`;
      const result = new Parser(input).parse();

      expect(diagnosticsOf(result)).toEqual([
        {
          code: 'E_SEMANTIC_126',
          at: '6:11',
          message:
            'a persona cannot be declared inside another persona (persona Level3 inside persona Level2)',
        },
        {
          code: 'E_SEMANTIC_126',
          at: '4:9',
          message:
            'a persona cannot be declared inside another persona (persona Level2 inside persona Level1)',
        },
      ]);
    });
  });

  describe('Complex Type Annotations', () => {
    it('should parse nested generic types', () => {
      const input = `
      persona Test {
        data: Map<String, Array<Map<String, Int>>>
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([]);
    });

    it('should parse complex union types', () => {
      const input = `
      persona Test {
        status: "active" | "inactive" | "pending" | null
        data: String | Int | Float | Bool | Array<String>
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([]);
    });

    it('should parse complex intersection types', () => {
      const input = `
      persona Test {
        mixed: Base & Mixin1 & Mixin2
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([]);
    });

    it('refuses a generic function type', () => {
      const input = `
      persona Test {
        transform: <T>(input: T) -> Array<T>
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([
        {
          code: 'E_PARSE_001',
          at: '3:20',
          message: 'Unexpected token: LT at 3:20',
        },
      ]);
    });

    // Conditional, mapped and template literal types are not PCL types: the
    // analyzer resolved every one to `Any`, so they read as precise and
    // checked nothing. These tests used to assert `result.ok`, which parse()
    // returns whatever it found. They now assert the refusal
    // (tests/parser/type-operators-refused.test.ts holds the spans).
    it.each([
      [
        'conditional',
        'type ExtractValue<T> = T extends { value: String } ? T : Never',
      ],
      ['mapped', 'type Copy = { [K in Keys]: String }'],
      ['template literal', 'type EventName = `on${String}`'],
    ])('refuses %s types (E_PARSE_003)', (_, input) => {
      const result = new Parser(input).parse();
      if (!result.ok) throw new Error('parse() is expected to return Ok');
      expect(result.value.errors.map((e) => e.code)).toEqual(['E_PARSE_003']);
    });
  });

  describe('Complex Expressions', () => {
    it('should parse nested object literals', () => {
      const input = `
      persona Test {
        config: {
          server: {
            host: "localhost",
            port: 8080,
            ssl: {
              enabled: true,
              cert: "./cert.pem"
            }
          }
        }
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([]);
    });

    it('should parse complex array expressions', () => {
      const input = `
      persona Test {
        data: [
          [1, 2, 3],
          [4, 5, 6],
          [7, 8, 9]
        ]
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([]);
    });

    it('refuses a type keyword called as a function (String(x))', () => {
      const input = `
      persona Test {
        result: transform(
          filter(
            map(data, (x) => x * 2),
            (x) => x > 10
          ),
          (x) => String(x)
        )
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([
        {
          code: 'E_PARSE_001',
          at: '8:18',
          message: 'Unexpected token: KEYWORD at 8:18',
        },
      ]);
    });

    it('refuses a parenthesised ternary at the parenthesis', () => {
      const input = `
      persona Test {
        value: condition1 ? (
          condition2 ? value1 : value2
        ) : (
          condition3 ? value3 : value4
        )
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([
        {
          code: 'E_PARSE_001',
          at: '4:24',
          message: 'Expected ")" at 4:24',
        },
      ]);
    });

    it('a parenthesised ternary reaches the analyzer and is refused there (E_SEMANTIC_063)', () => {
      // ADR-025 D2: a ternary is refused by the analyzer, "pas lexical", so
      // the diagnostic carries the construct's exact span. `v: a ? b : c` is;
      // `v: (a ? b : c)` stops at the parser with "Expected ")"" instead.
      const parsed = new Parser(`persona T {
  description: (a ? b : c)
}`).parse();
      expect(diagnosticsOf(parsed)).toEqual([]);
      if (!parsed.ok) return;

      expect(
        diagnosticsOf(analyze(parsed.value.program)).map((error) => error.code)
      ).toEqual(['E_SEMANTIC_063']);
    });
  });

  describe('Complex Workflow Expressions', () => {
    it('should parse deeply nested workflow operators', () => {
      const input = `
      workflow Complex {
        steps: (A -> B -> C) | (D -> E -> F) | (G -> H -> I)
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([]);
    });

    it('refuses a bracketed list among the workflow operators', () => {
      const input = `
      workflow AllOperators {
        steps: A -> B ~> C <-> D >>> [E, F] :: [G, H]
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([
        {
          code: 'E_PARSE_001',
          at: '3:38',
          message: 'Expected identifier at 3:38',
        },
      ]);
    });

    it('should parse workflow with nested conditionals', () => {
      const input = `
      workflow Nested {
        steps: if (x > 10) then (
          if (y < 5) then A else B
        ) else (
          if (z == 0) then C else D
        )
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([]);
    });

    it('refuses block loops nested in a workflow', () => {
      const input = `
      workflow NestedLoops {
        steps: loop 3 times {
          A -> loop 2 times {
            B -> C
          } -> D
        }
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([
        {
          code: 'E_PARSE_001',
          at: '3:29',
          message: 'Expected property name at 3:29',
        },
        {
          code: 'E_PARSE_001',
          at: '6:13',
          message: 'Unexpected token: ARROW at 6:13',
        },
        {
          code: 'E_PARSE_001',
          at: '8:7',
          message: 'Unexpected token: RBRACE at 8:7',
        },
      ]);
    });

    it('refuses a for-in block as a workflow step', () => {
      const input = `
      workflow ForLoop {
        steps: for item in items {
          Process -> Validate -> Store
        }
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([
        {
          code: 'E_PARSE_001',
          at: '3:25',
          message:
            'Unexpected identifier "item" in workflow body: expected a property with a value at 3:25',
        },
        {
          code: 'E_PARSE_001',
          at: '6:7',
          message: 'Unexpected token: RBRACE at 6:7',
        },
      ]);
    });

    it('refuses block loops with break and continue', () => {
      const input = `
      workflow LoopControl {
        steps: loop while condition {
          if (skip) then continue
          else if (done) then break
          else Process
        }
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([
        {
          code: 'E_PARSE_001',
          at: '3:37',
          message:
            'Unexpected identifier "condition" in workflow body: expected a property with a value at 3:37',
        },
        {
          code: 'E_PARSE_001',
          at: '4:21',
          message: 'Expected "{" at 4:21',
        },
        {
          code: 'E_PARSE_001',
          at: '5:26',
          message: 'Expected "{" at 5:26',
        },
        {
          code: 'E_PARSE_001',
          at: '8:7',
          message: 'Unexpected token: RBRACE at 8:7',
        },
      ]);
    });
  });

  describe('Complex Team Declarations', () => {
    it('refuses "2 of 3" as a quorum, among other team options', () => {
      const input = `
      team FullConfig {
        members: [Developer, Reviewer, Tester]
        primary: Developer
        merge: debate(rounds: 3, timeout: 30s, topic: "code-quality")
        quorum: 2 of 3
        conflict: [Developer, Reviewer, Tester]

        @onActivate
        fn init() {
          // Setup logic
        }
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([
        {
          code: 'E_PARSE_001',
          at: '6:19',
          message: 'Expected "/" in quorum expression at 6:19',
        },
        {
          code: 'E_PARSE_001',
          at: '13:7',
          message: 'Unexpected token: RBRACE at 13:7',
        },
      ]);
    });

    it('refuses a merge with a block body', () => {
      const input = `
      team Weighted {
        members: [A, B, C]
        merge: weighted {
          weights: [A: 0.5, B: 0.3, C: 0.2]
          timeout: 60s
        }
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([
        {
          code: 'E_PARSE_001',
          at: '4:25',
          message: 'Expected property name at 4:25',
        },
        {
          code: 'E_PARSE_001',
          at: '8:7',
          message: 'Unexpected token: RBRACE at 8:7',
        },
      ]);
    });

    it('refuses "spawn N of" members; spawn is NxPersona', () => {
      const input = `
      team Parallel {
        members: [spawn 5 of Worker, Coordinator]
        merge: parallel
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([
        {
          code: 'E_PARSE_001',
          at: '3:25',
          message: 'Expected "]" after members list at 3:25',
        },
      ]);
    });
  });

  describe('Decorators and Modifiers', () => {
    it('refuses decorator arguments written as name: value', () => {
      const input = `
      @cache(ttl: 3600)
      @validate
      @retry(attempts: 3)
      persona Test {
        intent: "test"
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([
        {
          code: 'E_PARSE_001',
          at: '2:17',
          message: 'Expected ")" at 2:17',
        },
      ]);
    });

    it('parses decorators with complex arguments, and the analyzer refuses them (E_SEMANTIC_124)', () => {
      const input = `
      @configure({
        timeout: 30s,
        retries: 3,
        fallback: DefaultPersona,
        options: {
          debug: true,
          verbose: 2
        }
      })
      persona Test {
        intent: "test"
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      // Parsed whole — the refusal carries the decorator's span — and refused
      // where it is analyzed: no target emitted it, no runtime read it.
      expect(diagnosticsOf(result)).toEqual([]);
      if (!result.ok) throw new Error('parse() is expected to return Ok');
      expect(diagnosticsOf(analyze(result.value.program))).toEqual([
        {
          code: 'E_SEMANTIC_124',
          at: '2:7',
          message:
            '`@configure` is not part of PCL: a declaration carries no annotations',
        },
      ]);
    });

    it('refuses readonly, which is not a modifier: it reads as a property with no value', () => {
      const input = `
      persona Test {
        pub static readonly data: String = "test"
        priv mut counter: Int = 0

        pub async fn process() -> String {
          return "result"
        }
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([
        {
          code: 'E_PARSE_003',
          at: '3:20',
          message: 'Property "readonly" has no value at 3:20',
        },
      ]);
    });

    it('priv, mut and static on a persona property are refused (E_SEMANTIC_106)', () => {
      // LANGUAGE.md "Modifiers": `priv` is refused, and so are `mut`,
      // `static`, `abstract`, `final` and `async` on any declaration but a
      // `fn`. On a persona property they analyzed clean until 2026-10-18.
      const parsed = new Parser(`persona Test {
  priv mut counter: Int = 0
  static data: String = "x"
}`).parse();
      expect(diagnosticsOf(parsed)).toEqual([]);
      if (!parsed.ok) return;

      expect(
        diagnosticsOf(analyze(parsed.value.program)).map(
          (error) => `${error.code}@${error.at}`
        )
      ).toEqual([
        'E_SEMANTIC_106@2:3',
        'E_SEMANTIC_106@2:8',
        'E_SEMANTIC_106@3:3',
        // Neither name is one a persona may declare, either.
        'E_SEMANTIC_138@2:12',
        'E_SEMANTIC_138@3:10',
      ]);
    });
  });

  describe('Constraint Expressions', () => {
    it('should parse complex constraint combinations', () => {
      const input = `
      persona Test {
        constraints {
          max_tokens >= 100 && max_tokens <= 1000
          temperature >= 0.0 && temperature <= 1.0
          (model == "gpt-4" || model == "claude") && version >= "1.0"
        }
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([]);
    });

    it('refuses a constraint on a function call', () => {
      const input = `
      persona Test {
        constraints {
          length(input) <= 1000
          contains(tags, "approved")
        }
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([
        {
          code: 'E_PARSE_001',
          at: '4:17',
          message:
            'Expected a comparison operator: ==, !=, <, <=, >, >=, in or matches at 4:17',
        },
        {
          code: 'E_PARSE_001',
          at: '7:7',
          message: 'Unexpected token: RBRACE at 7:7',
        },
      ]);
    });

    it('refuses a constraint on a member path', () => {
      const input = `
      persona Test {
        constraints {
          config.server.port > 1024
          user.permissions.includes("admin")
        }
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([
        {
          code: 'E_PARSE_001',
          at: '4:17',
          message:
            'Expected a comparison operator: ==, !=, <, <=, >, >=, in or matches at 4:17',
        },
        {
          code: 'E_PARSE_001',
          at: '7:7',
          message: 'Unexpected token: RBRACE at 7:7',
        },
      ]);
    });
  });

  describe('Skill Declarations', () => {
    it('should parse skill with basic fields', () => {
      const input = `
      skill DataAnalysis {
        items: ["pandas", "numpy", "scipy"]
        category: "Data Science"
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([]);
    });
  });

  describe('Import and Export Statements', () => {
    it('refuses namespace, default and type-only imports', () => {
      const input = `
      import { Developer, Tester } from "./personas"
      import * as Skills from "./skills"
      import DefaultPersona from "./default"
      import type { PersonaType } from "./types"`;
      const parser = new Parser(input);
      const result = parser.parse();

      // The parser reads every form, so that the analyzer refuses each one on
      // the form itself, with its own code (ADR-037 D1) — a syntax error on
      // `import type` named the wrong defect.
      expect(diagnosticsOf(result)).toEqual([]);
      if (!result.ok) return;
      const refused = diagnosticsOf(analyze(result.value.program)).filter(
        (diagnostic) => diagnostic.code === 'E_SEMANTIC_114'
      );
      expect(refused.map((diagnostic) => diagnostic.at)).toEqual([
        '3:14',
        '4:14',
        '5:21',
      ]);
      expect(refused[0]!.message).toContain("'import * as Skills'");
      expect(refused[1]!.message).toContain('no default export');
      expect(refused[2]!.message).toContain("'import type' has no meaning");
    });

    it('should parse export statements', () => {
      const input = `
      export persona Test { intent: "test" }
      export { Developer, Tester }
      export * from "./personas"
      export default MainPersona`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([]);
    });

    it('refuses a dotted module name', () => {
      const input = `
      module personas.coding {
        persona Developer { intent: "dev" }
        persona Tester { intent: "test" }
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([
        {
          code: 'E_PARSE_001',
          at: '2:22',
          message: 'Expected "{" at 2:22',
        },
        {
          code: 'E_PARSE_001',
          at: '5:7',
          message: 'Unexpected token: RBRACE at 5:7',
        },
      ]);
    });
  });

  describe('Pattern Matching', () => {
    it('refuses a match in a fn body at its array pattern', () => {
      const input = `
      persona Test {
        fn process(input: any) -> String {
          return match input {
            { type: "user", id } => "User: " + id
            { type: "admin", name } => "Admin: " + name
            [first, ...rest] => "Array: " + first
            _ => "Unknown"
          }
        }
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([
        {
          code: 'E_PARSE_001',
          at: '7:19',
          message: 'Expected "]" at 7:19',
        },
        {
          code: 'E_PARSE_001',
          at: '10:9',
          message: 'Unexpected token: RBRACE at 10:9',
        },
        {
          code: 'E_PARSE_001',
          at: '11:7',
          message: 'Unexpected token: RBRACE at 11:7',
        },
      ]);
    });

    it('should parse pattern with guards', () => {
      const input = `
      persona Test {
        fn categorize(n: Int) -> String {
          return match n {
            x if x < 0 => "negative"
            x if x == 0 => "zero"
            x if x > 0 && x <= 10 => "small"
            x if x > 10 => "large"
          }
        }
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([]);
    });
  });

  describe('Control Flow', () => {
    it('should parse complex if-else chains', () => {
      const input = `
      persona Test {
        fn process(x: Int) {
          if (x < 0) {
            return "negative"
          } else if (x == 0) {
            return "zero"
          } else if (x <= 10) {
            return "small"
          } else {
            return "large"
          }
        }
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([]);
    });

    it('should parse nested loops', () => {
      const input = `
      persona Test {
        fn process() {
          for i in range(10) {
            for j in range(10) {
              if (i == j) {
                continue
              }
              process(i, j)
            }
          }
        }
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([]);
    });

    it('refuses try-catch-finally inside a fn body', () => {
      const input = `
      persona Test {
        fn process() {
          try {
            risky_operation()
          } catch (e: Error) {
            log(e)
          } catch (e) {
            fallback()
          } finally {
            cleanup()
          }
        }
      }`;
      const parser = new Parser(input);
      const result = parser.parse();

      expect(diagnosticsOf(result)).toEqual([
        {
          code: 'E_PARSE_001',
          at: '9:13',
          message: 'Unexpected token: KEYWORD at 9:13',
        },
        {
          code: 'E_PARSE_001',
          at: '10:13',
          message: 'Unexpected token: KEYWORD at 10:13',
        },
        {
          code: 'E_PARSE_001',
          at: '13:9',
          message: 'Unexpected token: RBRACE at 13:9',
        },
        {
          code: 'E_PARSE_001',
          at: '14:7',
          message: 'Unexpected token: RBRACE at 14:7',
        },
      ]);
    });
  });
});
