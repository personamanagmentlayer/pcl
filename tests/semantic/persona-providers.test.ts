/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `providers { }`, and the five things it refuses (ADR-011)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `archive/PCL-ROADMAP.md` announced multi-LLM routing, ponderation, cascade,
 * ensemble and aggregation as shipped in v2.1. None of it existed — the field it
 * named, `llm_config`, does not appear anywhere in `src/`. ADR-011 replaces that
 * claim with three named mechanisms, and this file is the half that says no.
 *
 * Every refusal here is decidable from the file, which is why each is an error
 * rather than a mode guessed for the author. The one thing the analyzer cannot
 * know is whether the host registered a provider by that name: that is resolved
 * at load, fail-closed, exactly as `tier` and a verifier id already are
 * (ADR-011 D2).
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode } from '../../src/types';
import type { PCLError } from '../../src/types';

function diagnose(source: string): readonly PCLError[] {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(
    parsed.value.errors.map((error) => error.message),
    'the parser accepts every combination; contradictions belong to the analyzer'
  ).toEqual([]);

  const result = analyze(parsed.value.program);
  return result.ok ? result.value.errors : result.error;
}

function codes(errors: readonly PCLError[]): readonly string[] {
  return errors.map((error) => error.code);
}

/** A judge with nothing of its own: a persona, never an ensemble. */
const JUDGE = 'persona Arbiter { intent: "reconcile the candidates" }';

describe('the mechanism a block declares', () => {
  it('accepts a fallback chain: sources in order, with an ordering and retries', () => {
    expect(
      codes(
        diagnose(
          'persona A { intent: "a" providers { anthropic, openai, bedrock  order: fastest  retries: 2 } }'
        )
      )
    ).toEqual([]);
  });

  it('accepts routing: one source chosen per request by a rule', () => {
    expect(
      codes(
        diagnose(
          'persona A { intent: "a" providers { anthropic, openai  route: latency } }'
        )
      )
    ).toEqual([]);
  });

  it('accepts an ensemble with a judge, weights and a quorum', () => {
    expect(
      codes(
        diagnose(
          `${JUDGE}\npersona A { intent: "a" providers { anthropic: 0.7  openai: 0.3  fuse: judge(Arbiter)  quorum: 0.7 } }`
        )
      )
    ).toEqual([]);
  });

  it('accepts an ensemble with no weights at all, which means equal ones', () => {
    expect(
      codes(
        diagnose(
          `${JUDGE}\npersona A { intent: "a" providers { anthropic, openai  fuse: judge(Arbiter) } }`
        )
      )
    ).toEqual([]);
  });

  it('refuses routing and a fusion together (E_SEMANTIC_037)', () => {
    // Routing picks one source, an ensemble calls them all: declaring both
    // describes no behaviour, so neither can be guessed.
    const errors = diagnose(
      `${JUDGE}\npersona A { intent: "a" providers { route: cost  anthropic: 0.5  openai: 0.5  fuse: judge(Arbiter) } }`
    );

    expect(codes(errors)).toContain(ErrorCode.SEMANTIC_PROVIDERS_MODE_CONFLICT);
    expect(errors[0]?.message).toContain('routing picks one provider');
  });
});

describe('a setting written twice (E_SEMANTIC_038, ADR-067 D13)', () => {
  // `route: cost  route: latency` used to keep `latency` without a word.
  it.each([
    ['route', 'providers { a, b  route: cost  route: latency }', '1:56-1:61'],
    [
      'order',
      'providers { a, b  order: fastest  order: sequential }',
      '1:59-1:64',
    ],
    ['retries', 'providers { a, b  retries: 1  retries: 2 }', '1:55-1:62'],
  ])('refuses %s written twice, at the second one', (key, block, span) => {
    const parsed = parse(`persona A { intent: "a" ${block} }`);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    const refused = parsed.value.errors.map((e) => ({
      code: e.code,
      span: `${e.span!.start.line}:${e.span!.start.column}-${e.span!.end.line}:${e.span!.end.column}`,
      message: e.message.split('\n')[0],
    }));
    expect(refused).toEqual([
      {
        code: ErrorCode.SEMANTIC_PROVIDERS_KEY_WITHOUT_CONSUMER,
        span,
        message: `providers { } declares ${key} twice, and only one can apply`,
      },
    ]);
  });
});

describe('a key nothing in this mode consumes (E_SEMANTIC_038)', () => {
  // A weight that weighs nothing reads exactly like a weight that works. This
  // is the defect class the whole repository is built against, so the keys are
  // refused rather than ignored.
  it.each([
    [
      'a weight with no fusion to apply it',
      'persona A { intent: "a" providers { anthropic: 0.7  openai: 0.3 } }',
    ],
    [
      'a quorum with no fusion to reach',
      'persona A { intent: "a" providers { anthropic  quorum: 0.5 } }',
    ],
    [
      'an ordering where an ensemble calls everyone',
      `${JUDGE}\npersona A { intent: "a" providers { a: 0.5  b: 0.5  order: fastest  fuse: judge(Arbiter) } }`,
    ],
    [
      'an ordering where routing chooses one',
      'persona A { intent: "a" providers { a, b  order: fastest  route: cost } }',
    ],
  ])('refuses %s', (_label, source) => {
    expect(codes(diagnose(source))).toContain(
      ErrorCode.SEMANTIC_PROVIDERS_KEY_WITHOUT_CONSUMER
    );
  });

  it.each([
    [
      'an unknown ordering',
      'persona A { intent: "a" providers { a  order: nonsense } }',
    ],
    [
      'an unknown route',
      'persona A { intent: "a" providers { a  route: nonsense } }',
    ],
    [
      'the same provider twice',
      'persona A { intent: "a" providers { anthropic, anthropic } }',
    ],
    [
      'more sources than the bound',
      'persona A { intent: "a" providers { a, b, c, d, e, f } }',
    ],
    [
      'retries beyond the bound',
      'persona A { intent: "a" providers { a  retries: 99 } }',
    ],
    [
      'a quorum that is not a share',
      `${JUDGE}\npersona A { intent: "a" providers { a: 1.0  fuse: judge(Arbiter)  quorum: 4 } }`,
    ],
  ])('refuses %s', (_label, source) => {
    expect(codes(diagnose(source))).toContain(
      ErrorCode.SEMANTIC_PROVIDERS_KEY_WITHOUT_CONSUMER
    );
  });

  it('bounds the sources because every one of them is called', () => {
    const errors = diagnose(
      'persona A { intent: "a" providers { a, b, c, d, e, f } }'
    );
    expect(errors[0]?.message).toContain('cost multiplier');
  });
});

describe('weights and a vote have to add up (E_SEMANTIC_039)', () => {
  it('refuses weights that do not sum to 1', () => {
    const errors = diagnose(
      `${JUDGE}\npersona A { intent: "a" providers { a: 0.7  b: 0.9  fuse: judge(Arbiter) } }`
    );

    expect(codes(errors)).toContain(ErrorCode.SEMANTIC_PROVIDERS_INVALID_VOTE);
    expect(errors[0]?.message).toContain('not 1');
  });

  it('accepts 0.7 + 0.3, which is not exactly 1 in binary floating point', () => {
    // Refusing the most obvious thing a user writes would make the language
    // unusable, so the sum is checked within an epsilon.
    expect(
      codes(
        diagnose(
          `${JUDGE}\npersona A { intent: "a" providers { a: 0.7  b: 0.3  fuse: judge(Arbiter) } }`
        )
      )
    ).toEqual([]);
  });

  it('refuses weighting some sources and not others', () => {
    // Once the others are explicit, a missing weight has no defensible default.
    expect(
      codes(
        diagnose(
          `${JUDGE}\npersona A { intent: "a" providers { a: 0.7  b  fuse: judge(Arbiter) } }`
        )
      )
    ).toContain(ErrorCode.SEMANTIC_PROVIDERS_INVALID_VOTE);
  });

  it('refuses a weight of zero or less', () => {
    expect(
      codes(
        diagnose(
          `${JUDGE}\npersona A { intent: "a" providers { a: 1.0  b: 0.0  fuse: judge(Arbiter) } }`
        )
      )
    ).toContain(ErrorCode.SEMANTIC_PROVIDERS_INVALID_VOTE);
  });

  it('refuses a vote with fewer than two options', () => {
    const errors = diagnose(
      'persona A { intent: "a" providers { a: 1.0  fuse: weighted_vote(only) } }'
    );

    expect(codes(errors)).toContain(ErrorCode.SEMANTIC_PROVIDERS_INVALID_VOTE);
    expect(errors[0]?.message).toContain('option');
  });

  it('refuses a duplicate option, which would split one vote in two', () => {
    expect(
      codes(
        diagnose(
          'persona A { intent: "a" providers { a: 1.0  fuse: weighted_vote(yes, yes) } }'
        )
      )
    ).toContain(ErrorCode.SEMANTIC_PROVIDERS_INVALID_VOTE);
  });

  it('accepts a vote over a declared vocabulary', () => {
    expect(
      codes(
        diagnose(
          'persona A { intent: "a" providers { a: 0.5  b: 0.5  fuse: weighted_vote(approve, reject, needs_work) } }'
        )
      )
    ).toEqual([]);
  });
});

describe('the judge is a persona, and never an ensemble', () => {
  it('refuses a judge the program does not declare (E_SEMANTIC_040)', () => {
    const errors = diagnose(
      'persona A { intent: "a" providers { a: 1.0  fuse: judge(Nobody) } }'
    );

    expect(codes(errors)).toContain(ErrorCode.SEMANTIC_PROVIDERS_UNKNOWN_JUDGE);
    // A judge produces the text that leaves the persona, so it carries a
    // contract — which a model id cannot.
    expect(errors[0]?.message).toContain('never a model id');
  });

  it('refuses a judge that is itself an ensemble (E_SEMANTIC_041)', () => {
    // No arc leaves a judge, so depth is exactly two and a cycle is impossible
    // by construction rather than detected — and a send costs an exact N + 1.
    const errors = diagnose(
      `persona Arbiter { intent: "j" providers { p: 1.0  fuse: weighted_vote(a, b) } }
persona A { intent: "a" providers { x: 1.0  fuse: judge(Arbiter) } }`
    );

    expect(codes(errors)).toContain(
      ErrorCode.SEMANTIC_PROVIDERS_JUDGE_IS_ENSEMBLE
    );
  });

  it('refuses a judge that is an ensemble only by inheritance', () => {
    // The check runs on the **effective** persona: `extends` inherits blocks
    // (ADR-010 D3), so a judge can be an ensemble with no line of its own
    // declaration saying so. Checking the declaration would miss this.
    const errors = diagnose(
      `persona Base { intent: "b" providers { p: 1.0  fuse: weighted_vote(a, b) } }
persona Arbiter extends Base { intent: "j" }
persona A { intent: "a" providers { x: 1.0  fuse: judge(Arbiter) } }`
    );

    expect(codes(errors)).toContain(
      ErrorCode.SEMANTIC_PROVIDERS_JUDGE_IS_ENSEMBLE
    );
    expect(
      errors.find(
        (error) => error.code === ErrorCode.SEMANTIC_PROVIDERS_JUDGE_IS_ENSEMBLE
      )?.message
    ).toContain('inherited from its parent');
  });

  it('refuses a persona that judges itself', () => {
    const errors = diagnose(
      'persona A { intent: "a" providers { x: 1.0  fuse: judge(A) } }'
    );

    // Caught by the same rule, with no special case: a judge that fused would
    // be an ensemble.
    expect(codes(errors)).toContain(
      ErrorCode.SEMANTIC_PROVIDERS_JUDGE_IS_ENSEMBLE
    );
    expect(errors[0]?.message).toContain('its own judge');
  });

  it('accepts a judge that extends a persona with no fusion', () => {
    expect(
      codes(
        diagnose(
          `persona Base { intent: "b" tone: formal }
persona Arbiter extends Base { intent: "j" }
persona A { intent: "a" providers { x: 1.0  fuse: judge(Arbiter) } }`
        )
      )
    ).toEqual([]);
  });
});

describe('a providers block is inherited, and overrides whole', () => {
  it('lets a child replace its parent block rather than merge with it', () => {
    // Merging two blocks would mean merging weights and modes, which describes
    // nothing — so the nearest declaration wins entirely. If both were kept,
    // the child would declare two mechanisms and E_SEMANTIC_037 would fire.
    expect(
      codes(
        diagnose(
          `persona Base { intent: "b" providers { a, b  route: cost } }
persona Child extends Base { intent: "c" providers { a, b, c  order: fastest } }`
        )
      )
    ).toEqual([]);
  });
});
