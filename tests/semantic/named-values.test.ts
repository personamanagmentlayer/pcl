/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — named values: `const` and templates, as the analyzer reads them (ADR-042)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A constant names a literal fixed at compile time; a template substitutes
 * names, never expressions. Every refusal is asserted by its code **and** the
 * exact text under its span. `parse()` and `analyze()` answer ok with their
 * diagnostics, so `value.errors` is what is read.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type { PCLError } from '../../src/types';
import { ErrorCode } from '../../src/types';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';

interface Finding {
  readonly code: string;
  readonly text: string;
  readonly message: string;
}

function analysed(source: string): {
  errors: Finding[];
  warnings: Finding[];
  parseErrors: Finding[];
} {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  const at = (error: PCLError): Finding => ({
    code: error.code,
    text: error.span
      ? source.slice(error.span.start.offset, error.span.end.offset)
      : '',
    message: error.message,
  });
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return {
    parseErrors: parsed.value.errors.map(at),
    errors: analysis.value.errors.map(at),
    warnings: analysis.value.warnings.map(at),
  };
}

const errorsOf = (source: string): string[] =>
  analysed(source).errors.map((e) => `${e.code} ${e.text}`);

const clean = (source: string): void => {
  const { errors, parseErrors } = analysed(source);
  expect(parseErrors).toEqual([]);
  expect(errors.map((e) => `${e.code} ${e.text}: ${e.message}`)).toEqual([]);
};

describe('D1 — const names a value; it is read where a literal is', () => {
  it('reads a constant bare, in a template, and through another constant', () => {
    clean(`const Company = "Acme"
const Support = \`support team of \${Company}\`
persona P {
  intent: \`Help \${Company} customers\`
  description: Support
}`);
  });

  it('accepts every constant expression: literals, a negative number, a duration, null, lists, mappings, an enum member', () => {
    clean(`enum Channel { Email, Sms }
export const A = "a"
export const B = 3
export const C = -1.5
export const D = true
export const E = 30s
export const F = null
export const G = [A, B, Channel.Sms]
export const H = { a: A, nested: { b: B } }
export const I = Channel.Email`);
  });

  it('refuses a value that is not a constant expression (E_SEMANTIC_145)', () => {
    expect(errorsOf('export const X = 1 + 2')).toEqual([
      `${ErrorCode.SEMANTIC_CONSTANT_NOT_CONSTANT} 1 + 2`,
    ]);
    expect(errorsOf('export const X = length("a")')).toEqual([
      `${ErrorCode.SEMANTIC_CONSTANT_NOT_CONSTANT} length("a")`,
    ]);
    expect(errorsOf('export const X = input')).toEqual([
      `${ErrorCode.SEMANTIC_CONSTANT_NOT_CONSTANT} input`,
    ]);
    expect(
      errorsOf('persona Critic { intent: "c" }\nexport const X = Critic')
    ).toEqual([`${ErrorCode.SEMANTIC_CONSTANT_NOT_CONSTANT} Critic`]);
  });

  it('checks a constant against its annotation (E_TYPE_001)', () => {
    expect(errorsOf('export const X: Int = "a"')).toEqual([
      `${ErrorCode.TYPE_MISMATCH} "a"`,
    ]);
    clean('export const X: Int = 3\nexport const Y: String = `n`');
  });

  it('refuses let and var as constructs, pointing at const (E_SEMANTIC_063)', () => {
    const { errors } = analysed('let x = 1\nvar y = 2');
    expect(errors.map((e) => `${e.code} ${e.text}`)).toEqual([
      `${ErrorCode.SEMANTIC_IMPERATIVE_CONSTRUCT_REFUSED} let x = 1`,
      `${ErrorCode.SEMANTIC_IMPERATIVE_CONSTRUCT_REFUSED} var y = 2`,
    ]);
    expect(errors[0]!.message).toContain('const Name = …');
  });

  it('refuses a constant nothing reads, never an exported one (E_SEMANTIC_064)', () => {
    expect(errorsOf('const Unread = "x"')).toEqual([
      `${ErrorCode.SEMANTIC_VARIABLE_WITHOUT_CONSUMER} Unread`,
    ]);
    clean('export const Shared = "x"');
    // Read only by another unread constant: nothing reads either.
    expect(errorsOf('const A = "a"\nconst B = `${A}`')).toEqual([
      `${ErrorCode.SEMANTIC_VARIABLE_WITHOUT_CONSUMER} A`,
      `${ErrorCode.SEMANTIC_VARIABLE_WITHOUT_CONSUMER} B`,
    ]);
  });

  it('a read that is refused is one diagnostic: never also E_SEMANTIC_064', () => {
    // A constant whose own value is refused, read by an intent.
    expect(
      errorsOf('const C = nope\npersona P { intent: `${C}` }').map(
        (entry) => entry.split(' ')[0]
      )
    ).toEqual([ErrorCode.TYPE_UNKNOWN]);
    // A persona constant read where it may not be (E_SEMANTIC_147).
    expect(
      errorsOf(
        'persona P { const k = "a"\n intent: "p"\n constraints { `never ${k}` } }'
      ).map((entry) => entry.split(' ')[0])
    ).toEqual([ErrorCode.SEMANTIC_PERSONA_CONSTANT_OUT_OF_PROPERTY]);
    // A template refused for one part: the other part was read all the same.
    expect(
      errorsOf(
        'const Good = "g"\nconst Bad = nope\npersona P { intent: `${Good} ${Bad}` }'
      ).map((entry) => entry.split(' ')[0])
    ).toEqual([ErrorCode.TYPE_UNKNOWN]);
  });

  it('refuses two constants of one name, and a constant beside a persona of its name (E_SEMANTIC_104)', () => {
    expect(
      errorsOf('export const Company = "a"\nexport const Company = "b"')
    ).toEqual([`${ErrorCode.SEMANTIC_DUPLICATE_DECLARATION} Company`]);
    expect(
      errorsOf('persona Critic { intent: "c" }\nexport const Critic = "x"')
    ).toEqual([`${ErrorCode.SEMANTIC_DUPLICATE_DECLARATION} Critic`]);
  });
});

describe('D2 — where a constant is declared', () => {
  it.each([
    [
      'a team',
      'persona A { intent: "a" }\nteam T { members: [A]\n const x = 1 }',
    ],
    [
      'a workflow',
      'persona A { intent: "a" }\nworkflow W { steps: A\n const x = 1 }',
    ],
    ['a skill', 'skill S { description: "s"\n const x = 1 }'],
    ['an interface', 'interface I { const x = 1 }'],
    [
      'a router',
      'persona A { intent: "a" }\nrouter R { const x = 1\n rules: [ { topic: "x", route: A } ] fallback: A }',
    ],
  ])(
    'refuses one in %s at parse, at the declaration (E_SEMANTIC_146)',
    (_where, source) => {
      const { parseErrors } = analysed(source);
      expect(parseErrors.map((e) => `${e.code} ${e.text}`)).toEqual([
        `${ErrorCode.SEMANTIC_CONSTANT_MISPLACED} const x = 1`,
      ]);
    }
  );

  it('refuses a constant named by a reserved word, which no value could read (E_SEMANTIC_146)', () => {
    const { parseErrors } = analysed('export const lang = "fr"');
    expect(parseErrors.map((e) => `${e.code} ${e.text}`)).toEqual([
      `${ErrorCode.SEMANTIC_CONSTANT_MISPLACED} lang`,
    ]);
    expect(parseErrors[0]!.message).toContain('reserved word');
  });

  it.each([
    ['a pattern', 'const { a } = x', 'const { a } = x'],
    ['no value', 'const a', 'const a'],
    [
      'several declarators (the extra ones)',
      'export const a = 1, b = 2',
      ', b = 2',
    ],
  ])('refuses %s at parse (E_SEMANTIC_146)', (_form, source, text) => {
    const { parseErrors } = analysed(source);
    expect(parseErrors.map((e) => `${e.code} ${e.text}`)).toEqual([
      `${ErrorCode.SEMANTIC_CONSTANT_MISPLACED} ${text}`,
    ]);
  });

  it('reads a module constant by path when exported, and refuses a private one (E_SEMANTIC_137)', () => {
    clean(`module Brand { export const Tagline = "x" }
persona P { intent: Brand::Tagline
 description: \`\${Brand::Tagline}\` }`);
    expect(
      errorsOf(`module Brand { const Tagline = "x"
 export persona Inner { intent: Tagline } }
persona P { intent: Brand::Tagline }`)
    ).toEqual([`${ErrorCode.SEMANTIC_PATH_UNRESOLVED} Brand::Tagline`]);
  });

  it('refuses override before a file constant, and pub on a persona constant (E_SEMANTIC_106)', () => {
    expect(errorsOf('override const X = "x"\npersona P { intent: X }')).toEqual(
      [`${ErrorCode.SEMANTIC_MODIFIER_REFUSED} override`]
    );
    expect(errorsOf('persona P { pub const x = "x"\n intent: x }')).toEqual([
      `${ErrorCode.SEMANTIC_MODIFIER_REFUSED} pub`,
    ]);
  });
});

describe('D3 — no free word; a vocabulary word is never a constant', () => {
  it('reads an uppercase bare name in a persona as a value (it was a type, refused)', () => {
    clean('const Company = "Acme"\npersona P { intent: Company }');
    clean('persona P { intent: "p"\n output_format: ADR }');
  });

  it('refuses a constant named like a vocabulary word, and keeps the word (E_SEMANTIC_148)', () => {
    expect(
      errorsOf(
        'const formal = "casual"\npersona P { intent: "p"\n tone: formal }'
      )
    ).toEqual([
      // One diagnostic for the declaration: `tone: formal` read the word,
      // and the constant's name is the mistake.
      `${ErrorCode.SEMANTIC_CONSTANT_NAMES_A_WORD} formal`,
    ]);
    for (const word of [
      'thorough',
      'fast',
      'input',
      'isEmpty',
      'debate',
      'high',
    ]) {
      expect(errorsOf(`export const ${word} = "x"`)).toEqual([
        `${ErrorCode.SEMANTIC_CONSTANT_NAMES_A_WORD} ${word}`,
      ]);
    }
  });

  it('checks a folded value exactly as the literal at its position, at the reference', () => {
    const { errors } = analysed(
      'const T = "bogus"\npersona P { intent: "p"\n tone: T }'
    );
    expect(errors.map((e) => `${e.code} ${e.text}`)).toEqual([
      `${ErrorCode.SEMANTIC_TYPE_MISMATCH} T`,
    ]);
    // The diagnostic says where the value came from.
    expect(errors[0]!.message).toContain('folded from constant T');
    clean('const T = "formal"\npersona P { intent: "p"\n tone: T }');
  });

  it('applies the bound of the position to a folded number', () => {
    expect(
      errorsOf('const Temp = 7\npersona P { intent: "p"\n temperature: Temp }')
    ).toEqual([`${ErrorCode.SEMANTIC_TYPE_MISMATCH} Temp`]);
  });

  it('refuses a bare word nothing names where no vocabulary reads one (E_TYPE_002)', () => {
    const { errors, warnings } = analysed('persona P { intent: zqword }');
    expect(errors.map((e) => `${e.code} ${e.text}`)).toEqual([
      `${ErrorCode.TYPE_UNKNOWN} zqword`,
    ]);
    expect(errors[0]!.message).toContain('reads no bare word');
    // One diagnostic per value: the "not applied" warning is not repeated.
    expect(warnings).toEqual([]);
    expect(errorsOf('persona P { intent: "p"\n description: Acme }')).toEqual([
      `${ErrorCode.TYPE_UNKNOWN} Acme`,
    ]);
    expect(
      errorsOf(
        'persona P { intent: "p"\n capabilities: { tools: ["web", search] } }'
      )
    ).toContain(`${ErrorCode.TYPE_UNKNOWN} search`);
    expect(
      errorsOf(
        'persona A { intent: "a" }\nworkflow W { description: zz\n steps: A }'
      )
    ).toEqual([`${ErrorCode.TYPE_UNKNOWN} zz`]);
  });

  it('keeps a position’s own refusal of a bare word (an ARAL audit level)', () => {
    expect(
      errorsOf(
        'persona P { intent: "p"\n audit: { auditability: { audit_level: full } } }'
      )
    ).toEqual(['E_SEMANTIC_087 full']);
  });

  it('reads provider: as a host key, and refuses one that is also a constant (E_SEMANTIC_148)', () => {
    clean('persona P { intent: "p"\n provider: anthropic }');
    expect(
      errorsOf(
        'const anthropic = "openai"\npersona P { intent: "p"\n provider: anthropic\n description: anthropic }'
      )
    ).toEqual([`${ErrorCode.SEMANTIC_CONSTANT_NAMES_A_WORD} anthropic`]);
  });

  it('folds a constant in a workflow condition, and points a bare module head at parentheses (E_SEMANTIC_019)', () => {
    clean(`const Threshold = 3
persona A { intent: "a" }
workflow W { input: { n: Int }
 when: input.n > Threshold
 steps: A }`);
    const { errors } = analysed(`module M { export const Max = 3 }
persona A { intent: "a" }
persona B { intent: "b" }
workflow W { steps: loop A while iteration < M::Max :: B }`);
    const head = errors.find((e) => e.text === 'M');
    expect(head?.code).toBe(ErrorCode.SEMANTIC_INVALID_FAILURE_POLICY);
    expect(head?.message).toContain('Parenthesize the path');
    clean(`module M { export const Max = 3 }
persona A { intent: "a" }
persona B { intent: "b" }
workflow W { steps: loop A while iteration < (M::Max) :: B }`);
  });
});

describe('D7 — a template substitutes a name, never an expression', () => {
  it.each([
    ['a literal', '`a ${1} b`', '1'],
    ['a string', '`a ${"x"} b`', '"x"'],
    ['an operator', '`a ${A + A} b`', 'A + A'],
    ['a call', '`a ${length(A)} b`', 'length(A)'],
    ['a nested template', '`a ${`x`} b`', '`x`'],
    ['a persona', '`a ${Critic} b`', 'Critic'],
  ])('refuses %s (E_SEMANTIC_141)', (_what, template, text) => {
    expect(
      errorsOf(
        `export const A = "a"\npersona Critic { intent: "c" }\npersona P { intent: ${template} }`
      )
    ).toEqual([
      `${ErrorCode.SEMANTIC_TEMPLATE_SUBSTITUTION_NOT_A_NAME} ${text}`,
    ]);
  });

  it.each([
    ['input', '`about ${input}`', 'input'],
    ['a field of input', '`about ${input.topic}`', 'input'],
    ['result', '`after ${result}`', 'result'],
    ['iteration', '`round ${iteration}`', 'iteration'],
  ])(
    'refuses %s: runtime data never enters a prompt (E_SEMANTIC_141)',
    (_what, template, text) => {
      const { errors } = analysed(`persona P { intent: ${template} }`);
      expect(errors.map((e) => `${e.code} ${e.text}`)).toEqual([
        `${ErrorCode.SEMANTIC_TEMPLATE_SUBSTITUTION_NOT_A_NAME} ${text}`,
      ]);
      expect(errors[0]!.message).toContain('runtime value');
    }
  );

  it('refuses a member read into a constant (E_SEMANTIC_141)', () => {
    expect(
      errorsOf(
        'const Cfg = { mode: "x" }\npersona P { intent: `m ${Cfg.mode}` }'
      )
    ).toEqual([
      `${ErrorCode.SEMANTIC_TEMPLATE_SUBSTITUTION_NOT_A_NAME} Cfg.mode`,
    ]);
  });

  it('refuses a name that names nothing, with the module path when one declares it (E_TYPE_002)', () => {
    const { errors } = analysed(
      'module Brand { export const Tagline = "x" }\npersona P { intent: `a ${Tagline}` }'
    );
    expect(errors.map((e) => `${e.code} ${e.text}`)).toEqual([
      `${ErrorCode.TYPE_UNKNOWN} Tagline`,
    ]);
    expect(errors[0]!.message).toContain('Brand::Tagline');
  });

  it('refuses a list, a mapping or null interpolated (E_SEMANTIC_142)', () => {
    for (const value of ['["a"]', '{ a: 1 }', 'null']) {
      expect(
        errorsOf(`const V = ${value}\npersona P { intent: \`a \${V}\` }`)
      ).toEqual([`${ErrorCode.SEMANTIC_TEMPLATE_VALUE_NOT_SCALAR} V`]);
    }
  });

  it('interpolates a number as written, a boolean and a duration', () => {
    clean(`const N = 2.50
const B = true
const D = 30s
persona P { intent: \`n=\${N} b=\${B} d=\${D}\` }`);
  });

  it('reads templates in constraints (bound or not) and skill instructions', () => {
    clean(`const Lang = "TypeScript"
skill S { description: "s"
 instructions: \`Use \${Lang}\` }
persona P requires(S) { intent: "p"
 verify { secrets: "no-secrets" }
 constraints { \`Only \${Lang}\` \`No \${Lang} secrets\` -> secrets } }`);
  });

  it('refuses an unclosed substitution at parse', () => {
    const { parseErrors } = analysed('persona P { intent: `a ${b c} d` }');
    expect(parseErrors.map((e) => e.code)).toEqual([
      ErrorCode.PARSE_UNEXPECTED_TOKEN,
    ]);
    expect(parseErrors[0]!.message).toContain(
      'close the template substitution'
    );
  });

  it('keeps an escaped ${ and a lone $ as text', () => {
    clean('persona P { intent: `costs $5, write \\${name}` }');
  });
});

describe('D6 — cycles and bounds', () => {
  it('refuses a cycle once, at its first constant, the cycle listed (E_SEMANTIC_143)', () => {
    const { errors } = analysed(
      'const A = `${B}`\nconst B = `${A}`\npersona P { intent: A }'
    );
    const cycles = errors.filter(
      (e) => e.code === ErrorCode.SEMANTIC_CONSTANT_CYCLE
    );
    expect(cycles.map((e) => e.text)).toEqual(['A']);
    expect(cycles[0]!.message).toContain('A → B → A');
  });

  it('refuses a constant that reads itself (E_SEMANTIC_143)', () => {
    expect(
      errorsOf('const A = `x ${A}`\npersona P { intent: A }').filter((e) =>
        e.startsWith(ErrorCode.SEMANTIC_CONSTANT_CYCLE)
      )
    ).toEqual([`${ErrorCode.SEMANTIC_CONSTANT_CYCLE} A`]);
  });

  it('refuses an amplification without ever building it (E_SEMANTIC_144)', () => {
    // 30 constants, each twice the previous: 2^30 times 1 000 characters
    // folded would be a terabyte. The size is summed before any string is
    // built, so this is decided in milliseconds and allocates nothing big.
    // `K`, not `C`: `C4` is an output format, a name no constant may take.
    const lines = ['const K0 = "' + 'x'.repeat(1000) + '"'];
    for (let i = 1; i <= 30; i += 1) {
      lines.push(`const K${i} = \`\${K${i - 1}}\${K${i - 1}}\``);
    }
    lines.push('persona P { intent: K30 }');
    const started = Date.now();
    const { errors } = analysed(lines.join('\n'));
    expect(Date.now() - started).toBeLessThan(5000);
    const limits = errors.filter(
      (e) => e.code === ErrorCode.SEMANTIC_NAMED_VALUE_LIMIT
    );
    expect(limits.length).toBeGreaterThan(0);
    expect(limits[0]!.message).toContain('262144');
  });

  it('refuses a chain deeper than 32 references (E_SEMANTIC_144)', () => {
    const lines = ['const K0 = "x"'];
    for (let i = 1; i <= 40; i += 1) lines.push(`const K${i} = K${i - 1}`);
    lines.push('persona P { intent: K40 }');
    const { errors } = analysed(lines.join('\n'));
    expect(
      errors.some(
        (e) =>
          e.code === ErrorCode.SEMANTIC_NAMED_VALUE_LIMIT &&
          e.message.includes('deeper than 32')
      )
    ).toBe(true);
  });
});

describe('D4 — persona constants bind late, and composition stays monotonic', () => {
  const REVIEWER = `const Company = "Acme Corp"
persona Reviewer {
  const language = "TypeScript"
  intent: \`Review \${language} code for \${Company}\`
}
`;

  it('accepts a redefinition, override optional', () => {
    clean(`${REVIEWER}persona PythonReviewer extends Reviewer {
  const language = "Python"
}
persona JavaReviewer extends Reviewer {
  override const language = "Java"
}`);
  });

  it('refuses override with nothing inherited (E_SEMANTIC_133)', () => {
    expect(
      errorsOf('persona P { override const language = "x"\n intent: language }')
    ).toEqual([`${ErrorCode.SEMANTIC_OVERRIDE_WITHOUT_INHERITED} override`]);
  });

  it('refuses a redefinition of another type (E_SEMANTIC_130)', () => {
    expect(
      errorsOf(`${REVIEWER}persona Odd extends Reviewer { const language = 3 }`)
    ).toEqual([`${ErrorCode.SEMANTIC_REDEFINITION_CHANGES_SHAPE} language`]);
  });

  it.each([
    [
      'a constraint',
      'persona P { const language = "x"\n intent: language\n constraints { `Only ${language}` } }',
      'language',
    ],
    [
      'an expression constraint',
      'persona P { const cap = 1\n intent: "p"\n temperature: 0.5\n description: `${cap}`\n constraints { temperature <= cap } }',
      'cap',
    ],
    [
      'an ARAL section',
      'persona P { const language = "x"\n intent: language\n capabilities: { tools: ["search", language] } }',
      'language',
    ],
  ])(
    'refuses a persona constant read in %s (E_SEMANTIC_147)',
    (_where, source, text) => {
      expect(errorsOf(source)).toContain(
        `${ErrorCode.SEMANTIC_PERSONA_CONSTANT_OUT_OF_PROPERTY} ${text}`
      );
    }
  );

  it('a child that adds a constant captures nothing its parent read from the file', () => {
    // Reviewer's ${Company} is the file constant; Child's own Company is a
    // new persona constant nothing of Reviewer reads.
    const { errors } = analysed(`${REVIEWER}persona Child extends Reviewer {
  const Company = "Other"
}`);
    expect(errors.map((e) => `${e.code} ${e.text}`)).toEqual([
      `${ErrorCode.SEMANTIC_VARIABLE_WITHOUT_CONSUMER} Company`,
    ]);
  });

  it('checks an inherited property for the child, at the redefinition, naming the ancestor', () => {
    const { errors } = analysed(`persona Base {
  const voice = "formal"
  intent: "b"
  tone: voice
}
persona Loud extends Base {
  const voice = "bogus"
}`);
    expect(errors.map((e) => `${e.code} ${e.text}`)).toEqual([
      `${ErrorCode.SEMANTIC_TYPE_MISMATCH} voice`,
    ]);
    expect(errors[0]!.message).toContain("makes the inherited 'tone' of Base");
    expect(errors[0]!.message).toContain('"bogus"');
    // The span is the child's redefinition, not the parent's property.
    const parsed = parse(`persona Base {
  const voice = "formal"
  intent: "b"
  tone: voice
}
persona Loud extends Base {
  const voice = "bogus"
}`);
    if (!parsed.ok) throw new Error('parse');
    const analysis = analyze(parsed.value.program);
    if (!analysis.ok) throw new Error('analyze');
    expect(analysis.value.errors[0]!.span!.start.line).toBe(7);
  });

  it('refuses a cycle a redefinition closes, in the child (E_SEMANTIC_143)', () => {
    const { errors } = analysed(`persona Base {
  const a = \`\${b}\`
  const b = "x"
  intent: a
}
persona Child extends Base {
  const b = \`\${a}\`
}`);
    expect(
      errors.some((e) => e.code === ErrorCode.SEMANTIC_CONSTANT_CYCLE)
    ).toBe(true);
  });

  it('counts a constant read by a descendant as read (E_SEMANTIC_064)', () => {
    clean(`persona Base {
  const voice = "formal"
  intent: "b"
  tone: voice
}
persona Child extends Base { const voice = "casual" }`);
    // A redefinition nothing inherits a read of is unread.
    expect(
      errorsOf(`persona Base { intent: "b" }
persona Child extends Base { const voice = "casual" }`)
    ).toEqual([`${ErrorCode.SEMANTIC_VARIABLE_WITHOUT_CONSUMER} voice`]);
  });

  it('never reports a constant of an exported persona as unread', () => {
    clean('export persona Base { const voice = "formal"\n intent: "b" }');
  });
});
