/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — an escalation is never a path to more rights (ADR-067 D10, security
 * review of 2026-12-18, conditions C1–C9)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The review measured, before these fixes: an inherited escalation the
 * analyzer never judged (a child holding a capability, a contract, a denied
 * tool), a swap widening the target after load, and a cycle loaded from an
 * unchecked AST running 21 drafts and 20 target calls. A low confidence can
 * be provoked by the input: each of these was an input-driven path.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { analyze } from '../../src/semantic';
import { lookupsFromProgram } from '../../src/compose/capability-desugar';
import {
  composedContract,
  escalationProblems,
} from '../../src/compose/confidence-policy';
import { resolveEffectivePersona } from '../../src/compose/persona-inheritance';
import {
  createRuntime,
  Runtime,
  VerifierRegistry,
  type RuntimeEvent,
} from '../../src/runtime';
import type {
  AIProvider,
  GenerationRequest,
} from '../../src/runtime/providers';
import { MockProvider } from '../../src/runtime/providers/mock';
import { TokenBudget } from '../../src/runtime/token-budget';

/** A private method of the runtime, switched off to isolate another check. */
function switchOff(method: 'escalationRefusal' | 'escalationsRefusal') {
  return vi
    .spyOn(
      Runtime.prototype as unknown as Record<
        typeof method,
        () => string | null
      >,
      method
    )
    .mockReturnValue(null);
}
import { STANDARD_EVENTS } from '../../src/audit/policy';
import { createAuditLog } from '../../src/audit';
import { MemorySink } from '../audit/helpers';
import { parseAnalysed, itByHost, hostVouched } from '../helpers/analysed';

function codes(source: string): string[] {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value.errors.map((e) => e.code);
}

function program(source: string) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

function provider(
  name: string,
  value: number,
  options: { fails?: boolean; vision?: boolean } = {}
): AIProvider & { readonly asked: GenerationRequest[] } {
  const asked: GenerationRequest[] = [];
  const mock = new MockProvider();
  Object.defineProperty(mock, 'name', { value: name });
  Object.defineProperty(mock, 'capabilities', {
    value: {
      ...mock.capabilities,
      vision: options.vision ?? false,
      confidence: { measured: 'mean token probability', estimate: null },
    },
  });
  vi.spyOn(mock, 'generateResponse').mockImplementation(async (request) => {
    asked.push(request);
    // An unbounded escalation would loop until memory runs out: fail the
    // test instead, by an assertion a reader can see.
    if (asked.length > 10) throw new Error(`${name} was called without bound`);
    if (options.fails) throw new Error(`${name} is down`);
    return {
      content: `${name} answer`,
      finishReason: 'stop',
      usage: { promptTokens: 5, completionTokens: 5, totalTokens: 10 },
      confidence: { value, source: 'measured', basis: 'test', provider: name },
    };
  });
  return Object.assign(mock, { asked });
}

const message = (content: string) => ({
  id: `m-${content}`,
  from: null,
  to: null,
  content,
  metadata: {},
  timestamp: new Date(0),
});

const CAP = 'capability Deploy { input { a: String } output { b: String } }\n';
const ESCALATING_BASE =
  'persona Base { intent: "b"  on_low_confidence: escalate(Senior, below: 0.60) }\n';
const SENIOR = 'persona Senior { intent: "s" }\n';

describe('C1 — the analyzer judges the effective escalation', () => {
  it('refuses an inherited escalation whose child holds a capability (A1)', () => {
    expect(
      codes(
        `${CAP}${ESCALATING_BASE}${SENIOR}persona Child extends Base { intent: "c"  capabilities: [Deploy] }\n`
      )
    ).toContain('E_SEMANTIC_199');
  });

  it('refuses an inherited escalation whose child binds a contract its target does not (A2)', () => {
    expect(
      codes(
        `${ESCALATING_BASE}${SENIOR}persona Child extends Base { intent: "c"  verify { safe: "output.no-secrets" } }\n`
      )
    ).toContain('E_SEMANTIC_199');
  });

  it('refuses an inherited escalation whose child denies a tool its target allows (A3)', () => {
    expect(
      codes(
        `${ESCALATING_BASE}${SENIOR}persona Child extends Base { intent: "c"  tools: { denylist: [{ id: "shell" }] } }\n`
      )
    ).toContain('E_SEMANTIC_199');
  });

  it('accepts an inherited escalation that holds for the child', () => {
    expect(
      codes(
        `${ESCALATING_BASE}${SENIOR}persona Child extends Base { intent: "c" }\n`
      )
    ).toEqual([]);
  });
});

describe('C3 — a contract is its name and its verifier', () => {
  it('refuses a target binding the origin’s contract name to another verifier (A19)', () => {
    expect(
      codes(
        'persona D { intent: "d"  verify { safe: "output.no-secrets" }  on_low_confidence: escalate(Senior, below: 0.60) }\n' +
          'persona Senior { intent: "s"  verify { safe: "output.tool-allowlist" } }\n'
      )
    ).toContain('E_SEMANTIC_199');
  });
});

describe('C4–C6 — a target with no rights and no weaker controls', () => {
  const origin = (extra = '') =>
    `persona D { intent: "d"${extra}  on_low_confidence: escalate(Senior, below: 0.60) }\n`;

  it.each([
    [
      'publishes to share { } (A9)',
      origin(),
      'persona Senior { intent: "s"  share { publish: [notes] } }\n',
    ],
    [
      'runs at a lower risk (A11b)',
      `persona D { intent: "d"  risk: high because "it answers customers"  on_low_confidence: escalate(Senior, below: 0.60) }\n`,
      SENIOR,
    ],
    [
      'is not locked while the origin is (A14b)',
      origin('  lock: "seal"'),
      SENIOR,
    ],
    [
      'audits less than the origin (A8)',
      origin('  audit: { auditability: { audit_level: "full" } }'),
      SENIOR,
    ],
    [
      'inherits a parameter (A6)',
      origin(),
      'enum Tone { calm, firm }\npersona P {\n  param voice: Tone = Tone.calm\n  intent: `Answer, ${voice}`\n}\npersona Senior extends P { intent: "s" }\n',
    ],
  ])('refuses a target that %s', (_label, from, target) => {
    expect(codes(`${from}${target}`)).toContain('E_SEMANTIC_199');
  });
});

describe('C1 — the runtime holds the rule at load, at swap and before each send', () => {
  it('refuses a swap that makes an escalation target escalate in turn (R1, R2)', () => {
    const runtime = createRuntime({
      providers: new Map<string, AIProvider>([
        ['drafts', provider('drafts', 0.3)],
        ['seniors', provider('seniors', 0.9)],
      ]),
    });
    runtime.load(
      program(
        `${CAP}persona D { intent: "d"  provider: drafts  on_low_confidence: escalate(Senior, below: 0.60) }\npersona Senior { intent: "s"  provider: seniors }\n`
      )
    );
    // A declaration the analysis accepted — its own file's `D` does not
    // escalate — swapped into a runtime whose `D` escalates to `Senior`: the
    // cycle exists only at the swap, which refuses it (ADR-080 D2 requires
    // an analysed declaration; the swap's re-check stays reachable with one).
    const widened = program(
      'persona D { intent: "d" }\n' +
        'persona Senior { intent: "s"  provider: seniors  on_low_confidence: escalate(D, below: 0.60) }\n'
    ).statements.find(
      (s) =>
        s.kind === 'PersonaDeclaration' &&
        (s as { id: { name: string } }).id.name === 'Senior'
    ) as never;

    const swapped = runtime.replacePersonas([widened]);

    expect(swapped.ok).toBe(false);
    expect(swapped.ok ? '' : swapped.error.message).toMatch(/E_SEMANTIC_199/);
  });

  itByHost(
    'refuses at load an AST whose escalation does not hold, though no analyzer ran (R3)',
    () => {
      const runtime = createRuntime({});
      expect(() =>
        runtime.load(
          program(
            'persona D { intent: "d"  on_low_confidence: escalate(Senior, below: 0.60) }\n' +
              'persona Senior { intent: "s"  on_low_confidence: escalate(D, below: 0.60) }\n'
          ),
          hostVouched()
        )
      ).toThrow(/E_SEMANTIC_199/);
    }
  );
});

describe('C2 — one step, whatever the analysis said', () => {
  itByHost(
    'an unchecked cycle makes exactly one draft and one target call',
    async () => {
      // Every check of the rule switched off: the bound alone must hold.
      const off = switchOff('escalationRefusal');
      try {
        const drafts = provider('drafts', 0.1);
        const seniors = provider('seniors', 0.1);
        const runtime = createRuntime({
          providers: new Map<string, AIProvider>([
            ['drafts', drafts],
            ['seniors', seniors],
          ]),
        });
        runtime.load(
          program(
            'persona D { intent: "d"  provider: drafts  on_low_confidence: escalate(Senior, below: 0.60) }\n' +
              'persona Senior { intent: "s"  provider: seniors  on_low_confidence: escalate(D, below: 0.60) }\n'
          ),
          hostVouched()
        );
        const answer = await runtime.getPersona('D')!.process(message('q'));
        expect(answer.content).toBe('seniors answer');
        expect([drafts.asked.length, seniors.asked.length]).toEqual([1, 1]);
      } finally {
        off.mockRestore();
      }
    }
  );
});

describe('C7 — the target receives the request whole', () => {
  const PNG = {
    mediaType: 'image/png' as const,
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  };

  it('forwards the images and the run correlation to a target that reads them', async () => {
    const seniors = provider('seniors', 0.9, { vision: true });
    const runtime = createRuntime({
      providers: new Map<string, AIProvider>([
        ['drafts', provider('drafts', 0.1, { vision: true })],
        ['seniors', seniors],
      ]),
    });
    runtime.load(
      program(
        'persona D { intent: "d"  provider: drafts  on_low_confidence: escalate(Senior, below: 0.60) }\npersona Senior { intent: "s"  provider: seniors }\n'
      )
    );
    await runtime
      .getPersona('D')!
      .process(message('what is in this picture?'), {
        images: [PNG],
        metadata: { runId: 'r1', stepId: 's1' },
      });
    expect(seniors.asked[0]!.images).toHaveLength(1);
    expect(seniors.asked[0]!.metadata).toMatchObject({
      runId: 'r1',
      stepId: 's1',
    });
  });

  it('refuses before the draft when the target cannot read the images (R4)', async () => {
    const drafts = provider('drafts', 0.1, { vision: true });
    const runtime = createRuntime({
      providers: new Map<string, AIProvider>([
        ['drafts', drafts],
        ['seniors', provider('seniors', 0.9)],
      ]),
    });
    runtime.load(
      program(
        'persona D { intent: "d"  provider: drafts  on_low_confidence: escalate(Senior, below: 0.60) }\npersona Senior { intent: "s"  provider: seniors }\n'
      )
    );
    await expect(
      runtime.getPersona('D')!.process(message('q'), { images: [PNG] })
    ).rejects.toThrow(/reads no image/);
    expect(drafts.asked).toHaveLength(0);
  });
});

describe('C8 — outcomes, audit and metrics', () => {
  it('never counts the target’s failure as the origin’s (R6)', async () => {
    const runtime = createRuntime({
      providers: new Map<string, AIProvider>([
        ['drafts', provider('drafts', 0.1)],
        ['seniors', provider('seniors', 0.9, { fails: true })],
      ]),
    });
    runtime.load(
      program(
        'persona D { intent: "d"  provider: drafts  on_low_confidence: escalate(Senior, below: 0.60) }\npersona Senior { intent: "s"  provider: seniors }\n'
      )
    );
    const outcomes: string[] = [];
    runtime.on((event: RuntimeEvent) => {
      if (event.type === 'persona:outcome') {
        outcomes.push(`${event.persona} ${event.outcome}`);
      }
    });
    await expect(
      runtime.getPersona('D')!.process(message('q'))
    ).rejects.toThrow();
    expect(outcomes).toEqual(['D pass', 'Senior fail']);
  });

  it('journals the escalation at the standard audit level, counters only', async () => {
    expect(STANDARD_EVENTS.has('persona:escalation')).toBe(true);
    const sink = new MemorySink();
    const runtime = createRuntime({
      providers: new Map<string, AIProvider>([
        ['drafts', provider('drafts', 0.1)],
        ['seniors', provider('seniors', 0.9)],
      ]),
      audit: createAuditLog({
        sink,
        level: 'standard',
        subjectSalt: 'a-host-salt-of-at-least-16-bytes',
      }),
    });
    runtime.load(
      program(
        'persona D { intent: "d"  provider: drafts  on_low_confidence: escalate(Senior, below: 0.60) }\npersona Senior { intent: "s"  provider: seniors }\n'
      )
    );
    await runtime.getPersona('D')!.process(message('a secret question'));

    const lines = sink.segments().flatMap((segment) => sink.read(segment));
    const entries = lines
      .map(
        (line) =>
          JSON.parse(line) as { type: string; data: Record<string, unknown> }
      )
      .filter((entry) => entry.type === 'persona:escalation');
    expect(entries).toHaveLength(1);
    expect(entries[0]!.data).toMatchObject({
      persona: 'D',
      target: 'Senior',
      outcome: 'escalated',
      valueBp: 1000,
      thresholdBp: 6000,
    });
    // Neither the request nor the draft reaches the journal.
    expect(lines.join('\n')).not.toContain('secret question');
    expect(lines.join('\n')).not.toContain('drafts answer');
  });
});

describe('C9 — the worst case is reserved before the draft', () => {
  it('refuses, before the draft, an escalation the budget could not pay for', async () => {
    const drafts = provider('drafts', 0.1);
    const runtime = createRuntime({
      providers: new Map<string, AIProvider>([
        ['drafts', drafts],
        ['seniors', provider('seniors', 0.9)],
      ]),
      // Enough for one call's worst case, never for two.
      tokenBudget: { total: 6_000 },
    });
    runtime.load(
      program(
        'persona D { intent: "d"  provider: drafts  max_tokens: 4000  on_low_confidence: escalate(Senior, below: 0.60) }\npersona Senior { intent: "s"  provider: seniors  max_tokens: 4000 }\n'
      )
    );
    await expect(
      runtime.getPersona('D')!.process(message('q'))
    ).rejects.toThrow();
    expect(drafts.asked).toHaveLength(0);
  });

  // `spentBy` counts reservations in flight: one left behind would show.
  const budgeted = (draftValue: number) => {
    const runtime = createRuntime({
      providers: new Map<string, AIProvider>([
        ['drafts', provider('drafts', draftValue)],
        ['seniors', provider('seniors', 0.9)],
      ]),
    });
    runtime.load(
      program(
        'persona D { intent: "d"  provider: drafts  max_tokens: 4000  on_low_confidence: escalate(Senior, below: 0.60) }\npersona Senior { intent: "s"  provider: seniors  max_tokens: 4000 }\n'
      )
    );
    const budget = new TokenBudget({ total: 100_000 });
    runtime.getPersona('D')!.setTokenBudget(budget);
    runtime.getPersona('Senior')!.setTokenBudget(budget);
    return { runtime, budget };
  };

  it('releases the target’s reservation when no escalation happens', async () => {
    const { runtime, budget } = budgeted(0.9);
    await runtime.getPersona('D')!.process(message('q'));
    expect([budget.spentBy('D'), budget.spentBy('Senior')]).toEqual([10, 0]);
  });

  it('never counts the target’s worst case twice while it answers', async () => {
    // Enough for the draft's worst case plus the target's once (about
    // 1 000 + 4 000 and their prompts), never for the target's twice.
    const runtime = createRuntime({
      providers: new Map<string, AIProvider>([
        ['drafts', provider('drafts', 0.1)],
        ['seniors', provider('seniors', 0.9)],
      ]),
      tokenBudget: { total: 7_000 },
    });
    runtime.load(
      program(
        'persona D { intent: "d"  provider: drafts  max_tokens: 1000  on_low_confidence: escalate(Senior, below: 0.60) }\npersona Senior { intent: "s"  provider: seniors  max_tokens: 4000 }\n'
      )
    );
    const answer = await runtime.getPersona('D')!.process(message('q'));
    expect(answer.content).toBe('seniors answer');
  });

  it('hands the reservation to the target, which settles it once at what it cost', async () => {
    const { runtime, budget } = budgeted(0.1);
    const answer = await runtime.getPersona('D')!.process(message('q'));
    expect(answer.content).toBe('seniors answer');
    expect([budget.spentBy('D'), budget.spentBy('Senior')]).toEqual([10, 10]);
  });
});

const CAREFUL =
  'skill Careful { instructions: "c"  verify { honest: "output.no-unsourced-numbers" } }\n';
const ESCALATE = 'on_low_confidence: escalate(Senior, below: 0.60)';

describe('K1 — the contract compared is the composed one', () => {
  it('refuses a target missing a contract the origin gets from a required fragment (A21)', () => {
    expect(
      codes(
        `${CAREFUL}persona D requires(Careful) { intent: "d"  ${ESCALATE} }\n${SENIOR}`
      )
    ).toContain('E_SEMANTIC_199');
  });

  it('refuses it when the fragment is required by an ancestor (A22)', () => {
    expect(
      codes(
        `${CAREFUL}persona Base requires(Careful) { intent: "b" }\npersona D extends Base { intent: "d"  ${ESCALATE} }\n${SENIOR}`
      )
    ).toContain('E_SEMANTIC_199');
  });

  it.each([
    [
      'requires the same fragment',
      'persona Senior requires(Careful) { intent: "s" }\n',
    ],
    [
      'binds the same name to the same verifier itself',
      'persona Senior { intent: "s"  verify { honest: "output.no-unsourced-numbers" } }\n',
    ],
  ])('accepts a target that %s', (_label, target) => {
    expect(
      codes(
        `${CAREFUL}persona D requires(Careful) { intent: "d"  ${ESCALATE} }\n${target}`
      )
    ).toEqual([]);
  });

  itByHost('refuses it at load, though no analyzer ran (A21, runtime)', () => {
    const runtime = createRuntime({
      verifiers: new VerifierRegistry([
        {
          id: 'output.no-unsourced-numbers',
          run: () =>
            Promise.resolve({ status: 'pass' as const, summary: 'ok' }),
        },
      ]),
    });
    expect(() =>
      runtime.load(
        program(
          `${CAREFUL}persona D requires(Careful) { intent: "d"  ${ESCALATE} }\n${SENIOR}`
        ),
        hostVouched()
      )
    ).toThrow(/does not bind its contract "honest".*E_SEMANTIC_199/);
  });
});

describe('K2 — receiving a shared topic is a widening too', () => {
  it('refuses a target that receives a shared topic the origin does not (A23)', () => {
    expect(
      codes(
        `persona D { intent: "d"  ${ESCALATE} }\npersona Senior { intent: "s"  share { receive: [release] } }\n`
      )
    ).toContain('E_SEMANTIC_199');
  });

  it('accepts a target that receives what the origin receives', () => {
    expect(
      codes(
        `persona D { intent: "d"  share { receive: [release] }  ${ESCALATE} }\npersona Senior { intent: "s"  share { receive: [release] } }\n`
      )
    ).toEqual([]);
  });
});

describe('K3 — hooks, retrieval, memory and cache of the target', () => {
  const RETRIEVAL_SOURCES =
    'capability searchDocs {\n  input { query: String, limit: Int }\n  output { passages: Array<{ text: String, source?: String }> }\n}\n' +
    'capability searchWiki {\n  input { query: String, limit: Int }\n  output { passages: Array<{ text: String, source?: String }> }\n}\n';

  it.each([
    [
      'retrieves while the origin does not (M13)',
      `${RETRIEVAL_SOURCES}persona D { intent: "d"  ${ESCALATE} }\npersona Senior { intent: "s"  retrieval { source: searchDocs } }\n`,
    ],
    [
      'retrieves from another source than the origin (A7)',
      `${RETRIEVAL_SOURCES}persona D { intent: "d"  retrieval { source: searchDocs }  ${ESCALATE} }\npersona Senior { intent: "s"  retrieval { source: searchWiki } }\n`,
    ],
    [
      'sees the session while the origin sees its own turns (M15)',
      `persona D { intent: "d"  ${ESCALATE} }\npersona Senior { intent: "s"  memory { see: session } }\n`,
    ],
    [
      'replays cached answers longer than the origin (M15)',
      `persona D { intent: "d"  cache: exact(ttl: 10m)  ${ESCALATE} }\npersona Senior { intent: "s"  cache: exact(ttl: 1h) }\n`,
    ],
  ])('refuses a target that %s, and for that reason only', (_label, source) => {
    expect(codes(source)).toEqual(['E_SEMANTIC_199']);
  });

  // Security review verdict of 2026-12-18 (U6 applied to escalation): an
  // exact cache replays the target's own, already verified answer to the
  // same request for the same holder (D0) — no data and no right added.
  // Held here so a later tightening is a decision, never an accident.
  it('accepts a target with an exact cache under an origin that caches nothing', () => {
    const source = `persona D { intent: "d"  provider: drafts  ${ESCALATE} }\npersona Senior { intent: "s"  provider: seniors  cache: exact(ttl: 10m) }\n`;
    expect(codes(source)).toEqual([]);
    expect(() =>
      createRuntime({
        providers: new Map<string, AIProvider>([
          ['drafts', provider('drafts', 0.1)],
          ['seniors', provider('seniors', 0.9)],
        ]),
      }).load(program(source))
    ).not.toThrow();
  });

  it('refuses a target with an equivalent cache under an origin that caches nothing', () => {
    expect(
      codes(
        `persona D { intent: "d"  ${ESCALATE} }\npersona Senior { intent: "s"  cache: equivalent(ttl: 10m, fold: [case]) }\n`
      )
    ).toEqual(['E_SEMANTIC_199']);
  });

  it('accepts a target that retrieves exactly as the origin does', () => {
    expect(
      codes(
        `${RETRIEVAL_SOURCES}persona D { intent: "d"  retrieval { source: searchDocs }  ${ESCALATE} }\npersona Senior { intent: "s"  retrieval { source: searchDocs } }\n`
      )
    ).toEqual([]);
  });

  // A hook needs its capability in `capabilities: [...]` (E_SEMANTIC_078),
  // which the capability rule refuses already: the hook rule is held on its
  // own here, on the shared function, with the capabilities taken away.
  it('refuses a target with a hook even when it holds no capability (M12)', () => {
    const p = program(
      'capability said { input { persona: String, content: String } output { ok: Bool } }\n' +
        `persona D { intent: "d"  ${ESCALATE} }\n` +
        'persona Senior { intent: "s"  capabilities: [said]\n  @onMessage(said) }\n'
    );
    const lookups = lookupsFromProgram(p);
    const side = (name: string) => {
      const decl = p.statements.find(
        (s) => s.kind === 'PersonaDeclaration' && s.id.name === name
      ) as AST.PersonaDeclaration;
      const effective = resolveEffectivePersona(decl, lookups);
      return {
        decl,
        effective,
        contract: composedContract(decl, effective, () => null),
      };
    };
    const target = side('Senior');
    const problems = escalationProblems(side('D'), {
      ...target,
      effective: { ...target.effective, capabilities: [] },
    });
    expect(problems.map((problem) => problem.message)).toEqual([
      'escalates to "Senior", which declares hooks: they would run effects for a request the origin never let run them',
    ]);
  });
});

describe('K4 — cancelling the origin cancels the target call', () => {
  it('forwards the origin’s signal to the target’s provider (M11)', async () => {
    const controller = new AbortController();
    const seen: (AbortSignal | undefined)[] = [];
    const drafts = provider('drafts', 0.1);
    const seniors = provider('seniors', 0.9);
    vi.mocked(seniors.generateResponse).mockImplementation(
      (request) =>
        new Promise((resolve, reject) => {
          seen.push(request.signal);
          // Without the signal the call would answer: the test fails on
          // that answer, never on a hang.
          if (request.signal === undefined) {
            resolve({
              content: 'seniors answer',
              finishReason: 'stop',
              usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
            });
            return;
          }
          request.signal.addEventListener('abort', () =>
            reject(new Error('aborted'))
          );
          controller.abort();
        })
    );
    const runtime = createRuntime({
      providers: new Map<string, AIProvider>([
        ['drafts', drafts],
        ['seniors', seniors],
      ]),
    });
    runtime.load(
      program(
        `persona D { intent: "d"  provider: drafts  ${ESCALATE} }\npersona Senior { intent: "s"  provider: seniors }\n`
      )
    );

    await expect(
      runtime.getPersona('D')!.process(message('q'), {
        signal: controller.signal,
      })
    ).rejects.toThrow();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.aborted).toBe(true);
  });
});

describe('K5 — a host cannot mark its own call as answering an escalation', () => {
  const load = (drafts: AIProvider, seniors: AIProvider) => {
    const runtime = createRuntime({
      providers: new Map<string, AIProvider>([
        ['drafts', drafts],
        ['seniors', seniors],
      ]),
      tokenBudget: { total: 100_000 },
    });
    runtime.load(
      program(
        `persona D { intent: "d"  provider: drafts  ${ESCALATE} }\npersona Senior { intent: "s"  provider: seniors }\n`
      )
    );
    return runtime;
  };

  it('still escalates a call whose options claim it is an escalation (P5)', async () => {
    const seniors = provider('seniors', 0.9);
    const runtime = load(provider('drafts', 0.1), seniors);
    const answer = await runtime
      .getPersona('D')!
      .process(message('q'), { escalated: true } as never);
    expect(answer.content).toBe('seniors answer');
    expect(seniors.asked).toHaveLength(1);
  });

  it('never releases a reservation a host slipped into its options', async () => {
    const release = vi.fn();
    const runtime = load(provider('drafts', 0.9), provider('seniors', 0.9));
    await runtime.getPersona('D')!.process(message('q'), {
      escalationReservation: { release },
    } as never);
    expect(release).not.toHaveBeenCalled();
  });
});

describe('an escalation inside a module resolves where it is written', () => {
  const runtimeWith = (seniors = provider('seniors', 0.9)) =>
    createRuntime({
      providers: new Map<string, AIProvider>([
        ['drafts', provider('drafts', 0.1)],
        ['seniors', seniors],
      ]),
      capabilities: new Map([['Pack::Deploy', async () => ({ b: 'x' })]]),
    });

  it('loads and escalates to the module’s own target', async () => {
    const seniors = provider('seniors', 0.9);
    const runtime = runtimeWith(seniors);
    runtime.load(
      program(
        `module Pack {\n  persona D { intent: "d"  provider: drafts  ${ESCALATE} }\n  persona Senior { intent: "s"  provider: seniors }\n}\n`
      )
    );
    const answer = await runtime.getPersona('Pack::D')!.process(message('q'));
    expect(answer.content).toBe('seniors answer');
    expect(seniors.asked).toHaveLength(1);
  });

  itByHost(
    'refuses at load a module target holding a module capability',
    () => {
      expect(() =>
        runtimeWith().load(
          program(
            `module Pack {\n  ${CAP}  persona D { intent: "d"  provider: drafts  ${ESCALATE} }\n  persona Senior { intent: "s"  provider: seniors  capabilities: [Deploy] }\n}\n`
          ),
          hostVouched()
        )
      ).toThrow(/Pack::D.*holds "Deploy".*E_SEMANTIC_199/);
    }
  );

  itByHost(
    'refuses at load a module target inheriting a capability from a module parent',
    () => {
      expect(() =>
        runtimeWith().load(
          program(
            `module Pack {\n  ${CAP}  persona Base { intent: "b"  capabilities: [Deploy] }\n  persona D { intent: "d"  provider: drafts  ${ESCALATE} }\n  persona Senior extends Base { intent: "s"  provider: seniors }\n}\n`
          ),
          hostVouched()
        )
      ).toThrow(/Pack::D.*holds "Deploy".*E_SEMANTIC_199/);
    }
  );

  itByHost(
    'refuses at load a module origin inheriting a capability from a module parent',
    () => {
      expect(() =>
        runtimeWith().load(
          program(
            `module Pack {\n  ${CAP}  persona Base { intent: "b"  capabilities: [Deploy] }\n  persona D extends Base { intent: "d"  provider: drafts  ${ESCALATE} }\n  persona Senior { intent: "s"  provider: seniors }\n}\n`
          ),
          hostVouched()
        )
      ).toThrow(/Pack::D.*escalates and holds capabilities.*E_SEMANTIC_199/);
    }
  );
});

describe('a template’s escalation is its agents’ (ADR-044)', () => {
  const TEMPLATE = (target: string) =>
    `persona T {\n  slot customer: Name(max: 48)\n  intent: \`Assist \${customer}\`\n  provider: drafts\n  ${ESCALATE}\n}\n${target}`;
  const runtimeWith = (seniors = provider('seniors', 0.9)) =>
    createRuntime({
      providers: new Map<string, AIProvider>([
        ['drafts', provider('drafts', 0.1)],
        ['seniors', seniors],
      ]),
      capabilities: new Map([['Deploy', async () => ({ b: 'x' })]]),
      audit: createAuditLog({
        sink: new MemorySink(),
        subjectSalt: 'a-host-salt-of-at-least-16-bytes',
      }),
    });

  it('an agent escalates, its template checked before each send', async () => {
    const seniors = provider('seniors', 0.9);
    const runtime = runtimeWith(seniors);
    runtime.load(
      program(TEMPLATE('persona Senior { intent: "s"  provider: seniors }\n'))
    );
    expect(runtime.instantiate('T', 'acme', { customer: 'Acme' }).ok).toBe(
      true
    );
    const sent = await runtime.send('acme', 'q');
    expect(sent.ok ? sent.value.content : sent.error.message).toBe(
      'seniors answer'
    );
    expect(seniors.asked).toHaveLength(1);
  });

  itByHost(
    'refuses at load a template escalating to a target with rights, though no analyzer ran',
    () => {
      expect(() =>
        runtimeWith().load(
          program(
            `${CAP}${TEMPLATE('persona Senior { intent: "s"  provider: seniors  capabilities: [Deploy] }\n')}`
          ),
          hostVouched()
        )
      ).toThrow(
        /Persona "T" escalates to "Senior", which holds "Deploy".*E_SEMANTIC_199/
      );
    }
  );
});

describe('K6 — the rule is checked again before each send', () => {
  itByHost(
    'checks a module persona’s escalation under its own key before the draft',
    async () => {
      const off = switchOff('escalationsRefusal');
      try {
        const drafts = provider('drafts', 0.1);
        const runtime = createRuntime({
          providers: new Map<string, AIProvider>([
            ['drafts', drafts],
            ['seniors', provider('seniors', 0.9)],
          ]),
        });
        runtime.load(
          program(
            `module Pack {\n  persona D { intent: "d"  provider: drafts  ${ESCALATE} }\n` +
              '  persona Senior { intent: "s"  provider: seniors  on_low_confidence: escalate(D, below: 0.60) }\n}\n'
          ),
          hostVouched()
        );
        await expect(
          runtime.getPersona('Pack::D')!.process(message('q'))
        ).rejects.toThrow(/Pack::D.*escalates in turn.*E_SEMANTIC_199/);
        expect(drafts.asked).toHaveLength(0);
      } finally {
        off.mockRestore();
      }
    }
  );

  itByHost(
    'refuses before the draft an escalation load and swap never judged (M22)',
    async () => {
      // The load and swap checks switched off; the per-send check alone.
      const off = switchOff('escalationsRefusal');
      try {
        const drafts = provider('drafts', 0.1);
        const seniors = provider('seniors', 0.9);
        const runtime = createRuntime({
          providers: new Map<string, AIProvider>([
            ['drafts', drafts],
            ['seniors', seniors],
          ]),
        });
        runtime.load(
          program(
            `persona D { intent: "d"  provider: drafts  ${ESCALATE} }\n` +
              `persona Senior { intent: "s"  provider: seniors  ${'on_low_confidence: escalate(D, below: 0.60)'} }\n`
          ),
          hostVouched()
        );
        await expect(
          runtime.getPersona('D')!.process(message('q'))
        ).rejects.toThrow(/E_SEMANTIC_199/);
        expect([drafts.asked.length, seniors.asked.length]).toEqual([0, 0]);
      } finally {
        off.mockRestore();
      }
    }
  );
});
