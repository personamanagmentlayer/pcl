/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `instructions:` is `intent`, `model:` is a setting (ADR-048)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Before ADR-048 both were refused at the name (`E_SEMANTIC_138`). Now:
 *
 *  - `instructions:` is the second spelling of `intent` (D1): one setting, one
 *    inheritance key, `E_SEMANTIC_104` when both are written;
 *  - `model:` is a compile-time string of a closed form (D2, `E_SEMANTIC_161`),
 *    exclusive with `tier:` on the effective persona (`E_SEMANTIC_162`) — a
 *    child cannot switch mechanism from its parent's;
 *  - a value a setting would not apply is an error, never a warning followed
 *    by a silent drop (D6, `E_SEMANTIC_021`);
 *  - `provider: [...]` is not a source list in this version (D3 deferred): its
 *    diagnostics are pinned here so that a change is a decision, not a drift.
 *
 * Every refusal is asserted by code **and** by the exact text its span covers.
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { resolveEffectivePersona } from '../../src/compose/persona-inheritance';
import { lookupsFromProgram } from '../../src/compose/capability-desugar';
import {
  ErrorCode,
  MODEL_ID_MAX_LENGTH,
  canonicalPersonaProperty,
  isModelId,
  type PCLError,
} from '../../src/types';
import type * as AST from '../../src/ast';

function analysed(source: string) {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  const result = analyze(parsed.value.program);
  if (!result.ok) throw new Error('analyze() is expected to return Ok');
  return {
    program: parsed.value.program,
    errors: result.value.errors,
    warnings: result.value.warnings,
  };
}

/** `code text` for each error: the code and the exact source its span covers. */
function refusals(source: string): string[] {
  return analysed(source).errors.map(
    (error: PCLError) =>
      `${error.code} ${source.slice(error.span!.start.offset, error.span!.end.offset)}`
  );
}

function clean(source: string): void {
  const { errors, warnings } = analysed(source);
  expect(errors.map((e) => e.message)).toEqual([]);
  expect(warnings.map((w) => w.message)).toEqual([]);
}

// ═══════════════════════════════════════════════════════════════════════════════
//                         D1 — instructions IS intent
// ═══════════════════════════════════════════════════════════════════════════════

describe('D1 — instructions: is the second spelling of intent', () => {
  it('canonicalises through the one function', () => {
    expect(canonicalPersonaProperty('instructions')).toBe('intent');
    expect(canonicalPersonaProperty('maxTokens')).toBe('max_tokens');
    expect(canonicalPersonaProperty('intent')).toBe('intent');
    expect(canonicalPersonaProperty('engine')).toBe('engine');
  });

  it('accepts instructions: with no diagnostic', () => {
    clean('persona A {\n  instructions: "Find security bugs"\n}\n');
  });

  it('accepts a template that reads a constant, as intent does', () => {
    clean(
      'const ROLE = "reviewer"\npersona A {\n  instructions: `Act as ${ROLE}`\n}\n'
    );
  });

  it('refuses intent and instructions in one body (E_SEMANTIC_104), at the second name', () => {
    const source = 'persona A {\n  intent: "x"\n  instructions: "y"\n}\n';
    expect(refusals(source)).toEqual([
      `${ErrorCode.SEMANTIC_DUPLICATE_DECLARATION} instructions`,
    ]);
    expect(analysed(source).errors[0]!.message).toContain(
      "as 'intent' and as 'instructions', two spellings of one setting"
    );
  });

  it.each([
    [
      'a child instructions: over a parent intent:',
      'intent: "parent"',
      'instructions: "child"',
    ],
    [
      'a child intent: over a parent instructions:',
      'instructions: "parent"',
      'intent: "child"',
    ],
  ])('%s overrides it — one inheritance key', (_label, parent, child) => {
    const { program, errors } = analysed(
      `persona Base { ${parent} }\npersona Child extends Base { ${child} }\n`
    );
    expect(errors).toEqual([]);
    const childDecl = program.statements.find(
      (s) => s.kind === 'PersonaDeclaration' && s.id.name === 'Child'
    ) as AST.PersonaDeclaration;
    const effective = resolveEffectivePersona(
      childDecl,
      lookupsFromProgram(program)
    );
    const texts = effective.members
      .filter(
        (entry) =>
          entry.member.kind === 'PropertyDeclaration' &&
          canonicalPersonaProperty(entry.member.name.name) === 'intent'
      )
      .map(
        (entry) =>
          (
            (entry.member as AST.PropertyDeclaration)
              .initializer as AST.StringLiteral
          ).value
      );
    expect(texts).toEqual(['child']);
  });

  it('refuses an instructions: value that would be dropped (E_SEMANTIC_021, an error)', () => {
    const source = 'persona A {\n  instructions: 42\n}\n';
    expect(refusals(source)).toEqual([
      `${ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED} 42`,
    ]);
    expect(analysed(source).errors[0]!.message).toContain("'instructions'");
  });

  it('lets instructions: read a persona parameter, as intent may (identity text)', () => {
    clean(`enum Language { French = "French", English = "English" }
persona A {
  param language: Language = Language.French
  instructions: \`Answer in \${language}\`
}
`);
  });

  it('lets instructions: read a slot, as intent may (identity text)', () => {
    clean(`persona A {
  slot customer: Name(max: 32)
  instructions: \`Support \${customer}\`
}
`);
    // The contrast: the same read in a property that is not identity text.
    expect(
      analysed(`persona B {
  slot customer: Name(max: 32)
  description: \`Support \${customer}\`
}
`).errors.map((e) => e.code)
    ).toEqual([ErrorCode.SEMANTIC_SLOT_READ_OUTSIDE_IDENTITY]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                         D2 — model: IS A SETTING
// ═══════════════════════════════════════════════════════════════════════════════

describe('D2 — model: is a compile-time model id (E_SEMANTIC_161)', () => {
  it.each([
    'claude-sonnet-4-5',
    'gpt-4.1',
    'anthropic.claude-3-5-sonnet-20240620-v1:0',
    'models/gemini-1.5-pro',
    'llama3:8b',
    'org@model_v2',
  ])('accepts "%s"', (id) => {
    expect(isModelId(id)).toBe(true);
    clean(`persona A {\n  intent: "x"\n  model: "${id}"\n}\n`);
  });

  it('accepts a constant and a template that fold to an id', () => {
    clean(
      'const M = "claude-sonnet-4-5"\npersona A {\n  intent: "x"\n  model: M\n}\n'
    );
    clean(
      'const V = "4-5"\npersona A {\n  intent: "x"\n  model: `claude-sonnet-${V}`\n}\n'
    );
  });

  it.each([
    ['a bare word', 'claude', 'claude', 'Quote it — model: "claude"'],
    ['a number', '4', '4', 'model: "claude-sonnet-4-5"'],
    ['an empty string', '""', '""', 'remove model:'],
    [
      'a space',
      '"claude sonnet"',
      '"claude sonnet"',
      'model: "claude-sonnet-4-5"',
    ],
    ['a leading dash', '"-x"', '"-x"', 'model: "claude-sonnet-4-5"'],
    ['a quote', '"a\\"b"', '"a\\"b"', 'model: "claude-sonnet-4-5"'],
    ['a line break', '"a\\nb"', '"a\\nb"', 'model: "claude-sonnet-4-5"'],
    ['a boolean', 'true', 'true', 'model: "claude-sonnet-4-5"'],
  ])('refuses %s, at the value', (_label, written, spanned, fix) => {
    const source = `persona A {\n  intent: "x"\n  model: ${written}\n}\n`;
    expect(refusals(source)).toEqual([
      `${ErrorCode.SEMANTIC_MODEL_ID_MALFORMED} ${spanned}`,
    ]);
    expect(analysed(source).errors[0]!.message).toContain(fix);
  });

  it(`refuses an id longer than ${MODEL_ID_MAX_LENGTH} characters, and accepts one of exactly that length`, () => {
    const atLimit = 'a'.repeat(MODEL_ID_MAX_LENGTH);
    clean(`persona A {\n  intent: "x"\n  model: "${atLimit}"\n}\n`);
    const over = `"${'a'.repeat(MODEL_ID_MAX_LENGTH + 1)}"`;
    const source = `persona A {\n  intent: "x"\n  model: ${over}\n}\n`;
    expect(refusals(source)).toEqual([
      `${ErrorCode.SEMANTIC_MODEL_ID_MALFORMED} ${over}`,
    ]);
    expect(analysed(source).errors[0]!.message).toContain(
      `is ${MODEL_ID_MAX_LENGTH + 1} characters long`
    );
  });

  it('refuses a persona parameter read in model: (E_SEMANTIC_150) — every variant runs one model', () => {
    const { errors } = analysed(`enum Size { Small = "mini", Large = "large" }
persona A {
  param size: Size = Size.Small
  intent: "x"
  model: \`gpt-\${size}\`
}
`);
    expect(errors.map((e) => e.code)).toContain(
      ErrorCode.SEMANTIC_PARAM_READ_OUTSIDE_IDENTITY
    );
  });

  it('refuses a slot read in model: (E_SEMANTIC_155) — a host value never picks the model', () => {
    const { errors } = analysed(`persona A {
  slot tenant: Identifier(max: 16)
  intent: "x"
  model: \`gpt-\${tenant}\`
}
`);
    expect(errors.map((e) => e.code)).toContain(
      ErrorCode.SEMANTIC_SLOT_READ_OUTSIDE_IDENTITY
    );
  });

  it('refuses model: with a type and no value (nothing would be applied)', () => {
    expect(
      refusals('persona A {\n  intent: "x"\n  model: String\n}\n').map(
        (r) => r.split(' ')[0]
      )
    ).toEqual([ErrorCode.SEMANTIC_TYPE_MISMATCH]);
  });

  it('refuses model: written twice (E_SEMANTIC_104)', () => {
    expect(
      refusals('persona A {\n  intent: "x"\n  model: "a"\n  model: "b"\n}\n')
    ).toEqual([`${ErrorCode.SEMANTIC_DUPLICATE_DECLARATION} model`]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                    D2 — tier AND model: ONE MECHANISM PER PERSONA
// ═══════════════════════════════════════════════════════════════════════════════

describe('D2 — tier: and model: exclude each other on the effective persona (E_SEMANTIC_162)', () => {
  it.each([
    ['tier first', 'tier: fast\n  model: "gpt-4.1"'],
    ['model first', 'model: "gpt-4.1"\n  tier: fast'],
  ])('refuses both in one body, at model: (%s)', (_order, lines) => {
    const source = `persona A {\n  intent: "x"\n  ${lines}\n}\n`;
    expect(refusals(source)).toEqual([
      `${ErrorCode.SEMANTIC_MODEL_TIER_CONFLICT} model`,
    ]);
    expect(analysed(source).errors[0]!.message).toContain(
      'Keep `model:` to pin the id, or `tier:` to let the host map a class — not both'
    );
  });

  it('refuses a child that writes model: under a parent with tier:', () => {
    const source =
      'persona P { intent: "p" tier: fast }\npersona C extends P { model: "gpt-4.1" }\n';
    expect(refusals(source)).toEqual([
      `${ErrorCode.SEMANTIC_MODEL_TIER_CONFLICT} model`,
    ]);
    const message = analysed(source).errors[0]!.message;
    expect(message).toContain('tier (inherited from "P")');
    expect(message).toContain("keeps its parent's way of choosing the model");
  });

  it('refuses a child that writes tier: under a parent with model:', () => {
    const source =
      'persona P { intent: "p" model: "gpt-4.1" }\npersona C extends P { tier: deep }\n';
    expect(refusals(source)).toEqual([
      `${ErrorCode.SEMANTIC_MODEL_TIER_CONFLICT} tier`,
    ]);
    expect(analysed(source).errors[0]!.message).toContain(
      'model (inherited from "P")'
    );
  });

  it.each([
    ['tier: over tier:', 'tier: fast', 'tier: deep'],
    ['model: over model:', 'model: "gpt-4.1"', 'model: "gpt-4o"'],
    ['nothing under tier:', 'tier: fast', ''],
    ['nothing under model:', 'model: "gpt-4.1"', ''],
  ])(
    'accepts a child restating its parent’s mechanism — %s',
    (_label, parent, child) => {
      clean(
        `persona P { intent: "p" ${parent} }\npersona C extends P { intent: "c" ${child} }\n`
      );
    }
  );

  it('refuses a grandchild of a conflicting persona at its name, once per persona', () => {
    const source =
      'persona P { intent: "p" tier: fast model: "gpt-4.1" }\npersona C extends P { intent: "c" }\n';
    expect(refusals(source)).toEqual([
      `${ErrorCode.SEMANTIC_MODEL_TIER_CONFLICT} model`,
      `${ErrorCode.SEMANTIC_MODEL_TIER_CONFLICT} C`,
    ]);
  });

  it('leaves provider: with model: alone — the provider is chosen, the model pinned', () => {
    clean(
      'persona A {\n  intent: "x"\n  provider: anthropic\n  model: "claude-sonnet-4-5"\n}\n'
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//               D6 — WRITTEN, WARNED AND DROPPED: NOW REFUSED
// ═══════════════════════════════════════════════════════════════════════════════

describe('D6 — a value a setting would drop is refused (E_SEMANTIC_021, an error)', () => {
  it.each([
    ['temperature', '0.1 + 0.1'],
    ['max_tokens', '100 * 2'],
    ['maxTokens', '(4000)'],
    ['intent', '42'],
    ['provider', '42'],
    ['provider', '["anthropic", "openai"]'],
  ])('refuses %s: %s at the value', (key, value) => {
    const body = key === 'intent' ? '' : '  intent: "x"\n';
    const source = `persona A {\n${body}  ${key}: ${value}\n}\n`;
    const { errors, warnings } = analysed(source);
    expect(warnings).toEqual([]);
    expect(refusals(source)).toEqual([
      `${ErrorCode.SEMANTIC_PROPERTY_NOT_APPLIED} ${value}`,
    ]);
    expect(errors[0]!.message).toContain('would be dropped');
  });

  it('accepts a constant in temperature: and max_tokens:, which folds to a number the runtime applies', () => {
    clean(
      'const T = 0.3\nconst N = 512\npersona A {\n  intent: "x"\n  temperature: T\n  max_tokens: N\n}\n'
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//            D3 DEFERRED — provider: [...] IS NOT A SOURCE LIST (yet)
// ═══════════════════════════════════════════════════════════════════════════════

describe('D3 is deferred — provider: [...] keeps its current diagnostics', () => {
  it('reads [a, b] as a tuple type: E_SEMANTIC_007 and one E_TYPE_002 per name', () => {
    expect(
      refusals(
        'persona A {\n  intent: "x"\n  provider: [anthropic, openai]\n}\n'
      )
    ).toEqual([
      `${ErrorCode.SEMANTIC_TYPE_MISMATCH} provider: [anthropic, openai]`,
      `${ErrorCode.TYPE_UNKNOWN} anthropic`,
      `${ErrorCode.TYPE_UNKNOWN} openai`,
    ]);
  });

  it('refuses ["a", "b"] as a value that names no provider, naming the block', () => {
    const source =
      'persona A {\n  intent: "x"\n  provider: ["anthropic", "openai"]\n}\n';
    expect(analysed(source).errors[0]!.message).toContain(
      'providers { anthropic  openai }'
    );
  });
});
