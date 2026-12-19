/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — the terminal approver (ADR-031 D28, D30, D32)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * D28: no TTY, no approver — and `pcl run` refuses a program that declares an
 * approval at load, before any step runs, saying why there is none.
 * D32: without `PCL_AUDIT_SALT` (or with one shorter than 16 bytes) there is
 * no approver either: the approver is recorded as a keyed pseudonym, never by
 * name. D30: roles are self-attested, declared before the session, and a
 * request for a role the session did not declare is refused without a prompt.
 *
 * The unit half drives `terminalApprover` directly; the integration half drives
 * `runCommand` with an injected terminal (`interactive`, `ask`).
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  APPROVAL_SALT_ENV,
  terminalApprover,
  type TerminalApproverOptions,
} from '../../../src/cli/utils/terminal-approver';
import { RUN_EXIT, runCommand } from '../../../src/cli/commands/run';
import { isColorEnabled, setColorEnabled } from '../../../src/cli/utils/colors';
import { ScriptedProvider } from '../../../src/eval/scripted-provider';
import type { ApprovalRequest } from '../../../src/runtime/approval';

const SALT = 's'.repeat(32);

function options(
  overrides: Partial<TerminalApproverOptions> = {}
): TerminalApproverOptions & {
  readonly printed: string[];
  readonly asked: string[];
} {
  const printed: string[] = [];
  const asked: string[] = [];
  return {
    interactive: true,
    roles: ['release-manager'],
    salt: SALT,
    user: 'alice',
    ask: async (question) => {
      asked.push(question);
      return 'y';
    },
    print: (line) => printed.push(line),
    printed,
    asked,
    ...overrides,
  };
}

function request(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    id: 'approval-1',
    persona: 'Releaser',
    workflow: null,
    kind: 'capability',
    target: 'Deploy',
    decider: 'human',
    role: 'release-manager',
    agent: null,
    withinMs: 60_000,
    reason: null,
    subject: { capability: 'Deploy', arguments: { target: 'prod' } },
    subjectDigest: '0'.repeat(64),
    requestedAt: new Date(0),
    ...overrides,
  };
}

const signal = () => new AbortController().signal;

describe('terminalApprover — when there is none', () => {
  it('has none without an interactive terminal (D28)', () => {
    expect(terminalApprover(options({ interactive: false }))).toEqual({
      unavailable:
        'no interactive terminal: an approval needs a human at a TTY, or a host approver (createRuntime({ approvals }))',
    });
  });

  it(`has none without ${APPROVAL_SALT_ENV} (D32)`, () => {
    expect(APPROVAL_SALT_ENV).toBe('PCL_AUDIT_SALT');
    expect(terminalApprover(options({ salt: undefined }))).toEqual({
      unavailable:
        'PCL_AUDIT_SALT is not set: the approver is recorded as a keyed pseudonym, never by name, and the key is yours to set',
    });
  });

  it('has none with a salt shorter than 16 bytes, and accepts exactly 16', () => {
    expect(terminalApprover(options({ salt: 'x'.repeat(15) }))).toEqual({
      unavailable:
        'PCL_AUDIT_SALT is shorter than 16 bytes: the approver is recorded as a keyed pseudonym, never by name, and the key is yours to set',
    });
    expect(
      'approver' in terminalApprover(options({ salt: 'x'.repeat(16) }))
    ).toBe(true);
  });

  it('has none when a declared role is not a role name', () => {
    expect(
      terminalApprover(options({ roles: ['release-manager', 'Bad Role'] }))
    ).toEqual({
      unavailable:
        '--approver-role "Bad Role" is not a role name (lowercase, digits, ".", "_", "-")',
    });
  });

  it('checks the terminal before the salt: no TTY wins over a missing salt', () => {
    const result = terminalApprover(
      options({ interactive: false, salt: undefined })
    );
    expect('unavailable' in result && result.unavailable).toMatch(
      /^no interactive terminal/
    );
  });
});

describe('terminalApprover — deciding', () => {
  it('records the OS user as an HMAC-SHA-256 pseudonym under the salt, never by name', async () => {
    const o = options();
    const result = terminalApprover(o);
    if (!('approver' in result)) throw new Error(result.unavailable);

    const expected = createHmac('sha256', SALT).update('alice').digest('hex');
    expect(result.pseudonym).toBe(expected);
    const answer = await result.approver.decide(request(), signal());
    expect(answer).toEqual({
      verdict: 'approved',
      decider: 'human',
      role: 'release-manager',
      approver: expected,
      attestation: 'self',
    });
    expect(JSON.stringify(answer)).not.toContain('alice');
    expect(o.printed.join('\n')).not.toContain('alice');
  });

  it('a different salt gives a different pseudonym for the same user', () => {
    const a = terminalApprover(options());
    const b = terminalApprover(options({ salt: 't'.repeat(32) }));
    if (!('approver' in a) || !('approver' in b))
      throw new Error('unavailable');
    expect(a.pseudonym).not.toBe(b.pseudonym);
  });

  it.each([
    ['y', 'approved'],
    ['YES', 'approved'],
    ['  y  ', 'approved'],
    ['n', 'refused'],
    ['', 'refused'],
    ['ok', 'refused'],
  ])('answer %j is %s — anything but yes refuses', async (typed, verdict) => {
    const result = terminalApprover(options({ ask: async () => typed }));
    if (!('approver' in result)) throw new Error(result.unavailable);
    expect((await result.approver.decide(request(), signal())).verdict).toBe(
      verdict
    );
  });

  it('refuses a role the session did not declare, without asking anyone', async () => {
    const o = options({ roles: ['ops'] });
    const result = terminalApprover(o);
    if (!('approver' in result)) throw new Error(result.unavailable);

    await expect(result.approver.decide(request(), signal())).rejects.toThrow(
      'this approval needs role "release-manager", and the session declared "ops" (pcl … --approver-role release-manager)'
    );
    expect(o.asked).toEqual([]);
    expect(o.printed).toEqual([]);
  });

  it('shows what would run with control characters neutralised and bounded', async () => {
    const o = options();
    const result = terminalApprover(o);
    if (!('approver' in result)) throw new Error(result.unavailable);

    await result.approver.decide(
      request({
        subject: { target: 'prod\u001b[2J\u0007', blob: 'x'.repeat(3_000) },
      }),
      signal()
    );
    const shown = o.printed.find((line) => line.includes('would run:'))!;
    // eslint-disable-next-line no-control-regex
    expect(shown).not.toMatch(/[\u0000-\u001f\u007f]/);
    expect(shown).toMatch(/… \[\d+ characters more\]$/);
    expect(o.printed).toContain(
      '⏸  Approval needed — role "release-manager" (self-attested), 60s to decide'
    );
    expect(o.printed).toContain(
      '   Releaser wants to invoke capability Deploy'
    );
  });
});

describe('pcl run with an approval step', () => {
  let dir: string;
  let colorsWereEnabled: boolean;
  const WORKFLOW = `persona Writer { intent: "w" }
workflow Ship {
  steps: Writer -> approval("release", 30m, role("release-manager"))
}
`;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-approver-'));
    colorsWereEnabled = isColorEnabled();
    setColorEnabled(false);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setColorEnabled(colorsWereEnabled);
    rmSync(dir, { recursive: true, force: true });
  });

  async function runShip(terminal: {
    interactive: boolean;
    salt?: string;
    roles?: string[];
    answer?: string;
  }) {
    const file = join(dir, 'ship.pcl');
    writeFileSync(file, WORKFLOW);
    const provider = new ScriptedProvider({
      script: { Writer: [{ content: 'draft' }] },
    });
    const stdout: string[] = [];
    const stderr: string[] = [];
    const asked: string[] = [];
    const code = await runCommand(
      file,
      { input: 'go', approverRoles: terminal.roles ?? ['release-manager'] },
      {
        env: {
          ANTHROPIC_API_KEY: 'test-key',
          ...(terminal.salt !== undefined
            ? { PCL_AUDIT_SALT: terminal.salt }
            : {}),
        },
        cwd: dir,
        createProvider: () => provider,
        signal: new AbortController().signal,
        stdout: (line) => stdout.push(line),
        stderr: (line) => stderr.push(line),
        interactive: terminal.interactive,
        ask: async (question) => {
          asked.push(question);
          return terminal.answer ?? 'y';
        },
      }
    );
    return { code, stdout, stderr, asked, provider };
  }

  // The persona before the workflow was installed when the workflow refused:
  // the refusal says so (ADR-046 D7, THREAT-MODEL-RUNTIME O5).
  const LOAD_REFUSAL =
    'Error: Workflow "Ship" holds at approval("release") for a human decision, and no approver is registered. Pass createRuntime({ approvals }) — in the CLI, run on an interactive terminal (ADR-031 D28).' +
    ' — the load was partly applied, installed before the refusal: Writer. Fix the refused declaration and load the file again.';

  it('without a TTY, refuses at load before any step runs, and says why', async () => {
    const { code, stdout, stderr, asked, provider } = await runShip({
      interactive: false,
      salt: SALT,
    });
    expect(code).toBe(RUN_EXIT.USAGE);
    expect(stdout).toEqual([]);
    expect(stderr).toEqual([
      'note: no approver in this run — no interactive terminal: an approval needs a human at a TTY, or a host approver (createRuntime({ approvals }))',
      LOAD_REFUSAL,
    ]);
    expect(asked).toEqual([]);
    expect(provider.requests).toEqual([]);
  });

  it(`at a TTY without ${APPROVAL_SALT_ENV}, refuses at load and names the variable`, async () => {
    const { code, stderr, asked, provider } = await runShip({
      interactive: true,
    });
    expect(code).toBe(RUN_EXIT.USAGE);
    expect(stderr).toEqual([
      'note: no approver in this run — PCL_AUDIT_SALT is not set: the approver is recorded as a keyed pseudonym, never by name, and the key is yours to set',
      LOAD_REFUSAL,
    ]);
    expect(asked).toEqual([]);
    expect(provider.requests).toEqual([]);
  });

  it('at a TTY with the salt, asks once and completes on yes', async () => {
    const { code, stdout, asked } = await runShip({
      interactive: true,
      salt: SALT,
      answer: 'y',
    });
    expect(code).toBe(RUN_EXIT.OK);
    expect(stdout).toEqual(['draft']);
    expect(asked).toEqual(['   Approve? [y/N] ']);
  });

  it('at a TTY with the salt, fails the run on no', async () => {
    const { code, stdout, stderr } = await runShip({
      interactive: true,
      salt: SALT,
      answer: 'n',
    });
    expect(code).toBe(RUN_EXIT.FAILED);
    expect(stdout).toEqual([]);
    expect(stderr.at(-1)).toBe(
      '✗ Workflow "Ship" failed (APPROVAL_REFUSED): Approval of approval("release") was not obtained (refused): a human holding "release-manager" refused'
    );
  });

  it('a session that did not declare the role is never asked, and the run fails', async () => {
    const { code, asked, stderr } = await runShip({
      interactive: true,
      salt: SALT,
      roles: ['ops'],
    });
    expect(code).toBe(RUN_EXIT.FAILED);
    expect(asked).toEqual([]);
    expect(stderr.at(-1)).toContain(
      'was not obtained (failed): the approver failed: this approval needs role "release-manager", and the session declared "ops"'
    );
  });
});

describe('terminalApprover — requester and agent (ADR-038)', () => {
  it('requester: whoever drives the run confirms, with no role declared', async () => {
    const o = options({ roles: [] });
    const result = terminalApprover(o);
    if (!('approver' in result)) throw new Error(result.unavailable);
    const answer = await result.approver.decide(
      request({ decider: 'requester', role: null }),
      signal()
    );
    expect(answer).toMatchObject({
      verdict: 'approved',
      decider: 'human',
      role: null,
      attestation: 'self',
    });
    expect(o.printed.join('\n')).toContain(
      'Confirmation needed — you drive this run'
    );
    expect(o.asked).toEqual(['   Approve? [y/N] ']);
  });

  it('requester: a no refuses — a human still decides', async () => {
    const result = terminalApprover(
      options({ roles: [], ask: async () => 'n' })
    );
    if (!('approver' in result)) throw new Error(result.unavailable);
    const answer = await result.approver.decide(
      request({ decider: 'requester', role: null }),
      signal()
    );
    expect(answer.verdict).toBe('refused');
  });

  it('agent: never answered at the terminal', async () => {
    const o = options();
    const result = terminalApprover(o);
    if (!('approver' in result)) throw new Error(result.unavailable);
    await expect(
      result.approver.decide(
        request({ decider: 'agent', role: null, agent: 'Reviewer' }),
        signal()
      )
    ).rejects.toThrow('decided by a persona, not at the terminal');
    expect(o.asked).toEqual([]);
  });
});

describe('pcl run — requester needs no --approver-role, agent needs --allow-agent-approval', () => {
  let dir: string;
  let colorsWereEnabled: boolean;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-decider-'));
    colorsWereEnabled = isColorEnabled();
    setColorEnabled(false);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setColorEnabled(colorsWereEnabled);
    rmSync(dir, { recursive: true, force: true });
  });

  async function run(
    source: string,
    script: Record<string, { content: string }[]>,
    flags: { allowAgentApproval?: boolean } = {}
  ) {
    const file = join(dir, 'ship.pcl');
    writeFileSync(file, source);
    const provider = new ScriptedProvider({ script });
    const stdout: string[] = [];
    const stderr: string[] = [];
    const asked: string[] = [];
    const code = await runCommand(
      file,
      { input: 'go', ...flags },
      {
        env: { ANTHROPIC_API_KEY: 'test-key', PCL_AUDIT_SALT: SALT },
        cwd: dir,
        createProvider: () => provider,
        signal: new AbortController().signal,
        stdout: (line) => stdout.push(line),
        stderr: (line) => stderr.push(line),
        interactive: true,
        ask: async (question) => {
          asked.push(question);
          return 'y';
        },
      }
    );
    return { code, stdout, stderr, asked };
  }

  it('a requester step is asked at the terminal with no role declared', async () => {
    const { code, stdout, asked } = await run(
      `persona Writer { intent: "w" }
workflow Ship {
  steps: Writer -> approval("release", 30m, requester)
}
`,
      { Writer: [{ content: 'draft' }] }
    );
    expect(code).toBe(RUN_EXIT.OK);
    expect(stdout).toEqual(['draft']);
    expect(asked).toEqual(['   Approve? [y/N] ']);
  });

  const AGENT = `persona Writer { intent: "w" }
persona Gatekeeper { intent: "judge" }
workflow Ship {
  steps: Writer -> approval("release", 30m, agent(Gatekeeper))
}
`;

  it('an agent step is refused at load without the opt-in', async () => {
    const { code, stderr, asked } = await run(AGENT, {
      Writer: [{ content: 'draft' }],
    });
    expect(code).toBe(RUN_EXIT.USAGE);
    expect(stderr.join('\n')).toContain('pcl run --allow-agent-approval');
    expect(asked).toEqual([]);
  });

  it('with --allow-agent-approval the persona decides, and nobody is asked', async () => {
    const { code, stdout, asked } = await run(
      AGENT,
      {
        Writer: [{ content: 'draft' }],
        Gatekeeper: [{ content: '{"verdict":"approved","rationale":"fine"}' }],
      },
      { allowAgentApproval: true }
    );
    expect(code).toBe(RUN_EXIT.OK);
    expect(stdout).toEqual(['draft']);
    expect(asked).toEqual([]);
  });
});
