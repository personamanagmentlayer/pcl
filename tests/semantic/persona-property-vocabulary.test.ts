/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a persona property is one something reads (E_SEMANTIC_138)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `y: Int = 3`, `channel: Channel.Email`, `model: "…"` (a setting since
 * ADR-048) compiled with at most a
 * warning and reached no target: every export dropped them. A persona property
 * is now a setting the runtime applies, registry metadata, an ARAL section or
 * discriminator, or one an interface the persona (or an ancestor) implements
 * declares — anything else is refused at the name, with the nearest real name.
 *
 * Each refusal is asserted by code **and** span; the accepted forms beside it
 * prove the refusal is about the name, not about the value or the type.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { parseSource, personaToDocument } from '../../src/loader';
import { ErrorCode, type PCLError } from '../../src/types';
import type * as AST from '../../src/ast';

function diagnostics(source: string): {
  errors: PCLError[];
  warnings: PCLError[];
} {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return {
    errors: [...analysis.value.errors],
    warnings: [...analysis.value.warnings],
  };
}

function only(source: string, code: string): PCLError {
  const { errors } = diagnostics(source);
  expect(errors.map((error) => error.code)).toEqual([code]);
  return errors[0]!;
}

function at(error: PCLError): [number, number] {
  if (error.span === undefined) throw new Error(`${error.code} has no span`);
  return [error.span.start.line, error.span.start.column];
}

describe('E_SEMANTIC_138 — a persona property outside the vocabulary', () => {
  it('refuses a typed custom property at its name', () => {
    const error = only(
      'persona P {\n  intent: "x"\n  y: Int = 3\n}\n',
      ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY
    );
    expect(at(error)).toEqual([3, 3]);
    expect(error.message).toContain(
      'Persona "P" declares "y", which nothing reads'
    );
    expect(error.message).toContain('metadata: { … }');
    expect(error.message).toContain('tags { }');
    expect(error.message).toContain('interface');
  });

  it('refuses an untyped custom property, with no warning beside it', () => {
    const { errors, warnings } = diagnostics(
      'persona P {\n  intent: "x"\n  seniority: "lead"\n}\n'
    );
    expect(errors.map((e) => e.code)).toEqual([
      ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY,
    ]);
    expect(warnings).toEqual([]);
  });

  it('names the nearest real property', () => {
    const error = only(
      'persona P {\n  intent: "x"\n  tonne: direct\n}\n',
      ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY
    );
    expect(error.message).toContain('did you mean "tone"?');
    expect(at(error)).toEqual([3, 3]);
  });

  it('names the nearest spelling of an alias and of registry metadata', () => {
    expect(
      only(
        'persona P {\n  intent: "x"\n  max_token: 10\n}\n',
        ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY
      ).message
    ).toContain('did you mean "max_tokens"?');
    expect(
      only(
        'persona P {\n  intent: "x"\n  verison: "1.0.0"\n}\n',
        ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY
      ).message
    ).toContain('did you mean "version"?');
  });

  it('refuses a property only an expression constraint names', () => {
    // The constraint compared a literal with a literal and checked a value
    // nothing reads: the property is refused, and the constraint with it.
    const error = only(
      'persona P {\n  intent: "x"\n  budget: 5\n  constraints { budget <= 10 }\n}\n',
      ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY
    );
    expect(at(error)).toEqual([3, 3]);
  });

  it('keeps an expression constraint over a setting', () => {
    expect(
      diagnostics(
        'persona P {\n  intent: "x"\n  max_tokens: 100\n  constraints { max_tokens <= 200 }\n}\n'
      ).errors
    ).toEqual([]);
  });

  // ADR-048: `model` (a setting) and `instructions` (the second spelling of
  // `intent`) left the refused list, each with its consumer. The guard is
  // otherwise whole: a near miss is still refused, and named.
  it('accepts `model` and `instructions`, and still refuses a near miss', () => {
    expect(
      diagnostics(
        'persona P {\n  instructions: "x"\n  model: "claude-opus"\n}\n'
      ).errors
    ).toEqual([]);
    const error = only(
      'persona P {\n  intent: "x"\n  models: "claude-opus"\n}\n',
      ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY
    );
    expect(at(error)).toEqual([3, 3]);
    expect(error.message).toContain('did you mean "model"?');
    const unread = only(
      'persona P {\n  intent: "x"\n  engine: "claude-opus"\n}\n',
      ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY
    );
    expect(unread.message).toContain('which nothing reads');
  });

  it.each([
    ['memory', 'memory: "session"', 'memory { see: session'],
    ['share', 'share: "incidents"', 'share { publish'],
    ['cache', 'cache: "10m"', 'cache: exact(ttl: 10m)'],
  ])('refuses %s written as a value, naming its form', (_name, line, form) => {
    const error = only(
      `persona P {\n  intent: "x"\n  ${line}\n}\n`,
      ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY
    );
    expect(at(error)).toEqual([3, 3]);
    expect(error.message).toContain(form);
  });

  it('refuses a member written as a property, naming the member forms', () => {
    const error = only(
      'persona P {\n  intent: "x"\n  verify: "output.no-secrets"\n}\n',
      ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY
    );
    expect(error.message).toContain("'verify' is a member with its own form");
    expect(error.message).toContain('verify { name: "verifier.id" }');
  });

  it('refuses a property valued by an enum member, by its name alone', () => {
    // The enum member resolves (no E_TYPE_*): the refusal is the name's.
    const error = only(
      'enum Channel { Email, Sms }\npersona P {\n  intent: "x"\n  channel: Channel.Email\n}\n',
      ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY
    );
    expect(at(error)).toEqual([4, 3]);
  });

  it('refuses the custom properties a child declares, not the parent’s settings', () => {
    const { errors } = diagnostics(
      'persona Base {\n  intent: "x"\n  tone: direct\n}\n' +
        'persona Child extends Base {\n  tone: formal\n  extra: 1\n}\n'
    );
    expect(errors.map((e) => [e.code, at(e)])).toEqual([
      [ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY, [7, 3]],
    ]);
  });
});

describe('the vocabulary accepts what something reads', () => {
  it('accepts every setting, alias, registry key, section and discriminator', () => {
    const source = `persona P {
  intent: "x"
  tone: direct
  depth: thorough
  verbosity: concise
  output_format: json
  temperature: 0.2
  max_tokens: 100
  prompt_cache: true
  provider: anthropic
  lock: "sealed for audit"
  name: "Display"
  version: "1.0.0"
  description: "d"
  author: "a"
  authorEmail: "a@example.org"
  organization: "o"
  license: "MIT"
  slug: "p"
  schema: "aral.persona.v1"
  metadata: { id: "p", name: "P", version: "1.0.0" }
}
persona Q {
  intent: "y"
  outputFormat: json
  maxTokens: 100
  tier: deep
}
`;
    const { errors } = diagnostics(source);
    expect(
      errors.filter(
        (error) => error.code === ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY
      )
    ).toEqual([]);
  });

  it('accepts a property an implemented interface declares, typed or not', () => {
    expect(
      diagnostics(
        'interface Scored { score: Int\n  label?: String }\n' +
          'persona P implements Scored {\n  intent: "x"\n  score: Int = 3\n  label: "gold"\n}\n'
      ).errors
    ).toEqual([]);
  });

  it('accepts one declared by an interface an ancestor implements', () => {
    expect(
      diagnostics(
        'interface Scored { score: Int }\n' +
          'persona Base implements Scored {\n  intent: "x"\n  score: 1\n}\n' +
          'persona Child extends Base {\n  score: 2\n}\n'
      ).errors
    ).toEqual([]);
  });

  it('accepts one declared through an interface’s extends', () => {
    expect(
      diagnostics(
        'interface Ranked { rank: Int }\ninterface Scored extends Ranked { score: Int }\n' +
          'persona P implements Scored {\n  intent: "x"\n  score: 1\n  rank: 2\n}\n'
      ).errors
    ).toEqual([]);
  });

  it('accepts an enum member where an interface declares the enum', () => {
    expect(
      diagnostics(
        'enum Channel { Email, Sms }\ninterface Notified { channel: Channel }\n' +
          'persona P implements Notified {\n  intent: "x"\n  channel: Channel.Email\n}\n'
      ).errors
    ).toEqual([]);
  });

  it('refuses an interface property written with a type and no value', () => {
    const error = only(
      'interface Scored { score: Int }\npersona P implements Scored {\n  intent: "x"\n  score: Int\n}\n',
      ErrorCode.SEMANTIC_TYPE_MISMATCH
    );
    expect(error.message).toContain("Property 'score' has a type and no value");
    expect(at(error)).toEqual([4, 3]);
  });

  it('refuses a name an interface declares when the persona does not implement it', () => {
    only(
      'interface Scored { score: Int }\npersona P {\n  intent: "x"\n  score: 3\n}\n',
      ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY
    );
  });
});

describe('context — the conversation a persona carries, as a file setting', () => {
  it('accepts each size', () => {
    for (const size of ['minimal', 'compact', 'standard', 'full']) {
      expect(
        diagnostics(`persona P {\n  intent: "x"\n  context: ${size}\n}\n`)
          .errors
      ).toEqual([]);
    }
  });

  it('refuses a size outside the vocabulary, at the value', () => {
    const error = only(
      'persona P {\n  intent: "x"\n  context: huge\n}\n',
      ErrorCode.SEMANTIC_TYPE_MISMATCH
    );
    expect(at(error)).toEqual([3, 12]);
    expect(error.message).toContain(
      'expected one of minimal, compact, standard, full'
    );
  });
});

describe('E_SEMANTIC_106 — the optional marker on a persona property', () => {
  it.each([
    ['a setting', 'tone?: direct'],
    ['an interface property', 'score?: 3'],
  ])('refuses it on %s, at the name', (_case, line) => {
    const error = only(
      `interface Scored { score?: Int }\npersona P implements Scored {\n  intent: "x"\n  ${line}\n}\n`,
      ErrorCode.SEMANTIC_MODIFIER_REFUSED
    );
    expect(at(error)).toEqual([4, 3]);
    expect(error.message).toContain("with '?', and nothing reads the marker");
  });
});

describe('E_SEMANTIC_104 — a persona property declared twice', () => {
  it('refuses one spelling twice, at the second', () => {
    const error = only(
      'persona P {\n  intent: "x"\n  tone: direct\n  tone: formal\n}\n',
      ErrorCode.SEMANTIC_DUPLICATE_DECLARATION
    );
    expect(at(error)).toEqual([4, 3]);
    expect(error.message).toMatch(/^Persona "P" declares 'tone' twice\n/);
  });

  it.each([
    ['max_tokens: 10', 'maxTokens: 20', 'max_tokens'],
    ['outputFormat: json', 'output_format: yaml', 'output_format'],
    [
      'max_capability_rounds: 2',
      'maxCapabilityRounds: 3',
      'max_capability_rounds',
    ],
  ])(
    'refuses both spellings of one setting (%s, %s)',
    (first, second, setting) => {
      // A capability, so a bound on its rounds is not itself refused.
      const error = only(
        'capability Ping { output { ok: Bool } }\n' +
          `persona P {\n  intent: "x"\n  capabilities: [Ping]\n  ${first}\n  ${second}\n}\n`,
        ErrorCode.SEMANTIC_DUPLICATE_DECLARATION
      );
      expect(at(error)).toEqual([6, 3]);
      expect(error.message).toContain(`declares '${setting}' twice`);
      expect(error.message).toContain('two spellings of one setting');
    }
  );
});

describe('a document is held to the same vocabulary', () => {
  function documentErrors(document: string, format: 'json' | 'yaml') {
    const read = parseSource(document, { format });
    if (!read.ok) throw new Error('parseSource() is expected to return Ok');
    expect(read.value.errors).toEqual([]);
    const analysis = analyze(read.value.program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    return analysis.value.errors.map((error) => error.code);
  }

  it('refuses a custom property carried under properties:', () => {
    expect(
      documentErrors(
        JSON.stringify({
          name: 'P',
          intent: 'x',
          properties: { y: 'Int = 3' },
        }),
        'json'
      )
    ).toEqual([ErrorCode.SEMANTIC_UNKNOWN_PERSONA_PROPERTY]);
  });

  it('refuses a properties: entry that is not one property’s source', () => {
    for (const source of ['3\n  extra: 4', '@deprecated 3', '']) {
      const read = parseSource(
        JSON.stringify({ name: 'P', intent: 'x', properties: { y: source } }),
        { format: 'json' }
      );
      if (!read.ok) throw new Error('parseSource() is expected to return Ok');
      expect(read.value.errors.map((error) => error.code)).toEqual([
        ErrorCode.PARSE_INVALID_FIELD_TYPE,
      ]);
    }
  });

  it('refuses a top-level key outside the schema, naming the known ones', () => {
    const read = parseSource('name: P\nintent: x\nseniority: lead\n', {
      format: 'yaml',
    });
    if (!read.ok) throw new Error('parseSource() is expected to return Ok');
    expect(read.value.errors.map((error) => error.code)).toEqual([
      ErrorCode.PARSE_UNKNOWN_FIELD,
    ]);
  });

  it('reads an interface property back, so the persona still implements it', () => {
    const parsed = parse(
      'interface Scored { score: Int }\npersona P implements Scored {\n  intent: "x"\n  score: Int = 3\n}\n'
    );
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    const persona = parsed.value.program.statements.find(
      (s) => s.kind === 'PersonaDeclaration'
    ) as AST.PersonaDeclaration;
    const document = personaToDocument(persona);
    expect(document.properties).toEqual({ score: 'Int = 3' });
  });
});
