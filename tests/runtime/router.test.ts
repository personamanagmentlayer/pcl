/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the declarative router (ADR-018, phase 21)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `router { }` was promised by four documents, each teaching a different
 * construct — tag tables, `condition: complexity > 0.8`, confidence
 * thresholds, skill-loading routers — and the compiler answered
 * `E_PARSE_001: Unexpected token: COLON`.
 *
 * What is built is the narrowed design ADR-018 adopted, and the narrowing is
 * the point:
 *
 *  - **metadata only** (`topic`, `tags`, `priority`). `complexity` and
 *    `confidence` are produced by nothing in PCL, so a predicate reading them
 *    would read nothing — the standing lesson of `response.confidence`, which
 *    escalation triggers leaned on and which never existed;
 *  - **a target is a persona or a team**, never a skill: a table that loaded a
 *    different skill set per message would make a governed persona a different
 *    persona on each request, decided by caller-supplied data (ADR-009 D5);
 *  - **total** — `fallback` is mandatory, so a router that compiles always
 *    names someone;
 *  - **decidable** — predicates are set memberships rather than expressions,
 *    which is what lets the analyzer refuse a rule that can never fire;
 *  - **pure** — `route()` reads no clock, no history and no model.
 */

import { generateMarkdown } from '../../src/codegen';
import { createRuntime } from '../../src/runtime';
import { analyze } from '../../src/semantic';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { ErrorCode } from '../../src/types';
import { parseAnalysed, itByHost, hostVouched } from '../helpers/analysed';

const PERSONAS = `persona DEV { intent: "code" provider: anthropic }
persona ANALYST { intent: "data" provider: anthropic }
persona GENERAL { intent: "general" provider: anthropic }
team Panel { members: [DEV, ANALYST] merge: consensus }
`;

function program(source: string) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

function check(router: string) {
  const result = analyze(program(PERSONAS + router));
  if (!result.ok) throw new Error('analyze() is expected to return Ok');
  return {
    codes: result.value.errors.map((e) => e.code),
    messages: result.value.errors.map((e) => e.message),
  };
}

function runtimeWith(router: string) {
  const runtime = createRuntime({
    providers: new Map([
      [
        'anthropic',
        new ScriptedProvider({
          name: 'anthropic',
          script: {
            DEV: [{ content: 'dev answers' }],
            ANALYST: [{ content: 'analyst answers' }],
            GENERAL: [{ content: 'general answers' }],
          },
        }),
      ],
    ]),
  });
  runtime.load(program(PERSONAS + router));
  for (const name of ['DEV', 'ANALYST', 'GENERAL']) runtime.activate(name);
  return runtime;
}

const SUPPORT = `router Support {
  rules: [
    { priority: urgent, tags: ["incident"], route: Panel },
    { tags: ["code", "debug"],              route: DEV },
    { topic: ["billing", "invoice"],        route: ANALYST }
  ]
  fallback: GENERAL
}`;

// ═══════════════════════════════════════════════════════════════════════════════
//                                  DISPATCH
// ═══════════════════════════════════════════════════════════════════════════════

describe('route()', () => {
  const runtime = runtimeWith(SUPPORT);
  const decide = (metadata: Record<string, unknown>) => {
    const decision = runtime.route('Support', metadata);
    if (!decision.ok) throw decision.error;
    return decision.value;
  };

  it('takes the first matching rule, in textual order', () => {
    expect(decide({ priority: 'urgent', tags: ['incident'] })).toMatchObject({
      target: 'Panel',
      targetKind: 'team',
      rule: 0,
    });
  });

  it('requires every predicate of a rule to match', () => {
    // Rule 0 wants `priority: urgent` AND the `incident` tag.
    expect(decide({ tags: ['incident'] }).rule).not.toBe(0);
  });

  it('reads tags as any-of: one listed tag is enough (ADR-018 D3, amended)', () => {
    // User decision 2026-12-16: `tags: [...]` matches a request that carries
    // at least one of the listed tags. It used to require all of them.
    expect(decide({ tags: ['code', 'debug'] })).toMatchObject({
      target: 'DEV',
      rule: 1,
    });
    expect(decide({ tags: ['code'] })).toMatchObject({
      target: 'DEV',
      rule: 1,
    });
    expect(decide({ tags: ['debug'] })).toMatchObject({
      target: 'DEV',
      rule: 1,
    });
    // An unlisted tag beside a listed one does not prevent the match.
    expect(decide({ tags: ['unrelated', 'debug'] }).rule).toBe(1);
  });

  it('falls back when the request carries none of the listed tags', () => {
    expect(decide({ tags: ['weather'] })).toMatchObject({
      target: 'GENERAL',
      rule: null,
    });
    // An empty tag list carries nothing, so it matches no tag predicate.
    expect(decide({ tags: [] })).toMatchObject({
      target: 'GENERAL',
      rule: null,
    });
  });

  it('compares tags exactly, unlike topics', () => {
    expect(decide({ tags: ['Code'] }).rule).toBeNull();
  });

  it('keeps a rule a conjunction across fields under the any-of tag reading', () => {
    // Rule 0 wants `priority: urgent` AND one of its tags; the tag alone and
    // the priority alone each fall through to a later rule or the fallback.
    expect(decide({ priority: 'urgent', tags: ['incident'] }).rule).toBe(0);
    expect(decide({ priority: 'normal', tags: ['incident'] }).rule).toBeNull();
    expect(decide({ priority: 'urgent', tags: ['code'] }).rule).toBe(1);
  });

  it('reads topic as any-of, because the field holds one value', () => {
    expect(decide({ topic: 'billing' }).target).toBe('ANALYST');
    expect(decide({ topic: 'invoice' }).target).toBe('ANALYST');
  });

  it('matches a topic case-insensitively, as delegate already does', () => {
    expect(decide({ topic: 'Billing' }).target).toBe('ANALYST');
  });

  it('falls back when no rule matches, and says so', () => {
    // `rule: null` is the fact a trace cannot reconstruct: "no rule matched"
    // and "rule 3 matched" are different things to know.
    expect(decide({})).toMatchObject({ target: 'GENERAL', rule: null });
    expect(decide({ topic: 'weather' }).rule).toBeNull();
  });

  it('never matches a predicate over an absent field', () => {
    expect(decide({ priority: 'urgent' }).rule).toBeNull();
  });

  it('is pure: the same request decides the same way, every time', () => {
    // The property the whole design was narrowed for (ADR-018 D7).
    const first = JSON.stringify(decide({ tags: ['code', 'debug'] }));
    for (let attempt = 0; attempt < 50; attempt++) {
      expect(JSON.stringify(decide({ tags: ['code', 'debug'] }))).toBe(first);
    }
  });

  it('refuses an unknown router by name, and lists the loaded ones', () => {
    const decision = runtime.route('Nope', {});
    expect(decision.ok).toBe(false);
    expect(!decision.ok && decision.error.message).toContain(
      'Loaded routers: Support'
    );
  });
});

describe('route() on several listed tags, as a support desk writes it', () => {
  // The case that surfaced the defect: `tags: ["billing"]` alone reached
  // TriageAgent (rule null) because the rule required both tags.
  const runtime = createRuntime({});
  runtime.load(
    program(`persona BillingSupport { intent: "billing" }
persona TriageAgent { intent: "triage" }
router SupportRouter {
  rules: [
    { tags: ["billing", "payment"], route: BillingSupport }
  ]
  fallback: TriageAgent
}`)
  );
  const decide = (metadata: Record<string, unknown>) => {
    const decision = runtime.route('SupportRouter', metadata);
    if (!decision.ok) throw decision.error;
    return decision.value;
  };

  it.each([[['billing']], [['payment']], [['billing', 'payment']]])(
    'routes %j to BillingSupport by rule 0',
    (tags) => {
      expect(decide({ tags })).toMatchObject({
        target: 'BillingSupport',
        rule: 0,
      });
    }
  );

  it.each([[{ tags: ['shipping'] }], [{ tags: [] }], [{}]])(
    'falls back to TriageAgent for %j',
    (metadata) => {
      expect(decide(metadata)).toMatchObject({
        target: 'TriageAgent',
        rule: null,
      });
    }
  );

  it('is documented by the Markdown target in the words route() applies', () => {
    const markdown = generateMarkdown(
      program(`persona BillingSupport { intent: "billing" }
persona TriageAgent { intent: "triage" }
router SupportRouter {
  rules: [ { tags: ["billing", "payment"], route: BillingSupport } ]
  fallback: TriageAgent
}`)
    );
    expect(markdown).toContain(
      '| 1 | carries at least one of `billing`, `payment` | BillingSupport |'
    );
    expect(markdown).not.toContain('carries all of');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                                  sendVia
// ═══════════════════════════════════════════════════════════════════════════════

describe('sendVia()', () => {
  it('sends to the selected persona and emits the decision', async () => {
    const runtime = runtimeWith(SUPPORT);
    const selected: unknown[] = [];
    runtime.on((event) => {
      if (event.type === 'router:selected') selected.push(event);
    });

    const answer = await runtime.sendVia('Support', 'why is this broken', {
      tags: ['code', 'debug'],
    });

    expect(answer.ok).toBe(true);
    expect(answer.ok && answer.value.content).toBe('dev answers');
    expect(selected).toEqual([
      {
        type: 'router:selected',
        router: 'Support',
        target: 'DEV',
        targetKind: 'persona',
        rule: 1,
      },
    ]);
  });

  it('errs rather than substituting when the target cannot answer', async () => {
    const runtime = runtimeWith(SUPPORT);
    runtime.deactivate('DEV');

    // A routing table whose target is quietly replaced is a suggestion.
    const answer = await runtime.sendVia('Support', 'x', {
      tags: ['code', 'debug'],
    });
    expect(answer.ok).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                            WHAT THE ANALYZER REFUSES
// ═══════════════════════════════════════════════════════════════════════════════

describe('the analyzer', () => {
  it('accepts a well-formed router', () => {
    expect(check(SUPPORT).codes).toEqual([]);
  });

  it('refuses a router with no fallback — dispatch must be total', () => {
    const { codes, messages } = check(
      'router R {\n  rules: [ { tags: ["code"], route: DEV } ]\n}'
    );
    expect(codes).toEqual([ErrorCode.SEMANTIC_ROUTER_WITHOUT_FALLBACK]);
    expect(messages[0]).toContain('would reach nobody');
  });

  it.each([
    ['no rule at all', 'router R {\n  rules: []\n  fallback: GENERAL\n}'],
    [
      'a rule with no predicate, which makes everything after it dead',
      'router R {\n  rules: [ { route: DEV } ]\n  fallback: GENERAL\n}',
    ],
    [
      'rules declared twice',
      'router R {\n  rules: [ { topic: "a", route: DEV } ]\n  rules: [ { topic: "b", route: DEV } ]\n  fallback: GENERAL\n}',
    ],
  ])('refuses %s', (_label, source) => {
    expect(check(source).codes).toContain(ErrorCode.SEMANTIC_ROUTER_MALFORMED);
  });

  it('refuses a target that is not a persona or a team', () => {
    expect(
      check(
        'router R {\n  rules: [ { topic: "a", route: NOPE } ]\n  fallback: GENERAL\n}'
      ).codes
    ).toContain(ErrorCode.SEMANTIC_ROUTER_UNKNOWN_TARGET);
  });

  it('refuses a router that routes to a router, by its own sentence', () => {
    // Depth is exactly one, so a cycle is impossible by construction rather
    // than detected — the argument that forbids a judge from being an
    // ensemble (ADR-011 D7).
    const { codes, messages } = check(
      'router S {\n  rules: [ { topic: "a", route: DEV } ]\n  fallback: GENERAL\n}\n' +
        'router R {\n  rules: [ { topic: "b", route: S } ]\n  fallback: GENERAL\n}'
    );
    expect(codes).toContain(ErrorCode.SEMANTIC_ROUTER_UNKNOWN_TARGET);
    expect(messages.join('\n')).toContain('which is a router');
  });

  it.each([
    [
      'an unknown field',
      '{ complexity: ["high"], route: DEV }',
      'not a routing field',
    ],
    [
      'a value outside the vocabulary',
      '{ priority: critical, route: DEV }',
      'not a priority',
    ],
  ])('refuses %s', (_label, rule, expected) => {
    const { codes, messages } = check(
      `router R {\n  rules: [ ${rule} ]\n  fallback: GENERAL\n}`
    );
    expect(codes).toContain(ErrorCode.SEMANTIC_ROUTER_UNKNOWN_FIELD);
    expect(messages.join('\n')).toContain(expected);
  });

  it('refuses a rule that can never fire', () => {
    // Under the any-of reading, listing more tags matches more messages:
    // every request carrying `code` already matched rule 1.
    const { codes, messages } = check(
      'router R {\n  rules: [\n    { tags: ["code", "debug"], route: ANALYST },\n    { tags: ["code"], route: DEV }\n  ]\n  fallback: GENERAL\n}'
    );
    expect(codes).toEqual([ErrorCode.SEMANTIC_ROUTER_UNREACHABLE_RULE]);
    expect(messages[0]).toContain('rule 1 matches every request it matches');
  });

  it('accepts the same two rules in the order that makes both reachable', () => {
    // A request tagged only `debug` skips rule 1 and reaches rule 2.
    expect(
      check(
        'router R {\n  rules: [\n    { tags: ["code"], route: DEV },\n    { tags: ["code", "debug"], route: ANALYST }\n  ]\n  fallback: GENERAL\n}'
      ).codes
    ).toEqual([]);
  });

  it('accepts overlapping tag lists that neither contains', () => {
    // `debug` reaches rule 2 alone; `code` reaches rule 1 alone.
    expect(
      check(
        'router R {\n  rules: [\n    { tags: ["code", "review"], route: DEV },\n    { tags: ["code", "debug"], route: ANALYST }\n  ]\n  fallback: GENERAL\n}'
      ).codes
    ).toEqual([]);
  });

  it('reads a field written twice in one rule as the runtime does: both hold', () => {
    // The runtime needs `x` AND `y`, so a `y`-only request skips rule 1 and
    // reaches rule 2. The check once kept only the last predicate, read
    // rule 1 as `tags: ["y"]` and refused rule 2 as unreachable.
    const router =
      'router R {\n  rules: [\n    { tags: ["x"], tags: ["y"], route: DEV },\n    { tags: ["y"], route: ANALYST }\n  ]\n  fallback: GENERAL\n}';
    expect(check(router).codes).toEqual([]);
    const runtime = runtimeWith(router);
    const decision = runtime.route('R', { tags: ['y'] });
    expect(decision.ok && decision.value).toMatchObject({
      target: 'ANALYST',
      rule: 1,
    });
    expect(runtime.route('R', { tags: ['x', 'y'] })).toMatchObject({
      ok: true,
      value: { target: 'DEV', rule: 0 },
    });
  });

  it('still refuses a rule the twice-constrained earlier rule does subsume', () => {
    // Rule 2 needs one of `x` and also `y`: every such request carries `y`,
    // which rule 1 (`y` or `z`) already matches.
    expect(
      check(
        'router R {\n  rules: [\n    { tags: ["y", "z"], route: DEV },\n    { tags: ["x"], tags: ["y"], route: ANALYST }\n  ]\n  fallback: GENERAL\n}'
      ).codes
    ).toEqual([ErrorCode.SEMANTIC_ROUTER_UNREACHABLE_RULE]);
  });

  it('agrees with the runtime on what the analyzer accepted', () => {
    // The subsumption the analyzer decides must be the one route() applies:
    // the accepted order really does reach rule 2 on a `debug`-only request.
    const runtime = runtimeWith(
      'router R {\n  rules: [\n    { tags: ["code"], route: DEV },\n    { tags: ["code", "debug"], route: ANALYST }\n  ]\n  fallback: GENERAL\n}'
    );
    const decide = (tags: string[]) => {
      const decision = runtime.route('R', { tags });
      if (!decision.ok) throw decision.error;
      return decision.value;
    };
    expect(decide(['code'])).toMatchObject({ target: 'DEV', rule: 0 });
    expect(decide(['debug'])).toMatchObject({ target: 'ANALYST', rule: 1 });
    expect(decide(['other'])).toMatchObject({ target: 'GENERAL', rule: null });
  });

  it('decides subsumption on a single-valued field too', () => {
    expect(
      check(
        'router R {\n  rules: [\n    { topic: ["a", "b"], route: DEV },\n    { topic: "a", route: ANALYST }\n  ]\n  fallback: GENERAL\n}'
      ).codes
    ).toContain(ErrorCode.SEMANTIC_ROUTER_UNREACHABLE_RULE);
  });

  it('refuses a router whose name is taken by a persona', () => {
    expect(
      check(
        'router DEV {\n  rules: [ { topic: "a", route: ANALYST } ]\n  fallback: GENERAL\n}'
      ).codes
    ).toContain(ErrorCode.SEMANTIC_ROUTER_DUPLICATE_NAME);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                      THE RUNTIME FAILS CLOSED ON ITS OWN
// ═══════════════════════════════════════════════════════════════════════════════

describe('the runtime re-checks what the analyzer checked', () => {
  itByHost('refuses to load a router with no fallback', () => {
    // An AST can be built programmatically or loaded without analysis
    // (ADR-002 A1): a guarantee that lives only in the analyzer is a
    // guarantee the runtime does not have.
    const parsed = parseAnalysed(
      'persona DEV { intent: "code" }\n' +
        'router R {\n  rules: [ { topic: "a", route: DEV } ]\n}'
    );
    if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');

    expect(() =>
      createRuntime({}).load(parsed.value.program, hostVouched())
    ).toThrow(/declares no fallback/);
  });
});
