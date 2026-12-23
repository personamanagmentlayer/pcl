/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — what the analyzer refuses about a declared capability (ADR-013)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `E_SEMANTIC_042`–`045` shipped with declared capabilities and had **no
 * semantic test at all**. The only trace of them in the suite was a comment in
 * `tests/runtime/declared-capabilities.test.ts` asserting that "the analyzer
 * refuses this too (E_SEMANTIC_045)" next to an assertion on a message that is
 * in fact `E_SEMANTIC_042` — a claim about a code, standing where no probe
 * checked the code. That is the shape of refusal test this repository treats as
 * worthless: it would pass on the wrong error.
 *
 * So every probe here asserts three things — the **code**, the **span** (by the
 * offset of the construct the author must edit), and the actionable part of the
 * **message**. A capability surface is a privilege surface; a refusal that
 * names the wrong span sends the author to the wrong line.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { CAPABILITY_ROUND_LIMITS, ErrorCode } from '../../src/types';
import type { PCLError } from '../../src/types';

/** A capability whose shape is valid, so a probe isolates one refusal. */
const LOOKUP = `capability Lookup {
  description: "Look a term up in the corpus"
  input { query: String }
  output { hit: Bool }
}`;

function analysisOf(source: string) {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(
    parsed.value.errors.map((error) => error.message),
    'the parser accepts the file; the refusal under test belongs to the analyzer'
  ).toEqual([]);

  const analysis = analyze(parsed.value.program);
  // `analyze()` returns ok:true *with* diagnostics — `result.ok` proves nothing.
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value;
}

const errorsOf = (source: string): readonly PCLError[] =>
  analysisOf(source).errors;

const codes = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.code);

/** The offset an author's cursor must land on for the fix to be obvious. */
function offsetOf(source: string, needle: string, occurrence = 1): number {
  let index = -1;
  for (let n = 0; n < occurrence; n += 1) {
    index = source.indexOf(needle, index + 1);
    if (index < 0) {
      throw new Error(`fixture has no occurrence ${occurrence} of ${needle}`);
    }
  }
  return index;
}

/**
 * One diagnostic, and it is the expected one: code, span and the actionable
 * part of the message. `only` guards against a probe that passes because some
 * other rule happened to fire.
 */
function expectOnly(
  source: string,
  expected: {
    readonly code: string;
    readonly at: string;
    readonly occurrence?: number;
    readonly says: readonly string[];
  }
): PCLError {
  const errors = errorsOf(source);
  expect(codes(errors)).toEqual([expected.code]);

  const [error] = errors;
  expect(error.span?.start.offset).toBe(
    offsetOf(source, expected.at, expected.occurrence)
  );
  for (const fragment of expected.says) {
    expect(error.message).toContain(fragment);
  }
  return error;
}

describe('a capability declaration carries a shape a tool schema can hold', () => {
  it('refuses a capability with no output, because an unchecked result reaches the prompt', () => {
    const source = 'capability Lookup {\n  input { query: String }\n}';

    expectOnly(source, {
      code: ErrorCode.SEMANTIC_INVALID_CAPABILITY_SHAPE,
      at: 'capability Lookup',
      says: [
        'Capability "Lookup" declares no output shape',
        'Add output { … }',
      ],
    });
  });

  it('refuses an entirely empty body for the same reason', () => {
    expectOnly('capability Lookup {\n}', {
      code: ErrorCode.SEMANTIC_INVALID_CAPABILITY_SHAPE,
      at: 'capability Lookup',
      says: ['declares no output shape'],
    });
  });

  it('accepts a capability with no input: nothing to validate is not the same as nothing to return', () => {
    const { errors } = analysisOf(
      'capability Lookup {\n  output { hit: Bool }\n}'
    );

    expect(errors).toEqual([]);
  });

  it('refuses two fields of one name, and points at the second one', () => {
    const source =
      'capability Lookup {\n  input { query: String, query: Int }\n  output { hit: Bool }\n}';

    expectOnly(source, {
      code: ErrorCode.SEMANTIC_INVALID_CAPABILITY_SHAPE,
      at: 'query',
      occurrence: 2,
      says: [
        'Capability "Lookup" declares field "query" twice',
        'two types and one slot',
      ],
    });
  });

  // `Weird` is declared, and is no field type: an undeclared name is an
  // unknown type (E_TYPE_002), pinned in capability-shape-aliases.test.ts.
  it('refuses an input field whose type no tool schema can carry', () => {
    const source =
      'persona Weird { intent: "w" }\n' +
      'capability Lookup {\n  input { query: Weird }\n  output { hit: Bool }\n}';

    expectOnly(source, {
      code: ErrorCode.SEMANTIC_INVALID_CAPABILITY_SHAPE,
      at: 'query',
      says: [
        'field "query" has a type a tool schema cannot carry',
        'String, Int, Float, Bool',
      ],
    });
  });

  it('refuses it on the output side too — the result is validated in both directions', () => {
    const source =
      'persona Weird { intent: "w" }\n' +
      'capability Lookup {\n  input { query: String }\n  output { hit: Weird }\n}';

    expectOnly(source, {
      code: ErrorCode.SEMANTIC_INVALID_CAPABILITY_SHAPE,
      at: 'hit',
      says: ['field "hit" has a type a tool schema cannot carry'],
    });
  });

  it('accepts the scalars, their optionals and arrays of them, and nothing else', () => {
    const { errors } = analysisOf(
      `capability Lookup {
  input { a: String, b: Int, c: Float, d: Bool, e: String?, f: Int? }
  output { g: Array<String>, h: Array<Int>, i: Bool? }
}`
    );

    expect(errors).toEqual([]);
  });

  it('refuses a second capability of the same name rather than letting one win', () => {
    const source = `${LOOKUP}\n${LOOKUP}`;

    expectOnly(source, {
      code: ErrorCode.SEMANTIC_DUPLICATE_MEMBER,
      at: 'capability Lookup',
      occurrence: 2,
      says: ['Duplicate capability declaration: Lookup'],
    });
  });
});

describe('capabilities: [...] resolves against what the file declares', () => {
  it('refuses a capability no declaration in the file provides', () => {
    const source = 'persona Agent { intent: "x" capabilities: [Ghost] }';

    expectOnly(source, {
      code: ErrorCode.SEMANTIC_UNKNOWN_CAPABILITY,
      at: 'Ghost',
      says: [
        'Unknown capability "Ghost" in persona "Agent"',
        'the host registers what runs',
      ],
    });
  });

  it('refuses the same capability listed twice', () => {
    const source = `${LOOKUP}\npersona Agent { intent: "x" capabilities: [Lookup, Lookup] }`;

    expectOnly(source, {
      code: ErrorCode.SEMANTIC_CAPABILITY_KEY_WITHOUT_CONSUMER,
      at: 'Lookup',
      occurrence: 3,
      says: ['Persona "Agent" lists capability "Lookup" twice'],
    });
  });

  it('accepts a capability a persona inherits from its parent', () => {
    const { errors } = analysisOf(
      `${LOOKUP}
persona Parent { intent: "p" capabilities: [Lookup] }
persona Child extends Parent { intent: "c" }`
    );

    expect(errors).toEqual([]);
  });

  /**
   * Resolution must not depend on the **casing** of the name.
   *
   * Until 2026-10-10 it did, invisibly: the lexer classifies an all-uppercase
   * name as `PERSONA_ID` rather than `IDENTIFIER`
   * (`src/lexer/index.ts:1255`), and the parser's contextual guard for
   * `capability` accepted only `IDENTIFIER`. A declaration named `WEB_SEARCH`
   * or `S` was therefore never built, and this analyzer then reported
   * `E_SEMANTIC_042 Unknown capability` for a name the file declares on its
   * first line — telling the author to declare what they had declared, while
   * one changed letter compiled clean. All-caps is the natural spelling for a
   * tool id, so the case was not exotic.
   *
   * The fix is in `src/parser/index.ts`; these cases hold it from the semantic
   * side, which is where the symptom appeared.
   */
  it.each([
    ['an all-caps name', 'SEARCH'],
    ['an all-caps name with an underscore', 'WEB_SEARCH'],
    ['a single uppercase letter', 'S'],
    ['an all-caps name with a digit', 'SEARCH2'],
    ['a mixed-case name', 'WebSearch'],
  ])('resolves a capability declared under %s', (_label, name) => {
    const { errors } = analysisOf(
      `capability ${name} {\n  input { query: String }\n  output { hit: Bool }\n}\npersona Agent { intent: "x" capabilities: [${name}] }`
    );

    expect(errors).toEqual([]);
  });

  it('still refuses a shape under an all-caps name, naming that name', () => {
    const source = 'capability WEB_SEARCH {\n  input { query: String }\n}';

    expectOnly(source, {
      code: ErrorCode.SEMANTIC_INVALID_CAPABILITY_SHAPE,
      at: 'capability WEB_SEARCH',
      says: ['Capability "WEB_SEARCH" declares no output shape'],
    });
  });
});

describe('max_capability_rounds bounds a loop that exists', () => {
  it('refuses a bound on a persona that declares no capability', () => {
    const source = 'persona Agent { intent: "x" max_capability_rounds: 3 }';

    expectOnly(source, {
      code: ErrorCode.SEMANTIC_CAPABILITY_KEY_WITHOUT_CONSUMER,
      at: 'max_capability_rounds',
      says: [
        'bounds capability rounds and declares no capability',
        'it bounds nothing here',
      ],
    });
  });

  it('holds the documented range, so a changed limit breaks this test and not a user file', () => {
    expect(CAPABILITY_ROUND_LIMITS).toEqual({ min: 1, max: 10 });
  });

  it.each([
    ['the floor', CAPABILITY_ROUND_LIMITS.min],
    ['the ceiling', CAPABILITY_ROUND_LIMITS.max],
  ])('accepts %s (%i)', (_label, rounds) => {
    const { errors } = analysisOf(
      `${LOOKUP}\npersona Agent { intent: "x" capabilities: [Lookup] max_capability_rounds: ${rounds} }`
    );

    expect(errors).toEqual([]);
  });

  it.each([
    ['below the floor', '0'],
    ['above the ceiling', '11'],
    ['a non-integer', '2.5'],
    ['a negative count', '-1'],
    ['not a number literal at all', '"3"'],
  ])('refuses %s (%s)', (_label, rounds) => {
    const source = `${LOOKUP}\npersona Agent { intent: "x" capabilities: [Lookup] max_capability_rounds: ${rounds} }`;

    expectOnly(source, {
      code: ErrorCode.SEMANTIC_CAPABILITY_KEY_WITHOUT_CONSUMER,
      at: 'max_capability_rounds',
      says: [
        'Invalid max_capability_rounds on "Agent"',
        `integer between ${CAPABILITY_ROUND_LIMITS.min} and ${CAPABILITY_ROUND_LIMITS.max}`,
        'each round is a model call',
      ],
    });
  });

  // `share { publish }` offers the governed `share_knowledge` tool, invoked in
  // the same bounded loop (ADR-020 D7). The analyzer once counted only
  // `capabilities:`, and refused this bound as bounding nothing.
  it('accepts a bound on a persona whose only tool is share { publish }', () => {
    expect(
      errorsOf(
        'persona Agent { intent: "x" max_capability_rounds: 3 share { publish: [incidents] } }'
      )
    ).toEqual([]);
  });

  it('accepts a bound when share { publish } is inherited', () => {
    expect(
      errorsOf(
        'persona Base { intent: "b" share { publish: [incidents] } }\n' +
          'persona Agent extends Base { intent: "x" max_capability_rounds: 3 }'
      )
    ).toEqual([]);
  });

  it('still holds the range on a share-only persona', () => {
    expectOnly(
      'persona Agent { intent: "x" max_capability_rounds: 11 share { publish: [incidents] } }',
      {
        code: ErrorCode.SEMANTIC_CAPABILITY_KEY_WITHOUT_CONSUMER,
        at: 'max_capability_rounds',
        says: ['Invalid max_capability_rounds on "Agent"'],
      }
    );
  });

  it('refuses a bound when share only receives — receiving offers no tool', () => {
    expectOnly(
      'persona Agent { intent: "x" max_capability_rounds: 3 share { receive: [incidents] } }',
      {
        code: ErrorCode.SEMANTIC_CAPABILITY_KEY_WITHOUT_CONSUMER,
        at: 'max_capability_rounds',
        says: [
          'bounds capability rounds and declares no capability',
          'share { publish: [...] }',
        ],
      }
    );
  });
});

describe('a declared capability stays inside the persona tool policy', () => {
  /**
   * The ARAL manifest report only warns when some declared section is
   * carried without being honoured; a `tools` section fully honoured here
   * gets no warning at all. This helper tolerates either: zero warnings, or
   * only E_SEMANTIC_021 ones.
   */
  function policyErrors(source: string): readonly PCLError[] {
    const { errors, warnings } = analysisOf(source);
    expect(
      codes(warnings).every(
        (code) => code === ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED
      ),
      'the only warnings expected here, if any, are ARAL manifest notes'
    ).toBe(true);
    return errors;
  }

  it('refuses a capability the persona own denylist refuses', () => {
    const source = `${LOOKUP}\npersona Agent { intent: "x" capabilities: [Lookup] tools: { denylist: [{ id: "Lookup" }] } }`;
    const errors = policyErrors(source);

    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_CAPABILITY_OUTSIDE_POLICY,
    ]);
    expect(errors[0].span?.start.offset).toBe(offsetOf(source, 'Lookup', 2));
    expect(errors[0].message).toContain(
      'declares capability "Lookup", which its own tool denylist refuses'
    );
    expect(errors[0].message).toContain('describing something it cannot do');
  });

  it('refuses a capability outside the persona allowlist', () => {
    const source = `${LOOKUP}\npersona Agent { intent: "x" capabilities: [Lookup] tools: { allowlist: [{ id: "Other" }] } }`;
    const errors = policyErrors(source);

    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_CAPABILITY_OUTSIDE_POLICY,
    ]);
    expect(errors[0].span?.start.offset).toBe(offsetOf(source, 'Lookup', 2));
    expect(errors[0].message).toContain('which is outside its tool allowlist');
    expect(errors[0].message).toContain(
      'an inherited boundary can only narrow'
    );
  });

  it('accepts a capability the allowlist names', () => {
    expect(
      policyErrors(
        `${LOOKUP}\npersona Agent { intent: "x" capabilities: [Lookup] tools: { allowlist: [{ id: "Lookup" }] } }`
      )
    ).toEqual([]);
  });

  /**
   * The policy is evaluated against the **effective** persona, so a boundary
   * reaches a child that never restated it. Checked on the child's own
   * `capabilities` span: the author edits the child, not the parent.
   */
  it('applies a denylist the persona only inherits', () => {
    const source = `${LOOKUP}
persona Parent { intent: "p" tools: { denylist: [{ id: "Lookup" }] } }
persona Child extends Parent { intent: "c" capabilities: [Lookup] }`;
    const errors = policyErrors(source);

    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_CAPABILITY_OUTSIDE_POLICY,
    ]);
    expect(errors[0].message).toContain('Persona "Child" declares capability');
    expect(errors[0].span?.start.offset).toBe(offsetOf(source, 'Lookup', 3));
  });

  it('applies an allowlist the persona only inherits', () => {
    const source = `${LOOKUP}
persona Parent { intent: "p" tools: { allowlist: [{ id: "Other" }] } }
persona Child extends Parent { intent: "c" capabilities: [Lookup] }`;
    const errors = policyErrors(source);

    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_CAPABILITY_OUTSIDE_POLICY,
    ]);
    expect(errors[0].message).toContain(
      'Persona "Child" declares capability "Lookup", which is outside its tool allowlist'
    );
  });

  /**
   * The bound can only restrict: a child that re-allows what an ancestor
   * denied is refused twice over — once for widening the boundary
   * (E_SEMANTIC_034) and once for the capability that boundary forbids.
   */
  it('refuses a child that re-allows a tool its ancestor denies', () => {
    const errors = policyErrors(
      `${LOOKUP}
persona Parent { intent: "p" tools: { denylist: [{ id: "Lookup" }] } }
persona Child extends Parent { intent: "c" capabilities: [Lookup] tools: { allowlist: [{ id: "Lookup" }] } }`
    );

    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_WIDENED_INHERITED_POLICY,
      ErrorCode.SEMANTIC_CAPABILITY_OUTSIDE_POLICY,
    ]);
    expect(errors[0].message).toContain(
      `Persona 'Child' allows tool "Lookup", which its ancestor 'Parent' denies`
    );
  });

  it('refuses a child that adds a tool its ancestor allowlist omits', () => {
    const errors = policyErrors(
      `${LOOKUP}
persona Parent { intent: "p" tools: { allowlist: [{ id: "Other" }] } }
persona Child extends Parent { intent: "c" capabilities: [Lookup] tools: { allowlist: [{ id: "Lookup" }] } }`
    );

    expect(codes(errors)).toEqual([
      ErrorCode.SEMANTIC_WIDENED_INHERITED_POLICY,
      ErrorCode.SEMANTIC_CAPABILITY_OUTSIDE_POLICY,
    ]);
    expect(errors[0].message).toContain(
      `which its ancestor 'Parent' does not allow`
    );
  });

  it('accepts a child that narrows an inherited allowlist', () => {
    expect(
      policyErrors(
        `${LOOKUP}
persona Parent { intent: "p" tools: { allowlist: [{ id: "Lookup" }, { id: "Other" }] } }
persona Child extends Parent { intent: "c" capabilities: [Lookup] tools: { allowlist: [{ id: "Lookup" }] } }`
      )
    ).toEqual([]);
  });
});
