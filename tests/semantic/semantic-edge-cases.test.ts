/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Semantic Analysis Edge Cases Tests
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Tests semantic analyzer's handling of edge cases and complex scenarios.
 *
 * Every case here asserted `parseResult.ok` and `analyze(...).ok` — and
 * `analyze` never returns `Err`, so the cases asserted nothing about the
 * analysis at all. Eleven more asserted `expect(result.ok).toBeDefined()` under
 * "May have errors depending on implementation". Each now asserts the complete
 * report — parse errors, analysis errors, warnings — with code, position and
 * the first line of the message.
 *
 * Cases that once asserted a defect, before it was fixed, say in a comment
 * what the behaviour used to be.
 */

import { compileReport, type Diagnostic } from '../helpers/diagnostics';

const d = (code: string, at: string, message: string): Diagnostic => ({
  code,
  at,
  message,
});

/**
 * A persona property is one something reads (E_SEMANTIC_138). These cases use
 * a persona property as the vehicle for type inference, constraints and
 * expression checks, so the names they type are declared by an interface the
 * persona implements — optional members, so it asks for nothing and the
 * persona's own annotation is what gets checked. Appended after the source and
 * spelled on the persona's own line, so every reported line:column is the one
 * the case was written for.
 */
const FIELD_NAMES = [
  'str',
  'num',
  'bool',
  'numbers',
  'mixed',
  'config',
  'f',
  'result',
  'data',
  'map',
  'x',
  'y',
  'union',
  'assigned',
  'both',
  'extended',
  'base',
  'budget',
  'ratio',
  'outer',
  'value',
  'helper',
  'large',
  'overflow',
  'nan',
  'inf',
  'neg_inf',
  'nested',
];
const FIELDS = `\ninterface Fields { ${FIELD_NAMES.map((name) => `${name}?: String`).join('\n  ')} }`;

function reportOf(source: string): ReturnType<typeof compileReport> {
  return /persona (Test|P) \{/.test(source)
    ? compileReport(
        source.replace(
          /persona (Test|P) \{/g,
          'persona $1 implements Fields {'
        ) + FIELDS
      )
    : compileReport(source);
}

const clean = (warnings: Diagnostic[] = []) => ({
  parse: [],
  errors: [],
  warnings,
});

describe('Semantic Analysis Edge Cases', () => {
  describe('Type Inference', () => {
    it('accepts literal values', () => {
      expect(
        reportOf(`
      persona Test {
        str: "literal"
        num: 42
        bool: true
      }`)
      ).toEqual(clean());
    });

    it('accepts homogeneous and mixed arrays', () => {
      expect(
        reportOf(`
      persona Test {
        numbers: [1, 2, 3]
        mixed: [1, "two", true]
      }`)
      ).toEqual(clean());
    });

    it('accepts an object value', () => {
      expect(
        reportOf(`
      persona Test {
        config: {
          name: "test",
          count: 42,
          enabled: true
        }
      }`)
      ).toEqual(clean());
    });

    it('refuses fn bodies and fn without a return type', () => {
      expect(
        reportOf(`
      persona Test {
        fn getString() {
          return "hello"
        }

        fn getNumber() {
          return 42
        }
      }`)
      ).toEqual({
        parse: [],
        errors: [
          d(
            'E_SEMANTIC_060',
            '3:24',
            '"getString" declares a body, and a PCL file carries no code'
          ),
          d('E_SEMANTIC_043', '3:9', '"getString" declares no return type'),
          d(
            'E_SEMANTIC_060',
            '7:24',
            '"getNumber" declares a body, and a PCL file carries no code'
          ),
          d('E_SEMANTIC_043', '7:9', '"getNumber" declares no return type'),
        ],
        warnings: [],
      });
    });

    // ADR-025 D2: an arrow function is refused by the analyzer, at its exact
    // span. A bare `x => …` used to stop at the parser with E_PARSE_001, and a
    // parenthesised one after a colon was reported as a function *type*.
    it.each([
      [
        'a bare arrow function',
        'persona P {\n  intent: "x"\n  f: x => x * 2\n}',
      ],
      [
        'a parenthesised arrow function',
        'persona P {\n  intent: "x"\n  f: (x) => x * 2\n}',
      ],
    ])('refuses %s as a property value (E_SEMANTIC_063)', (_, source) => {
      expect(reportOf(source)).toEqual({
        parse: [],
        errors: [
          d(
            'E_SEMANTIC_063',
            '3:6',
            "'arrow function' is not part of PCL: a function is a computation, and a PCL file carries no code"
          ),
        ],
        warnings: [],
      });
    });

    it('refuses a conditional value (E_SEMANTIC_063)', () => {
      expect(
        reportOf(`
      persona Test {
        result: condition ? "yes" : "no"
      }`)
      ).toEqual({
        parse: [],
        errors: [
          d(
            'E_SEMANTIC_063',
            '3:17',
            "'a ? b : c' is not part of PCL: nothing evaluates a conditional value: a property is read as written, and the workflow evaluator does not apply one"
          ),
        ],
        warnings: [],
      });
    });

    it('accepts Array<String> as a property type', () => {
      expect(
        reportOf(`
      persona Test {
        data: Array<String> = ["a"]
      }`)
      ).toEqual(clean());
    });

    it('Map<String, Int> as a persona property type is resolved, and its value checked', () => {
      // A reserved word refused as E_TYPE_002 until ADR-072; a type now, so
      // the value is what is refused — at the value, not at the annotation.
      const errors = reportOf(`
      persona Test {
        map: Map<String, Int> = 1
      }`).errors;
      expect(errors).toContainEqual(
        d(
          'E_TYPE_003',
          '3:33',
          "'map' is declared Map<String, Int>, and its value is 1"
        )
      );
      expect(errors.map((e) => e.code)).not.toContain('E_TYPE_002');
    });
  });

  describe('Type Compatibility', () => {
    it('accepts Int to Float widening', () => {
      expect(
        reportOf(`
      persona Test {
        x: Int = 42
        y: Float = x
      }`)
      ).toEqual(clean());
    });

    it('Float to Int narrowing is refused', () => {
      // A typed property's initializer is never checked against its type:
      // `y: Int = x` with `x: Float`, `y: Int = 3.14` and `y: Int = "nope"`
      // all analyzed clean until 2026-10-18 (LANGUAGE.md "Field Assignments").
      expect(
        reportOf(`
      persona Test {
        x: Float = 3.14
        y: Int = x
      }`).errors.map((error) => `${error.code}@${error.at.split(':')[0]}`)
      ).toContain('E_TYPE_003@4');
    });

    it('accepts a value assigned to a union it belongs to', () => {
      expect(
        reportOf(`
      persona Test {
        union: String | Int = 1
        str: String = "test"
        assigned: String | Int = str
      }`)
      ).toEqual(clean());
    });

    it('accepts an object assigned to an intersection of interfaces', () => {
      expect(
        reportOf(`
      interface A { x: Int }
      interface B { y: String }
      persona Test {
        both: A & B = { x: 1, y: "test" }
      }`)
      ).toEqual(clean());
    });

    it('accepts structural subtyping for objects', () => {
      expect(
        reportOf(`
      interface Base {
        required: String
      }

      persona Test {
        extended: { required: String, extra: Int } = { required: "r", extra: 1 }
        base: Base = extended
      }`)
      ).toEqual(clean());
    });

    it('refuses function types: a function is not a PCL type', () => {
      expect(
        reportOf(`
      persona Test {
        specific: (x: String) -> Int
        general: (x: String | Int) -> Int
      }`).parse
      ).toEqual([
        d('E_PARSE_003', '3:19', 'A function type is not a PCL type at 3:19'),
        d('E_PARSE_003', '4:18', 'A function type is not a PCL type at 4:18'),
      ]);
    });

    it('refuses a function type returning a union', () => {
      expect(
        reportOf(`
      persona Test {
        general: () -> String | Int
        specific: () -> String
      }`).parse
      ).toEqual([
        d('E_PARSE_003', '3:18', 'A function type is not a PCL type at 3:18'),
        d('E_PARSE_003', '4:19', 'A function type is not a PCL type at 4:19'),
      ]);
    });
  });

  describe('Constraint Validation', () => {
    it('accepts numeric constraints on declared fields, warning they are not enforced', () => {
      expect(
        reportOf(`
      persona Test {
        budget: Int = 50 + 50
        ratio: Float = 0.25 + 0.25
        constraints {
          budget >= 100
          budget <= 1000
          ratio >= 0.0
          ratio <= 1.0
        }
      }`)
      ).toEqual(
        clean([
          d(
            'E_SEMANTIC_014',
            '6:11',
            "Constraint 'budget >= 100' cannot be verified at compile time and is not enforced at runtime"
          ),
          d(
            'E_SEMANTIC_014',
            '7:11',
            "Constraint 'budget <= 1000' cannot be verified at compile time and is not enforced at runtime"
          ),
          d(
            'E_SEMANTIC_014',
            '8:11',
            "Constraint 'ratio >= 0' cannot be verified at compile time and is not enforced at runtime"
          ),
          d(
            'E_SEMANTIC_014',
            '9:11',
            "Constraint 'ratio <= 1' cannot be verified at compile time and is not enforced at runtime"
          ),
        ])
      );
    });

    it('refuses constraints on fields the persona does not declare', () => {
      expect(
        reportOf(`
      persona Test {
        constraints {
          max_tokens >= 100
          max_tokens <= 1000
          temperature >= 0.0
          temperature <= 1.0
        }
      }`).errors
      ).toEqual([
        d(
          'E_TYPE_004',
          '4:11',
          'Constraint references unknown field: max_tokens'
        ),
        d(
          'E_TYPE_004',
          '5:11',
          'Constraint references unknown field: max_tokens'
        ),
        d(
          'E_TYPE_004',
          '6:11',
          'Constraint references unknown field: temperature'
        ),
        d(
          'E_TYPE_004',
          '7:11',
          'Constraint references unknown field: temperature'
        ),
      ]);
    });

    it('should detect contradictory constraints (E_SEMANTIC_015)', () => {
      expect(
        reportOf(`
      persona Test {
        budget: Int = 50 + 50
        constraints {
          budget > 100
          budget < 50
        }
      }`)
      ).toEqual(
        clean([
          d(
            'E_SEMANTIC_014',
            '5:11',
            "Constraint 'budget > 100' cannot be verified at compile time and is not enforced at runtime"
          ),
          d(
            'E_SEMANTIC_014',
            '6:11',
            "Constraint 'budget < 50' cannot be verified at compile time and is not enforced at runtime"
          ),
          d(
            'E_SEMANTIC_015',
            '6:11',
            "Contradictory constraints on 'budget': no value satisfies both 'budget > 100' and 'budget < 50'"
          ),
        ])
      );
    });

    it('accepts string constraints', () => {
      expect(
        reportOf(`
      persona Test {
        constraints {
          "model must be gpt-4 or claude"
          "temperature between 0 and 1"
        }
      }`)
      ).toEqual(clean());
    });

    it('refuses a constraint on a member path', () => {
      expect(
        reportOf(`
      persona Test {
        constraints {
          config.timeout > 0
          user.permissions.length > 0
        }
      }`).parse
      ).toEqual([
        d(
          'E_PARSE_001',
          '4:17',
          'Expected a comparison operator: ==, !=, <, <=, >, >=, in or matches at 4:17'
        ),
        d(
          'E_PARSE_001',
          '5:15',
          'Expected a comparison operator: ==, !=, <, <=, >, >=, in or matches at 5:15'
        ),
      ]);
    });

    it('refuses a constraint on a function call', () => {
      expect(
        reportOf(`
      persona Test {
        constraints {
          length(input) <= 1000
          contains(tags, "approved")
        }
      }`).parse
      ).toEqual([
        d(
          'E_PARSE_001',
          '4:17',
          'Expected a comparison operator: ==, !=, <, <=, >, >=, in or matches at 4:17'
        ),
        d(
          'E_PARSE_001',
          '5:19',
          'Expected a comparison operator: ==, !=, <, <=, >, >=, in or matches at 5:19'
        ),
      ]);
    });
  });

  describe('Symbol Resolution', () => {
    it('refuses typed locals in a fn body', () => {
      expect(
        reportOf(`
      persona Test {
        outer: String = "outer"

        fn method() {
          inner: String = "inner"
          result: String = outer + inner
        }
      }`).parse
      ).toEqual([
        d('E_PARSE_001', '6:16', 'Unexpected token: COLON at 6:16'),
        d('E_PARSE_001', '7:17', 'Unexpected token: COLON at 7:17'),
      ]);
    });

    it('refuses a shadowing local and its return', () => {
      const report = reportOf(`
      persona Test {
        x: Int = 1

        fn method() {
          x: String = "shadowed"
          return x
        }
      }`);

      expect(report.parse).toEqual([
        d('E_PARSE_001', '6:12', 'Unexpected token: COLON at 6:12'),
      ]);
      // The body is refused whole, `return` with it; recovery no longer
      // resumes at `return` as if it were a top-level statement.
      expect(report.errors).toEqual([
        d(
          'E_SEMANTIC_060',
          '5:21',
          '"method" declares a body, and a PCL file carries no code'
        ),
        d('E_SEMANTIC_043', '5:9', '"method" declares no return type'),
      ]);
    });

    it('an undefined symbol in a typed property is reported', () => {
      // `value: -undefined_variable` was reported (E_TYPE_002 "Unknown
      // identifier"); until 2026-10-18 `value: String = undefined_variable`
      // was not, because the initializer of a typed property was never
      // analysed.
      expect(
        reportOf(`
      persona Test {
        value: String = undefined_variable
      }`).errors
      ).toEqual([
        d('E_TYPE_002', '3:25', 'Unknown identifier: undefined_variable'),
      ]);
    });

    it('refuses an import in a program that has no file', () => {
      expect(
        reportOf(`
      import { Helper } from "./helpers"

      persona Test {
        helper: Helper = "h"
      }`)
      ).toEqual({
        parse: [],
        errors: [
          d(
            'E_SEMANTIC_110',
            '2:30',
            `'import' needs a file to resolve "./helpers" from, and this program has none`
          ),
        ],
        // A typed field with no value is not read, imported type or not.
        warnings: [],
      });
    });

    it('resolves a qualified identifier into a module', () => {
      expect(
        reportOf(`
      module utils {
        persona Helper {
          intent: "helper"
        }
      }

      persona Test {
        helper: utils.Helper
      }`)
      ).toEqual(clean());
    });
  });

  describe('Circular Dependencies', () => {
    it('refuses null as a type, and detects a self-referential type (E_SEMANTIC_107)', () => {
      expect(
        reportOf(`
      type Node = {
        value: Int,
        next: Node | null
      }`).parse
      ).toEqual([d('E_PARSE_001', '4:22', 'Expected identifier at 4:22')]);

      expect(
        reportOf(`
      type Node = {
        value: Int,
        next: Node?
      }`)
      ).toEqual({
        parse: [],
        errors: [
          d(
            'E_SEMANTIC_107',
            '4:15',
            "Type 'Node' is defined in terms of itself: Node → Node"
          ),
        ],
        warnings: [],
      });
    });

    it('should detect circular persona inheritance, from both sides', () => {
      expect(
        reportOf(`
      persona A extends B {
        intent: "a"
      }

      persona B extends A {
        intent: "b"
      }`)
      ).toEqual({
        parse: [],
        errors: [
          d(
            'E_SEMANTIC_032',
            '6:25',
            'Inheritance cycle: A extends B extends A'
          ),
          d(
            'E_SEMANTIC_032',
            '2:25',
            'Inheritance cycle: B extends A extends B'
          ),
        ],
        warnings: [],
      });
    });

    it('detects mutual type references (E_SEMANTIC_107)', () => {
      expect(
        reportOf(`
      type A = { b: B }
      type B = { a: A | null }`)
      ).toEqual({
        // `B` is still declared past its refused member, so `A` finds it:
        // no "Unknown type: B" cascade.
        parse: [d('E_PARSE_001', '3:25', 'Expected identifier at 3:25')],
        errors: [],
        warnings: [],
      });

      expect(
        reportOf(`
      type A = { b: B }
      type B = { a: A? }`)
      ).toEqual({
        parse: [],
        errors: [
          d(
            'E_SEMANTIC_107',
            '3:21',
            "Type 'A' is defined in terms of itself: A → B → A"
          ),
        ],
        warnings: [],
      });
    });
  });

  describe('Generic Type Constraints', () => {
    it('refuses a generic fn with a body', () => {
      expect(
        reportOf(`
      interface Comparable {
        compare(other: Self) -> Int
      }

      fn sort<T extends Comparable>(items: Array<T>) -> Array<T> {
        return items
      }`)
      ).toEqual({
        parse: [],
        errors: [
          d(
            'E_SEMANTIC_060',
            '6:66',
            '"sort" declares a body, and a PCL file carries no code'
          ),
          // The parameter is checked by the one shape check, as a block's
          // field is, down to the item: `T` names no type a field can
          // carry — the same E_TYPE_002 a bare `items: T` gets.
          d(
            'E_TYPE_002',
            '6:50',
            'Capability "sort" field "items[]" names unknown type "T"'
          ),
          d(
            'E_SEMANTIC_065',
            '6:57',
            '"sort" returns Array<T>, which is not a shape'
          ),
          d(
            'E_SEMANTIC_131',
            '3:9',
            '`compare(…)` in interface Comparable is a method signature, and PCL has no methods'
          ),
          // A type parameter is refused on every declaration alike now
          // (ADR-039), after the signature's own problems.
          d(
            'E_SEMANTIC_125',
            '6:15',
            'a fn has no type parameters: nothing instantiates them'
          ),
          d('E_TYPE_002', '3:24', 'Unknown type: Self'),
        ],
        warnings: [],
      });
    });

    it('refuses a constrained generic fn returning a non-shape', () => {
      expect(
        reportOf(`
      interface Stringable {
        toString() -> String
      }

      fn display<T extends Stringable>(value: T) -> String {
        return value.toString()
      }`)
      ).toEqual({
        parse: [],
        errors: [
          d(
            'E_SEMANTIC_060',
            '6:60',
            '"display" declares a body, and a PCL file carries no code'
          ),
          // T is refused with the fn's type parameters (125), so in a shape
          // it names nothing.
          d(
            'E_TYPE_002',
            '6:47',
            'Capability "display" field "value" names unknown type "T"'
          ),
          d(
            'E_SEMANTIC_065',
            '6:53',
            '"display" returns String, which is not a shape'
          ),
          d(
            'E_SEMANTIC_131',
            '3:9',
            '`toString(…)` in interface Stringable is a method signature, and PCL has no methods'
          ),
          // A type parameter is refused on every declaration alike now
          // (ADR-039), after the signature's own problems.
          d(
            'E_SEMANTIC_125',
            '6:18',
            'a fn has no type parameters: nothing instantiates them'
          ),
        ],
        warnings: [],
      });
    });

    it('refuses a generic fn bounded by an intersection', () => {
      expect(
        reportOf(`
      interface A { a: Int }
      interface B { b: String }

      fn combine<T extends A & B>(value: T) {
        return value
      }`)
      ).toEqual({
        parse: [],
        errors: [
          d(
            'E_SEMANTIC_060',
            '5:45',
            '"combine" declares a body, and a PCL file carries no code'
          ),
          d(
            'E_TYPE_002',
            '5:42',
            'Capability "combine" field "value" names unknown type "T"'
          ),
          d('E_SEMANTIC_043', '5:7', '"combine" declares no return type'),
          // A type parameter is refused on every declaration alike now
          // (ADR-039), after the signature's own problems.
          d(
            'E_SEMANTIC_125',
            '5:18',
            'a fn has no type parameters: nothing instantiates them'
          ),
        ],
        warnings: [],
      });
    });
  });

  describe('Workflow Semantic Analysis', () => {
    it('accepts workflow steps naming declared personas', () => {
      expect(
        reportOf(`
      persona A { intent: "a" }
      persona B { intent: "b" }

      workflow Process {
        steps: A -> B
      }`)
      ).toEqual(clean());
    });

    it('accepts workflow input/output types', () => {
      expect(
        reportOf(`
      persona A { intent: "a" }
      persona B { intent: "b" }
      workflow Process {
        input: String
        output: Int
        steps: A -> B
      }`)
      ).toEqual(clean());
    });

    it('should detect undefined personas in workflow', () => {
      expect(
        reportOf(`
      workflow Process {
        steps: UndefinedPersona -> AnotherUndefined
      }`)
      ).toEqual({
        parse: [],
        errors: [
          d('E_TYPE_002', '3:16', 'Unknown persona: UndefinedPersona'),
          d('E_TYPE_002', '3:36', 'Unknown persona: AnotherUndefined'),
        ],
        warnings: [],
      });
    });

    it('refuses a loop that never executes (E_SEMANTIC_012)', () => {
      // Loop syntax is `loop <body> times <count>` (see
      // examples/workflows/advanced-operators.pcl). Zero is below the shared
      // floor: an error at the count, no longer an unreachable-code warning.
      expect(
        reportOf(`
      persona A { intent: "step" }
      workflow Process {
        steps: loop A times 0
      }`)
      ).toEqual({
        parse: [],
        errors: [
          d(
            'E_SEMANTIC_012',
            '4:29',
            'Invalid loop count 0: expected an integer between 1 and 100 — a loop that runs zero times never runs its body'
          ),
        ],
        warnings: [],
      });
    });

    it('refuses a negative loop count, in either spelling', () => {
      expect(
        reportOf(`
      workflow Process {
        steps: loop -5 times { A }
      }`).parse
      ).toEqual([d('E_PARSE_001', '3:21', 'Expected identifier at 3:21')]);

      expect(
        reportOf(`
      persona A { intent: "a" }
      workflow Process {
        steps: loop A times -5
      }`).parse
      ).toEqual([d('E_PARSE_001', '4:29', 'Expected number at 4:29')]);
    });
  });

  describe('Team Semantic Analysis', () => {
    it('accepts team members naming declared personas', () => {
      expect(
        reportOf(`
      persona Developer { intent: "dev" }
      persona Tester { intent: "test" }

      team DevTeam {
        members: [Developer, Tester]
      }`)
      ).toEqual(clean());
    });

    it('should validate primary member exists (E_SEMANTIC_002)', () => {
      expect(
        reportOf(`
      persona A { intent: "a" }
      persona B { intent: "b" }

      team Test {
        members: [A]
        primary: B
      }`)
      ).toEqual({
        parse: [],
        errors: [
          d('E_SEMANTIC_002', '7:18', 'Primary persona B is not a team member'),
        ],
        warnings: [],
      });
    });

    it('refuses "3 of 2", and refuses a quorum above the member count (E_SEMANTIC_003)', () => {
      expect(
        reportOf(`
      team Test {
        members: [A, B]
        quorum: 3 of 2
      }`).parse
      ).toEqual([
        d(
          'E_PARSE_001',
          '4:19',
          '`quorum` is a share of the team, not a count at 4:19'
        ),
      ]);

      // Two errors for one fact, on the same span: the analyzer checks the
      // quorum twice.
      expect(
        reportOf(`
      persona A { intent: "a" }
      persona B { intent: "b" }
      team Test {
        members: [A, B]
        quorum: 3/2
      }`)
      ).toEqual({
        parse: [],
        errors: [
          d('E_SEMANTIC_003', '4:7', 'Quorum 3/2 exceeds member count 2'),
          d('E_SEMANTIC_003', '4:7', 'Quorum required 3 cannot exceed total 2'),
        ],
        warnings: [],
      });
    });

    // `0xWorker` lexes as a hexadecimal literal; the spaced spawn spelling
    // `0 x Worker` is the one that reaches the zero-count warning.
    it('warns on a zero spawn count (E_SEMANTIC_005)', () => {
      expect(
        reportOf(`
      persona Worker { intent: "work" }

      team Workers {
        members: [0 x Worker]
      }`)
      ).toEqual(
        clean([
          d(
            'E_SEMANTIC_005',
            '5:19',
            "Spawn count is 0: no instance of 'Worker' will join the team"
          ),
        ])
      );
    });
  });

  describe('Edge Case Expressions', () => {
    it('should warn on division by zero (E_SEMANTIC_010)', () => {
      expect(
        reportOf(`
      persona Test {
        result: 10 / 0
      }`)
      ).toEqual(
        clean([
          d(
            'E_SEMANTIC_010',
            '3:17',
            'Division by zero: this expression is always invalid'
          ),
        ])
      );
    });

    it('should warn on modulo by zero (E_SEMANTIC_010)', () => {
      expect(
        reportOf(`
      persona Test {
        result: 10 % 0
      }`)
      ).toEqual(
        clean([
          d(
            'E_SEMANTIC_010',
            '3:17',
            'Modulo by zero: this expression is always invalid'
          ),
        ])
      );
    });

    it('should handle very large numbers', () => {
      expect(
        reportOf(`
      persona Test {
        large: ${Number.MAX_VALUE}
        overflow: ${Number.MAX_VALUE} * 2
      }`)
      ).toEqual(clean());
    });

    it('warns on each zero divisor of NaN- and Infinity-producing expressions', () => {
      expect(
        reportOf(`
      persona Test {
        nan: 0 / 0
        inf: 1 / 0
        neg_inf: -1 / 0
      }`)
      ).toEqual(
        clean([
          d(
            'E_SEMANTIC_010',
            '3:14',
            'Division by zero: this expression is always invalid'
          ),
          d(
            'E_SEMANTIC_010',
            '4:14',
            'Division by zero: this expression is always invalid'
          ),
          d(
            'E_SEMANTIC_010',
            '5:18',
            'Division by zero: this expression is always invalid'
          ),
        ])
      );
    });

    // A parenthesised operand after a colon used to be read as a type, and
    // failed with `Expected ")"`. It is a value: it parses, and its names are
    // resolved like any other value's.
    it('reads a parenthesised null-coalescing operand as a value', () => {
      const report = reportOf(`
      persona Test {
        value: null ?? "default"
        nested: (x ?? y) ?? "final"
      }`);
      expect(report.parse).toEqual([]);
      expect(report.errors.map((error) => `${error.code}@${error.at}`)).toEqual(
        ['E_TYPE_002@4:18', 'E_TYPE_002@4:23']
      );
    });

    it('refuses optional index access', () => {
      expect(
        reportOf(`
      persona Test {
        value: obj?.property?.nested?.[0]
      }`).parse
      ).toEqual([d('E_PARSE_001', '3:39', 'Expected identifier at 3:39')]);
    });
  });
});
