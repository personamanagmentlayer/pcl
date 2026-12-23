/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — risk classification at run time, and the autonomous mode (ADR-030)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * What the file cannot prove is proved at load: an audit log for every level
 * from high up — the one requirement nothing waives — and a signature at
 * critical. The autonomous mode needs two keys, the file's and the host's;
 * one alone is refused before anything of the program is loaded, and every
 * requirement it waives is on the audit log before the effect it concerns.
 * These probes count effects — handler calls, journal entries — rather than
 * trusting a flag.
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAuditLog, parseEntry, type AuditEntry } from '../../src/audit';
import { parseCommand } from '../../src/commands';
import {
  createRuntime,
  type Message,
  type RuntimeConfig,
  type RuntimeEvent,
} from '../../src/runtime';
import {
  ScriptedProvider,
  type Script,
} from '../../src/eval/scripted-provider';
import type * as AST from '../../src/ast';
import { WorkflowConfigurationError } from '../../src/runtime/workflow/errors';
import { MemorySink } from '../audit/helpers';
import { VerifierRegistry } from '../../src/runtime/gates';
import {
  buildManifest,
  generateSigningKey,
  signManifest,
} from '../../src/security/signature';
import { parseAnalysed, itByHost, hostVouched } from '../helpers/analysed';

const POST = `capability Post {
  input { target: Url }
  output { ok: Bool }
}
`;

const ACCESS = `  access { url { allow host "a.com" as partner } }`;

const persona = (body: string, name = 'Deployer') => `${POST}persona ${name} {
  intent: "Notify the partner"
  capabilities: [Post]
${ACCESS}
${body}
}
`;

const AUTONOMOUS_HIGH = persona(
  '  risk: high because "posts to a partner"\n  autonomous: "nightly batch, nobody on call"'
);

function program(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

function message(content: string): Message {
  return {
    id: 'm',
    from: null,
    to: null,
    content,
    metadata: {},
    timestamp: new Date(),
  };
}

const CALL: Script = {
  Deployer: [
    {
      toolCalls: [
        { name: 'Post', arguments: { target: 'https://a.com/hook' } },
      ],
    },
    { content: 'posted' },
  ],
};

function setUp(
  config: Omit<Partial<RuntimeConfig>, 'audit'> & { audit?: false } = {},
  script: Script = CALL
) {
  const sink = new MemorySink();
  const { audit: withAudit, ...rest } = config;
  const audit =
    withAudit === false
      ? undefined
      : createAuditLog({ sink, level: 'standard' });
  let calls = 0;
  const events: RuntimeEvent[] = [];
  const runtime = createRuntime({
    capabilities: new Map([
      [
        'Post',
        async () => {
          calls++;
          return { ok: true };
        },
      ],
    ]),
    ...(audit ? { audit } : {}),
    approvals: {
      decide: async () => ({
        verdict: 'approved',
        decider: 'human' as const,
        role: 'ops',
        approver: '0'.repeat(64),
        attestation: 'host',
      }),
    },
    ...rest,
  });
  runtime.on((event) => {
    events.push(event);
  });
  runtime.setDefaultProvider(new ScriptedProvider({ script }));
  const entries = (): AuditEntry[] =>
    sink
      .segments()
      .flatMap((segment) =>
        sink.read(segment).map((line) => parseEntry(line)!)
      );
  return { runtime, sink, events, entries, handlerCalls: () => calls };
}

const bypasses = (entries: readonly AuditEntry[]) =>
  entries
    .filter((entry) => entry.kind === 'intent' && entry.type === 'risk:bypass')
    .map((entry) => entry.data);

// ═══════════════════════════════════════════════════════════════════════════════
//                               THE TWO KEYS
// ═══════════════════════════════════════════════════════════════════════════════

describe('the autonomous mode needs two keys', () => {
  it('the file key alone is refused before anything of the program loads', () => {
    const { runtime } = setUp();
    const source = `persona Bystander { intent: "b" }\n${AUTONOMOUS_HIGH}`;
    expect(() => runtime.load(program(source))).toThrow(
      /Persona "Deployer" declares autonomous, and this runtime does not allow autonomous personas/
    );
    expect(runtime.getPersona('Bystander')).toBeUndefined();
    expect(runtime.getPersona('Deployer')).toBeUndefined();
  });

  it('the host key alone is refused: one key opens nothing', () => {
    const { runtime } = setUp({ allowAutonomous: true });
    expect(() =>
      runtime.load(
        program(
          persona(
            '  risk: high because "x"\n  approval { default within 15m role("ops") capability Post }'
          )
        )
      )
    ).toThrow(/allowAutonomous: true.*no persona it loads declares autonomous/);
  });

  it('both keys load it, and say so on the event stream and in the audit log', () => {
    const { runtime, events, entries } = setUp({ allowAutonomous: true });
    runtime.load(program(AUTONOMOUS_HIGH));
    expect(runtime.getPersona('Deployer')).toBeDefined();
    const autonomous = events.filter((e) => e.type === 'persona:autonomous');
    expect(autonomous).toEqual([
      {
        type: 'persona:autonomous',
        persona: 'Deployer',
        level: 'high',
        written: 'high',
        waived: ['approval'],
      },
    ]);
    expect(bypasses(entries())).toEqual([
      { requirement: 'approval', level: 'high', written: 'high' },
    ]);
  });

  it('explain shows the level and that the persona is autonomous', async () => {
    const { runtime } = setUp({ allowAutonomous: true });
    runtime.load(program(AUTONOMOUS_HIGH));
    const command = parseCommand('/persona explain Deployer');
    if (!command.ok) throw new Error('the command is expected to parse');
    const result = await runtime.execute(command.value);
    expect(result.summary).toContain(
      'risk:        high — posts to a partner — a PCL level, not a legal category'
    );
    expect(result.summary).toContain(
      'autonomous:  nightly batch, nobody on call — runs without approval; the host allowed it, and the audit log records each waiver'
    );
    expect(result.data).toMatchObject({ risk: 'high', autonomous: true });
  });

  it('the audit is never waived: both keys and no log is refused', () => {
    const { runtime } = setUp({ allowAutonomous: true, audit: false });
    expect(() => runtime.load(program(AUTONOMOUS_HIGH))).toThrow(
      /keeps no audit log.*the one requirement nothing waives/
    );
  });

  it('a command never loads an autonomous persona, whatever the host allows', async () => {
    const work = join(process.cwd(), 'pcl-test-risk');
    mkdirSync(work, { recursive: true });
    try {
      writeFileSync(join(work, 'auto.pcl'), AUTONOMOUS_HIGH, 'utf8');
      const { runtime } = setUp({ allowAutonomous: true });
      runtime.load(
        program(
          persona('  risk: high because "x"\n  autonomous: "batch"', 'Host')
        )
      );
      const command = parseCommand(
        '/persona module import "pcl-test-risk/auto.pcl"'
      );
      if (!command.ok) throw new Error('the command is expected to parse');
      const result = await runtime.execute(command.value);
      expect(result.ok).toBe(false);
      expect(result.summary).toContain(
        'a command never loads an autonomous persona'
      );
      expect(runtime.getPersona('Deployer')).toBeUndefined();
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                        EVERY WAIVER, BEFORE ITS EFFECT
// ═══════════════════════════════════════════════════════════════════════════════

describe('each waived requirement is audited', () => {
  it('an ungated call: the waiver, then the capability intent, then the call', async () => {
    const { runtime, entries, events, handlerCalls } = setUp({
      allowAutonomous: true,
    });
    runtime.load(program(AUTONOMOUS_HIGH));
    await runtime.getPersona('Deployer')!.process(message('go'));

    expect(handlerCalls()).toBe(1);
    const journal = entries().map((entry) => `${entry.kind}:${entry.type}`);
    const waiver = journal.lastIndexOf('intent:risk:bypass');
    const intent = journal.indexOf('intent:capability');
    expect(waiver).toBeGreaterThan(-1);
    expect(intent).toBeGreaterThan(waiver);
    expect(bypasses(entries()).at(-1)).toEqual({
      requirement: 'approval',
      level: 'high',
      capability: 'Post',
    });
    expect(
      events
        .filter((e) => e.type === 'persona:requirement-bypassed')
        .map((e) =>
          e.type === 'persona:requirement-bypassed'
            ? [e.requirement, e.capability]
            : null
        )
    ).toEqual([
      ['approval', null],
      ['approval', 'Post'],
    ]);
  });

  it('a waiver that cannot be written stops the call', async () => {
    const { runtime, sink, handlerCalls } = setUp({ allowAutonomous: true });
    runtime.load(program(AUTONOMOUS_HIGH));
    sink.failAppends = true;
    await runtime
      .getPersona('Deployer')!
      .process(message('go'))
      .catch(() => undefined);
    expect(handlerCalls()).toBe(0);
  });

  it('critical, autonomous: lock, verify and signature are waived, one entry each', () => {
    const { runtime, entries } = setUp({ allowAutonomous: true });
    runtime.load(
      program(
        persona(
          '  risk: critical because "posts payments"\n  autonomous: "settlement window"'
        )
      )
    );
    expect(bypasses(entries()).map((data) => data.requirement)).toEqual([
      'approval',
      'lock',
      'verify',
      'signature',
    ]);
  });

  it('a declared control is never disarmed: a lock stays in force', () => {
    const { runtime } = setUp({ allowAutonomous: true });
    runtime.load(
      program(
        persona(
          '  risk: critical because "x"\n  lock: "production seal"\n  autonomous: "batch"'
        )
      )
    );
    expect(() =>
      runtime.getPersona('Deployer')!.configure({ tone: 'casual' })
    ).toThrow(/locked|seal/i);
  });

  it('the waiver record cannot be rebound by the host', () => {
    const { runtime } = setUp({ allowAutonomous: true });
    runtime.load(program(AUTONOMOUS_HIGH));
    expect(() => runtime.getPersona('Deployer')!.setRiskBypass(null)).toThrow(
      WorkflowConfigurationError
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//            DECLARED APPROVALS, UNDER BOTH KEYS (ADR-030 D24, D34)
// ═══════════════════════════════════════════════════════════════════════════════

describe('both keys bypass the approvals the file declares, and audit each one', () => {
  const DECLARED =
    '  approval { default within 15m role("ops") capability Post }';
  const AUTONOMOUS_APPROVED = persona(
    `  risk: high because "posts to a partner"\n  autonomous: "nightly batch, nobody on call"\n${DECLARED}`
  );

  /** An approver that fails the test if a human is ever asked. */
  function forbiddenApprover() {
    const asked: string[] = [];
    return {
      asked,
      approver: {
        decide: async (request: { target: string }) => {
          asked.push(request.target);
          throw new Error('should never be asked');
        },
      },
    };
  }

  /** An approver that says yes, and counts. */
  function countingApprover() {
    const asked: string[] = [];
    return {
      asked,
      approver: {
        decide: async (request: { persona: string | null; target: string }) => {
          asked.push(`${request.persona}:${request.target}`);
          return {
            verdict: 'approved' as const,
            decider: 'human' as const,
            role: 'ops',
            approver: '0'.repeat(64),
            attestation: 'host' as const,
          };
        },
      },
    };
  }

  const approvalBypasses = (entries: readonly AuditEntry[]) =>
    entries
      .filter(
        (entry) => entry.kind === 'intent' && entry.type === 'approval:bypassed'
      )
      .map((entry) => entry.data);

  it('runs the declared call without calling the approver, the bypass written before the call', async () => {
    const { asked, approver } = forbiddenApprover();
    const { runtime, entries, events, handlerCalls } = setUp({
      allowAutonomous: true,
      approvals: approver,
    });
    runtime.load(program(AUTONOMOUS_APPROVED));
    const answer = await runtime.getPersona('Deployer')!.process(message('go'));

    expect(asked).toEqual([]);
    expect(handlerCalls()).toBe(1);
    expect(answer.content).toBe('posted');

    expect(approvalBypasses(entries())).toEqual([
      expect.objectContaining({
        persona: 'Deployer',
        workflow: null,
        kind: 'capability',
        target: 'Post',
        role: 'ops',
        autonomous: 'nightly batch, nobody on call',
      }),
    ]);
    const journal = entries().map((entry) => `${entry.kind}:${entry.type}`);
    expect(journal.indexOf('intent:approval:bypassed')).toBeGreaterThan(-1);
    expect(journal.indexOf('intent:capability')).toBeGreaterThan(
      journal.indexOf('intent:approval:bypassed')
    );
    expect(
      events
        .filter((e) => e.type === 'approval:decided')
        .map((e) =>
          e.type === 'approval:decided' ? [e.outcome, e.approver] : null
        )
    ).toEqual([['bypassed', null]]);
  });

  it('needs no approver at all: an unattended host has none to register', async () => {
    const { runtime, entries, handlerCalls } = setUp({
      allowAutonomous: true,
      approvals: undefined,
    });
    runtime.load(program(AUTONOMOUS_APPROVED));
    await runtime.getPersona('Deployer')!.process(message('go'));
    expect(handlerCalls()).toBe(1);
    expect(approvalBypasses(entries())).toHaveLength(1);
  });

  it('a bypass that cannot be written does not happen: no call, no human', async () => {
    const { asked, approver } = forbiddenApprover();
    const { runtime, sink, events, handlerCalls } = setUp({
      allowAutonomous: true,
      approvals: approver,
    });
    runtime.load(program(AUTONOMOUS_APPROVED));
    sink.failAppends = true;
    await runtime
      .getPersona('Deployer')!
      .process(message('go'))
      .catch(() => undefined);
    expect(handlerCalls()).toBe(0);
    expect(asked).toEqual([]);
    expect(
      events
        .filter((e) => e.type === 'approval:decided')
        .map((e) => (e.type === 'approval:decided' ? e.outcome : null))
    ).toEqual(['audit-unavailable']);
  });

  it('the same file without the host key is refused, and never bypasses', () => {
    const { asked, approver } = forbiddenApprover();
    const { runtime, entries } = setUp({ approvals: approver });
    expect(() => runtime.load(program(AUTONOMOUS_APPROVED))).toThrow(
      /does not allow autonomous personas/
    );
    expect(approvalBypasses(entries())).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('per persona, never global: a persona without the file key still asks a human', async () => {
    const { asked, approver } = countingApprover();
    const source = `${AUTONOMOUS_APPROVED}persona Reviewer {
  intent: "Reviews"
  capabilities: [Post]
${ACCESS}
${DECLARED}
}
`;
    const { runtime, entries, handlerCalls } = setUp(
      { allowAutonomous: true, approvals: approver },
      {
        ...CALL,
        Reviewer: [
          {
            toolCalls: [
              { name: 'Post', arguments: { target: 'https://a.com/hook' } },
            ],
          },
          { content: 'reviewed' },
        ],
      }
    );
    runtime.load(program(source));

    await runtime.getPersona('Reviewer')!.process(message('go'));
    expect(asked).toEqual(['Reviewer:Post']);
    expect(approvalBypasses(entries())).toEqual([]);

    await runtime.getPersona('Deployer')!.process(message('go'));
    expect(asked).toEqual(['Reviewer:Post']);
    expect(approvalBypasses(entries()).map((data) => data.persona)).toEqual([
      'Deployer',
    ]);
    expect(handlerCalls()).toBe(2);
  });

  it('a persona without the file key and no approver is refused at load, host key or not', () => {
    const source = `${AUTONOMOUS_APPROVED}persona Reviewer {
  intent: "Reviews"
  capabilities: [Post]
${ACCESS}
${DECLARED}
}
`;
    const { runtime } = setUp({ allowAutonomous: true, approvals: undefined });
    expect(() => runtime.load(program(source))).toThrow(
      /Persona "Reviewer" puts capability Post under human approval, and no approver is registered/
    );
  });

  it('handover gaining: the source holds both keys, so no human is asked', async () => {
    const { asked, approver } = forbiddenApprover();
    const source =
      persona(
        `  risk: high because "posts to a partner"\n  autonomous: "nightly batch"\n  approval { default within 15m role("ops") capability Post handover gaining }`
      ) +
      `persona Wider {
  intent: "Notify more partners"
  capabilities: [Post]
  access { url { allow host "a.com" as partner allow host "b.com" as other } }
}
`;
    const { runtime, entries } = setUp({
      allowAutonomous: true,
      approvals: approver,
    });
    runtime.load(program(source));
    const handed = await runtime.handover('Deployer', 'Wider');
    expect(handed.ok).toBe(true);
    if (!handed.ok) return;
    expect(handed.value.rights.gained.length).toBeGreaterThan(0);
    expect(asked).toEqual([]);
    expect(approvalBypasses(entries())).toEqual([
      expect.objectContaining({
        persona: 'Deployer',
        kind: 'handover',
        target: 'gaining',
        autonomous: 'nightly batch',
      }),
    ]);
  });

  it('handover gaining from a persona without the file key asks a human', async () => {
    const { asked, approver } = countingApprover();
    const source =
      persona(
        `  approval { default within 15m role("ops") capability Post handover gaining }`
      ) +
      `persona Wider {
  intent: "Notify more partners"
  capabilities: [Post]
  access { url { allow host "a.com" as partner allow host "b.com" as other } }
}
persona Night {
  intent: "n"
  risk: high because "x"
  autonomous: "batch"
}
`;
    const { runtime, entries } = setUp({
      allowAutonomous: true,
      approvals: approver,
    });
    runtime.load(program(source));
    const handed = await runtime.handover('Deployer', 'Wider');
    expect(handed.ok).toBe(true);
    expect(asked).toEqual(['Deployer:gaining']);
    expect(approvalBypasses(entries())).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     WHAT THE LEVEL REQUIRES, AT LOAD
// ═══════════════════════════════════════════════════════════════════════════════

describe('what a level requires, for a program that skipped the analyzer', () => {
  it('high without an audit log is refused', () => {
    const { runtime } = setUp({ audit: false });
    expect(() =>
      runtime.load(
        program(
          persona(
            '  risk: high because "x"\n  approval { default within 15m role("ops") capability Post }'
          )
        )
      )
    ).toThrow(
      /is risk high, and this runtime keeps no audit log.*\(ADR-030 D23, D24, E_SEMANTIC_091\)/
    );
  });

  it('high with its requirements met loads, without a waiver', () => {
    const { runtime, entries, events } = setUp();
    runtime.load(
      program(
        persona(
          '  risk: high because "x"\n  approval { default within 15m role("ops") capability Post }'
        )
      )
    );
    expect(runtime.getPersona('Deployer')).toBeDefined();
    expect(bypasses(entries())).toEqual([]);
    expect(events.some((e) => e.type === 'persona:autonomous')).toBe(false);
  });

  itByHost(
    'high without approval is refused, naming the capability (E_SEMANTIC_091)',
    () => {
      const { runtime } = setUp();
      expect(() =>
        runtime.load(
          program(persona('  risk: high because "x"')),
          hostVouched()
        )
      ).toThrow(/is risk high and lacks: approval of Post \(E_SEMANTIC_091\)/);
    }
  );

  it('critical requires a signature even where the host does not', () => {
    const { runtime } = setUp();
    expect(() =>
      runtime.load(
        program(
          persona(
            '  risk: critical because "x"\n  lock: "seal"\n  verify { secrets: "output.no-secrets" }\n  approval { default within 15m role("ops") capability Post }'
          )
        )
      )
    ).toThrow(
      /is not signed, and its risk level critical requires a signature \(ADR-030, E_SEMANTIC_091\)/
    );
  });

  it('critical signed by a trusted key loads; the same file unsigned, or with no trusted key, does not', () => {
    // No capability: the persona that passed `pcl check --strict` with lock and
    // verify — the signature is the requirement only the load can prove.
    const source =
      'persona Payer {\n  intent: "settle payments"\n  risk: critical because "settles payments"\n  lock: "seal"\n  verify { secrets: "output.no-secrets" }\n}\n';
    const parsedProgram = program(source);
    const decl = parsedProgram.statements[0] as AST.PersonaDeclaration;
    const key = generateSigningKey('ed25519');
    const signature = signManifest(
      buildManifest({
        persona: 'Payer',
        own: decl,
        ancestors: [],
        fragments: [],
        capabilities: [],
      }),
      'release',
      { ed25519: key.privateKey }
    );
    const trustedSigners = [
      { signer: 'release', keys: { ed25519: key.publicKey } },
    ];
    const verifiers = new VerifierRegistry([
      {
        id: 'output.no-secrets',
        run: async () => ({ status: 'pass' as const, summary: 'ok' }),
      },
    ]);

    expect(() => setUp({ verifiers }).runtime.load(program(source))).toThrow(
      /"Payer" is not signed, and its risk level critical requires a signature \(ADR-030, E_SEMANTIC_091\)/
    );
    expect(() =>
      setUp({
        verifiers,
        signatures: new Map([['Payer', signature]]),
      }).runtime.load(program(source))
    ).toThrow(
      /"Payer" is risk critical and must be signed \(ADR-030, E_SEMANTIC_091\).*trusts no key/
    );

    const { runtime } = setUp({
      verifiers,
      signatures: new Map([['Payer', signature]]),
      trustedSigners,
    });
    expect(() => runtime.load(program(source))).not.toThrow();
    expect(runtime.getPersona('Payer')).toBeDefined();

    // Edited after signing: the signature no longer covers what loads.
    const edited = source.replace('settle payments', 'settle all payments');
    expect(() =>
      setUp({
        verifiers,
        signatures: new Map([['Payer', signature]]),
        trustedSigners,
      }).runtime.load(program(edited))
    ).toThrow(/"Payer" failed signature verification/);
  });

  itByHost(
    'a prohibited practice, a malformed level, a team below its member',
    () => {
      expect(() =>
        setUp().runtime.load(
          program('persona P { intent: "p" risk: unacceptable }'),
          hostVouched()
        )
      ).toThrow(/E_SEMANTIC_093/);
      expect(() =>
        setUp().runtime.load(
          program('persona P { intent: "p" risk: severe }'),
          hostVouched()
        )
      ).toThrow(/E_SEMANTIC_090/);
      expect(() =>
        setUp().runtime.load(
          program(
            `${persona('  risk: high because "x"\n  approval { default within 15m role("ops") capability Post }')}team T { members: [Deployer] risk: low }`
          ),
          hostVouched()
        )
      ).toThrow(
        /Team "T" declares risk low, below "Deployer" \(high\) \(E_SEMANTIC_092\)/
      );
    }
  );

  itByHost('a child below its parent', () => {
    expect(() =>
      setUp().runtime.load(
        program(
          'persona Base { intent: "b" risk: medium }\npersona Child extends Base { intent: "c" risk: minimal }'
        ),
        hostVouched()
      )
    ).toThrow(
      /declares risk low under "Base", which is medium\. A child is at least as risky as its parent \(E_SEMANTIC_092\)/
    );
  });

  it('no risk, no requirement — and no audit log needed (D25)', () => {
    const { runtime } = setUp({ audit: false });
    runtime.load(program(persona('')));
    expect(runtime.getPersona('Deployer')).toBeDefined();
  });
});
