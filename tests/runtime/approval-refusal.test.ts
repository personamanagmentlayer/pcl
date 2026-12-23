/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a capability approval not obtained is a refusal the model reads (ADR-031)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * D27: a capability call that needs a human decision and does not get one is
 * refused like any other capability refusal — `REFUSED: …` returned to the
 * model as the call's result, the send continuing — and never a failed send.
 * Whatever the reason (refused, timeout, a decision carrying another role, an
 * approver that throws or answers malformed), the host's handler is never
 * called, and every outcome is an `approval:decided` event.
 *
 * D30: `role-mismatch` is the run-time refusal of a decision whose role is not
 * the one the file names. It is distinct from E_SEMANTIC_118 (a role that
 * names a person) and E_SEMANTIC_119 (no role), which are compile-time codes
 * (`tests/semantic/approval-diagnostics.test.ts`).
 *
 * Each probe counts handler calls rather than trusting an outcome string.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { analyze } from '../../src/semantic';
import {
  createRuntime,
  type Message,
  type RuntimeEvent,
} from '../../src/runtime';
import {
  approvalSubjectDigest,
  type ApprovalDecision,
  type ApprovalRequest,
  type Approver,
} from '../../src/runtime/approval';
import {
  ScriptedProvider,
  type Script,
} from '../../src/eval/scripted-provider';
import type { GenerationRequest } from '../../src/runtime/providers';
import type * as AST from '../../src/ast';
import { parseAnalysed } from '../helpers/analysed';

const RELEASER = `capability Deploy {
  input { target: String }
  output { ok: Bool }
}
persona Releaser {
  intent: "release"
  capabilities: [Deploy]
  approval { default within 15m role("release-manager") capability Deploy }
}`;

const PARTNER = `capability Post {
  input { target: Url }
  output { ok: Bool }
}
persona Notifier {
  intent: "notify"
  capabilities: [Post]
  access { url { allow host "a.com" as partner } }
  approval { default within 15m role("ops") rule partner }
}`;

function program(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  expect(analysis.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

function message(content: string): Message {
  return {
    id: `m-${content}`,
    from: null,
    to: null,
    content,
    metadata: {},
    timestamp: new Date(0),
  };
}

const decision = (
  overrides: Partial<ApprovalDecision> = {}
): ApprovalDecision => ({
  verdict: 'approved',
  decider: 'human',
  role: 'release-manager',
  approver: 'a'.repeat(64),
  attestation: 'host',
  ...overrides,
});

function setUp(
  source: string,
  capability: string,
  approver: Approver,
  script: Script
) {
  const provider = new ScriptedProvider({ script });
  const sent: GenerationRequest[] = [];
  const generate = provider.generateResponse.bind(provider);
  vi.spyOn(provider, 'generateResponse').mockImplementation(async (request) => {
    sent.push(request);
    return generate(request);
  });
  const handled: unknown[] = [];
  const runtime = createRuntime({
    capabilities: new Map([
      [
        capability,
        async (args: unknown) => {
          handled.push(args);
          return { ok: true };
        },
      ],
    ]),
    approvals: approver,
  });
  runtime.setDefaultProvider(provider);
  runtime.load(program(source));
  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  const of = <T extends RuntimeEvent['type']>(type: T) =>
    events.filter(
      (e): e is Extract<RuntimeEvent, { type: T }> => e.type === type
    );
  /** The capability result the model read on its second round. */
  const resultBlock = () =>
    sent[1]!.history!.find((entry) => entry.from === capability)!.content;
  return { runtime, sent, handled, of, resultBlock };
}

const DEPLOY_THEN_ANSWER: Script = {
  Releaser: [
    { toolCalls: [{ name: 'Deploy', arguments: { target: 'prod' } }] },
    { content: 'could not deploy' },
  ],
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('D27 — an approval not obtained is returned to the model, and the send continues', () => {
  it('a human refusal: REFUSED in the history, the model answers, the handler never runs', async () => {
    const t = setUp(
      RELEASER,
      'Deploy',
      { decide: async () => decision({ verdict: 'refused' }) },
      DEPLOY_THEN_ANSWER
    );

    const response = await t.runtime
      .getPersona('Releaser')!
      .process(message('ship it'));

    expect(response.content).toBe('could not deploy');
    expect(t.handled).toEqual([]);
    expect(t.sent).toHaveLength(2);
    expect(t.resultBlock()).toContain(
      'REFUSED: "Deploy" needs a human decision, and none was obtained: a human holding "release-manager" refused'
    );
    expect(t.of('persona:capability')).toEqual([
      expect.objectContaining({
        capability: 'Deploy',
        outcome: 'approval-refused',
        resultDigest: null,
      }),
    ]);
    expect(t.of('approval:decided')).toEqual([
      expect.objectContaining({
        kind: 'capability',
        target: 'Deploy',
        role: 'release-manager',
        outcome: 'refused',
        approver: 'a'.repeat(64),
        attestation: 'host',
      }),
    ]);
  });

  it('the request is pinned to the canonical arguments that would run', async () => {
    const seen: ApprovalRequest[] = [];
    const t = setUp(
      RELEASER,
      'Deploy',
      {
        decide: async (request) => {
          seen.push(request);
          return decision({ verdict: 'refused' });
        },
      },
      DEPLOY_THEN_ANSWER
    );
    await t.runtime.getPersona('Releaser')!.process(message('ship it'));

    const subject = { capability: 'Deploy', arguments: { target: 'prod' } };
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      persona: 'Releaser',
      workflow: null,
      kind: 'capability',
      target: 'Deploy',
      role: 'release-manager',
      withinMs: 15 * 60_000,
      subject,
      subjectDigest: approvalSubjectDigest(subject),
    });
    expect(t.of('approval:requested')[0]!.subjectDigest).toBe(
      approvalSubjectDigest(subject)
    );
  });

  it('role-mismatch: an approval carrying another role refuses, and is not the compile-time 118/119', async () => {
    const t = setUp(
      RELEASER,
      'Deploy',
      { decide: async () => decision({ role: 'intern' }) },
      DEPLOY_THEN_ANSWER
    );

    const response = await t.runtime
      .getPersona('Releaser')!
      .process(message('ship it'));

    expect(response.content).toBe('could not deploy');
    expect(t.handled).toEqual([]);
    expect(t.resultBlock()).toContain(
      'REFUSED: "Deploy" needs a human decision, and none was obtained: the decision carries role "intern", and this needs "release-manager"'
    );
    expect(t.resultBlock()).not.toMatch(/E_SEMANTIC_11[89]/);
    expect(t.of('approval:decided')).toEqual([
      expect.objectContaining({
        outcome: 'role-mismatch',
        approver: null,
        attestation: null,
      }),
    ]);
    expect(t.of('persona:capability')[0]!.outcome).toBe(
      'approval-role-mismatch'
    );
  });

  it('a timeout refuses: no answer is not a yes, and the approver is told to stop', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let aborted = false;
    const t = setUp(
      RELEASER.replace('default within 15m', 'default within 1s'),
      'Deploy',
      {
        decide: (_request, signal) =>
          new Promise<ApprovalDecision>(() => {
            signal.addEventListener('abort', () => {
              aborted = true;
            });
          }),
      },
      DEPLOY_THEN_ANSWER
    );

    const pending = t.runtime
      .getPersona('Releaser')!
      .process(message('ship it'));
    await vi.advanceTimersByTimeAsync(1_000);
    const response = await pending;

    expect(response.content).toBe('could not deploy');
    expect(t.handled).toEqual([]);
    expect(aborted).toBe(true);
    expect(t.resultBlock()).toContain(
      'none was obtained: no decision within 1s, and no answer is not a yes'
    );
    expect(t.of('approval:decided')[0]!.outcome).toBe('timeout');
  });

  it('an approver that throws refuses with failed', async () => {
    const t = setUp(
      RELEASER,
      'Deploy',
      {
        decide: async () => {
          throw new Error('directory unreachable');
        },
      },
      DEPLOY_THEN_ANSWER
    );
    await t.runtime.getPersona('Releaser')!.process(message('ship it'));

    expect(t.handled).toEqual([]);
    expect(t.resultBlock()).toContain(
      'none was obtained: the approver failed: directory unreachable'
    );
    expect(t.of('approval:decided')[0]!.outcome).toBe('failed');
  });

  it('an answer that is not a decision refuses with malformed — an identity is never accepted as approver', async () => {
    const t = setUp(
      RELEASER,
      'Deploy',
      { decide: async () => decision({ approver: 'alice@example.com' }) },
      DEPLOY_THEN_ANSWER
    );
    await t.runtime.getPersona('Releaser')!.process(message('ship it'));

    expect(t.handled).toEqual([]);
    expect(t.of('approval:decided')[0]!.outcome).toBe('malformed');
    expect(JSON.stringify(t.of('approval:decided'))).not.toContain(
      'alice@example.com'
    );
  });

  it('an approval gating an access rule refuses the call that rule admitted', async () => {
    const t = setUp(
      PARTNER,
      'Post',
      { decide: async () => decision({ verdict: 'refused', role: 'ops' }) },
      {
        Notifier: [
          {
            toolCalls: [
              { name: 'Post', arguments: { target: 'https://a.com/hook' } },
            ],
          },
          { content: 'not posted' },
        ],
      }
    );

    const response = await t.runtime
      .getPersona('Notifier')!
      .process(message('notify'));

    expect(response.content).toBe('not posted');
    expect(t.handled).toEqual([]);
    expect(t.resultBlock()).toContain(
      'REFUSED: "Post" through access rule partner needs a human decision, and none was obtained: a human holding "ops" refused'
    );
    expect(t.of('approval:requested')[0]).toMatchObject({
      kind: 'rule',
      target: 'partner',
      role: 'ops',
    });
  });

  it('control: the same call, approved, runs the handler exactly once', async () => {
    const t = setUp(
      RELEASER,
      'Deploy',
      { decide: async () => decision() },
      DEPLOY_THEN_ANSWER
    );
    await t.runtime.getPersona('Releaser')!.process(message('ship it'));

    expect(t.handled).toEqual([{ target: 'prod' }]);
    expect(t.resultBlock()).not.toContain('REFUSED');
    expect(t.of('approval:decided')[0]!.outcome).toBe('approved');
    expect(t.of('persona:capability')[0]!.outcome).toBe('served');
  });
});
