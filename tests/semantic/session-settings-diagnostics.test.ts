/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `memory { }`, `share { }` and `cache:` refusals (E_SEMANTIC_082…086)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-020. Every context layer is off unless declared, and a declaration the
 * runtime cannot apply is refused at compile time with the span of what is
 * wrong — never ignored. Two layers are accepted with a warning because they
 * cost reproducibility or write text nobody wrote (085), and one because it
 * keeps judgements unencrypted at rest (086). Each test compares the exact
 * code, the full span (start and end) and the actionable text.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import type { PCLError } from '../../src/types';

interface Spanned {
  readonly code: string;
  /** `line:column-line:column`, 1-based. */
  readonly span: string;
  readonly message: string;
}

function spanned(error: PCLError): Spanned {
  const span = error.span!;
  return {
    code: error.code,
    span: `${span.start.line}:${span.start.column}-${span.end.line}:${span.end.column}`,
    message: error.message.split('\n')[0]!,
  };
}

function compile(source: string): {
  readonly errors: Spanned[];
  readonly warnings: Spanned[];
  readonly raw: readonly PCLError[];
} {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map(spanned)).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return {
    errors: analysis.value.errors.map(spanned),
    warnings: analysis.value.warnings.map(spanned),
    raw: [...analysis.value.errors, ...analysis.value.warnings],
  };
}

const persona = (body: string) => `persona A {\n  intent: "a"\n${body}\n}`;

describe('E_SEMANTIC_082 — a memory declaration that cannot be applied', () => {
  it('refuses a "see" that is neither own nor session, at the value', () => {
    const { errors, warnings, raw } = compile(
      persona('  memory { see: everything }')
    );
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_082',
        span: '3:17-3:27',
        message: 'memory "see" is own or session',
      },
    ]);
    expect(warnings).toEqual([]);
    expect(raw[0]!.message).toContain(
      'see: own — its own exchanges (the default); see: session — the whole session conversation'
    );
  });

  it('refuses exclude without see: session, at the list', () => {
    const { errors } = compile(persona('  memory { exclude: [B] }'));
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_082',
        span: '3:21-3:24',
        message: 'memory "exclude" only narrows a see: session view',
      },
    ]);
  });

  it('refuses a key memory does not read, at the key', () => {
    const { errors, raw } = compile(persona('  memory { window: 3 }'));
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_082',
        span: '3:12-3:18',
        message: 'memory reads no "window"',
      },
    ]);
    expect(raw[0]!.message).toContain(
      'memory reads see, exclude, dedupe, prioritize, compress, threads and store'
    );
  });

  it('refuses a child that widens its parent’s view from own to session', () => {
    const { errors } = compile(
      `persona Parent { intent: "p" }\npersona Child extends Parent {\n  intent: "c"\n  memory { see: session }\n}`
    );
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_082',
        span: '4:3-4:26',
        message:
          'Persona "Child" widens its parent’s view from own to session ("Parent")',
      },
    ]);
  });
});

describe('E_SEMANTIC_083 — a share declaration that cannot be applied', () => {
  it('refuses limit on a persona that receives nothing, at the number', () => {
    const { errors } = compile(
      persona('  share { publish: [release] limit: 5 }')
    );
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_083',
        span: '3:37-3:38',
        message:
          'share "limit" bounds what is received, and this persona receives nothing',
      },
    ]);
  });

  it('refuses a share { } that publishes and receives nothing, at the block', () => {
    const { errors, raw } = compile(persona('  share { }'));
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_083',
        span: '3:3-3:12',
        message: 'share { } publishes nothing and receives nothing',
      },
    ]);
    expect(raw[0]!.message).toContain('sharing is opt-in on both sides');
  });

  it('refuses a topic that is not a name, at the list', () => {
    const { errors } = compile(persona('  share { publish: ["x y"] }'));
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_083',
        span: '3:20-3:27',
        message: 'share "publish" is a list of topic names',
      },
    ]);
  });

  it('refuses a child that adds a topic its parent does not share', () => {
    const { errors } = compile(
      `persona Parent { intent: "p" share { publish: [a] } }\npersona Child extends Parent {\n  intent: "c"\n  share { publish: [a, b] }\n}`
    );
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_083',
        span: '4:3-4:28',
        message:
          'Persona "Child" adds publish b, which its parent does not share ("Parent")',
      },
    ]);
  });

  it('refuses a declared capability named share_knowledge beside share { publish }', () => {
    const { errors } = compile(
      `capability share_knowledge { input { a: String } output { b: String } }\n${persona('  capabilities: [share_knowledge]\n  share { publish: [release] }')}`
    );
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_083',
        span: '5:3-5:31',
        message:
          '"share_knowledge" is declared as a capability, and it is the name of the governed tool share { publish } offers',
      },
    ]);
  });
});

describe('E_SEMANTIC_084 — a cache declaration that cannot be applied', () => {
  it('refuses similar(…): similarity was removed', () => {
    const { errors, raw } = compile(
      persona('  cache: similar(threshold: 0.9)')
    );
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_084',
        span: '3:10-3:33',
        message:
          'a cache never replays by similarity: a threshold replays the answer written for a request that differs by one word (ADR-020 D9, ADR-067 D8)',
      },
    ]);
    expect(raw[0]!.message).toContain('cache: exact(ttl: 10m)');
  });

  it('refuses a ttl beyond one day', () => {
    const { errors } = compile(persona('  cache: exact(ttl: 2d)'));
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_084',
        // The ttl argument itself: `ttl: 2d`.
        span: '3:16-3:23',
        message: 'cache: exact(…) takes a ttl, a duration from 1s to 24h',
      },
    ]);
  });
});

describe('cache: equivalent(…) — what may be declared (ADR-067 D8)', () => {
  it('accepts a declared equivalence, with no warning', () => {
    const { errors, warnings } = compile(
      persona(
        '  cache: equivalent(ttl: 10m, fold: [case, space, politeness, terminal, width], ignore: ["the"], synonyms: [["summarize", "sum up"]])'
      )
    );
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('refuses an equivalence that declares nothing: that is exact', () => {
    const { errors } = compile(persona('  cache: equivalent(ttl: 10m)'));
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_084',
        span: '3:10-3:30',
        message:
          'cache: equivalent(…) declares no equivalence: with no fold, ignore or synonyms it is cache: exact',
      },
    ]);
  });

  it('refuses a fold rule outside the closed vocabulary — general NFKC is not one', () => {
    const { errors } = compile(
      persona('  cache: equivalent(ttl: 10m, fold: [nfkc])')
    );
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_084',
        span: '3:38-3:42',
        message:
          'fold is a list of case, space, politeness, terminal, width',
      },
    ]);
  });

  it('refuses a bare word where a string is expected, rather than reading 5m as a duration', () => {
    const { errors, raw } = compile(
      persona('  cache: equivalent(ttl: 10m, ignore: [the])')
    );
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_084',
        span: '3:40-3:43',
        message: 'a declared word is a string',
      },
    ]);
    expect(raw[0]!.message).toContain('Quote it');
  });

  it('refuses a word placed twice across ignore and synonyms', () => {
    const { errors } = compile(
      persona(
        '  cache: equivalent(ttl: 10m, ignore: ["the"], synonyms: [["the", "a"]])'
      )
    );
    expect(errors.map((e) => [e.code, e.message])).toEqual([
      [
        'E_SEMANTIC_084',
        '"the" is declared twice across ignore and synonyms',
      ],
    ]);
  });

  it('refuses an ignored negation (E_SEMANTIC_198)', () => {
    const { errors } = compile(
      persona('  cache: equivalent(ttl: 10m, ignore: ["not"])')
    );
    expect(errors.map((e) => [e.code, e.message])).toEqual([
      [
        'E_SEMANTIC_198',
        '"not" holds the negation "not": ignoring it, or making it interchangeable, replays the answer to a request for its opposite',
      ],
    ]);
  });

  it.each([[`["do", "don't"]`], ['["is", "isn’t"]'], ['["avec", "sans"]']])(
    'refuses a synonyms group holding a negation: %s',
    (group) => {
      const { errors } = compile(
        persona(`  cache: equivalent(ttl: 10m, synonyms: [${group}])`)
      );
      expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_198']);
    }
  );

  it.each([['high'], ['critical']])(
    'refuses cache: equivalent on a persona at risk %s (E_SEMANTIC_198)',
    (level) => {
      const { errors } = compile(
        `persona A {
  intent: "a"
  risk: ${level} because "it deploys"
  cache: equivalent(ttl: 10m, fold: [case])
}`
      );
      expect(errors.map((e) => e.code)).toContain('E_SEMANTIC_198');
    }
  );

  it('refuses it when the risk is inherited, too', () => {
    const { errors } = compile(
      `persona P {
  intent: "p"
  risk: high because "it deploys"
}
persona C extends P {
  intent: "c"
  cache: equivalent(ttl: 10m, fold: [case])
}`
    );
    expect(errors.map((e) => e.code)).toContain('E_SEMANTIC_198');
  });

  it('keeps cache: exact on a high-risk persona', () => {
    const { errors } = compile(
      `persona A {
  intent: "a"
  risk: high because "it deploys"
  cache: exact(ttl: 10m)
}`
    );
    expect(errors.map((e) => e.code)).not.toContain('E_SEMANTIC_198');
  });
});

describe('a child only narrows its parent’s cache (ADR-067 D8, U6)', () => {
  const family = (parent: string, child: string) =>
    `persona P {
  intent: "p"
${parent}
}
persona C extends P {
  intent: "c"
${child}
}`;

  it.each([
    ['a longer ttl', '  cache: exact(ttl: 5m)', '  cache: exact(ttl: 10m)'],
    [
      'equivalent under exact',
      '  cache: exact(ttl: 10m)',
      '  cache: equivalent(ttl: 10m, fold: [case])',
    ],
    ['equivalent under no cache', '', '  cache: equivalent(ttl: 10m, fold: [case])'],
    [
      'an extra fold rule',
      '  cache: equivalent(ttl: 10m, fold: [case])',
      '  cache: equivalent(ttl: 10m, fold: [case, space])',
    ],
    [
      'an extra ignored word',
      '  cache: equivalent(ttl: 10m, ignore: ["the"])',
      '  cache: equivalent(ttl: 10m, ignore: ["the", "a"])',
    ],
    [
      'a synonym group its parent does not hold',
      '  cache: equivalent(ttl: 10m, synonyms: [["summarize", "sum up"]])',
      '  cache: equivalent(ttl: 10m, synonyms: [["summarize", "outline"]])',
    ],
  ])('refuses %s', (_, parent, child) => {
    const { errors } = compile(family(parent, child));
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_084']);
    expect(errors[0]!.message).toContain('Persona "C"');
  });

  it.each([
    ['a shorter ttl', '  cache: exact(ttl: 10m)', '  cache: exact(ttl: 5m)'],
    ['exact under no cache (as before)', '', '  cache: exact(ttl: 10m)'],
    [
      'exact under equivalent',
      '  cache: equivalent(ttl: 10m, fold: [case])',
      '  cache: exact(ttl: 10m)',
    ],
    [
      'fewer rules',
      '  cache: equivalent(ttl: 10m, fold: [case, space], ignore: ["the", "a"])',
      '  cache: equivalent(ttl: 10m, fold: [case], ignore: ["the"])',
    ],
    [
      'a smaller synonym group',
      '  cache: equivalent(ttl: 10m, synonyms: [["summarize", "sum up", "outline"]])',
      '  cache: equivalent(ttl: 10m, synonyms: [["summarize", "outline"]])',
    ],
  ])('accepts %s', (_, parent, child) => {
    expect(compile(family(parent, child)).errors).toEqual([]);
  });
});

describe('E_SEMANTIC_085 — a declared layer that costs reproducibility (warning)', () => {
  it.each([
    [
      'dedupe: similar(…)',
      '  memory { dedupe: similar(0.9) }',
      '3:20-3:32',
      'dedupe: similar(…) drops messages by word-pair similarity: two answers that differ in a way the measure does not see are treated as one',
    ],
    [
      'prioritize: recency',
      '  memory { prioritize: recency }',
      '3:24-3:31',
      'prioritize: recency ranks messages by the wall clock: two runs of the same file can keep different messages',
    ],
    [
      'compress: summary(…)',
      '  memory { compress: summary(at: 0.8, keep: 10) }',
      '3:22-3:48',
      'compress: summary(…) replaces older messages by a summary PCL fabricates from their counts — marked as fabricated in the prompt, but text nobody wrote',
    ],
  ])('%s is accepted with a warning at the value', (_, body, span, message) => {
    const { errors, warnings } = compile(persona(body));
    expect(errors).toEqual([]);
    expect(warnings).toEqual([{ code: 'E_SEMANTIC_085', span, message }]);
  });
});

describe('E_SEMANTIC_086 — judgements at rest unencrypted (warning)', () => {
  it('warns at the plaintext argument and names the key to set instead', () => {
    const { errors, warnings, raw } = compile(
      persona('  memory { store: disk(retain: 30d, plaintext) }')
    );
    expect(errors).toEqual([]);
    expect(warnings).toEqual([
      {
        code: 'E_SEMANTIC_086',
        span: '3:37-3:46',
        message:
          'store: disk(…, plaintext) keeps this persona’s judgements on disk unencrypted',
      },
    ]);
    expect(raw[0]!.message).toContain('PCL_MEMORY_KEY');
  });
});

describe('every deterministic layer, declared correctly, compiles clean', () => {
  it('reports nothing for see, exclude, dedupe: exact, keywords, threads, an encrypted store, share and cache', () => {
    const { errors, warnings } = compile(
      `${persona(
        '  memory { see: session exclude: [B] dedupe: exact prioritize: keywords("x") threads: topic store: disk(retain: 30d) }\n  share { publish: [a] receive: [b] limit: 3 retain: 60d }\n  cache: exact(ttl: 10m)'
      )}\npersona B { intent: "b" }`
    );
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });
});
