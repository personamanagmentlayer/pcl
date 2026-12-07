/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — `pcl repl` and `pcl cmd` ship the terminal approver (ADR-031, ADR-038)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `pcl cmd` already had coverage for `role(...)` through the sealed audit log
 * (tests/cli/utils/cli-audit.test.ts). What is new here:
 *
 *   - `agent(P)` through `--allow-agent-approval`, for both `pcl cmd` and
 *     `pcl repl` — refused without the opt-in, decided by the persona with it;
 *   - the REPL's own blocking prompt (ADR-031 D28): while an approval is
 *     pending, the next line typed decides it — it is never read as the next
 *     REPL command, and the REPL resumes normal command reading right after.
 *
 * The REPL is driven in-process, feeding a real stream so the same
 * `readline.Interface` the REPL loop reads from is also the one `rl.question`
 * intercepts — the mechanism the blocking model relies on.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { PassThrough } from 'node:stream';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  commandCommand,
  replCommand,
  SESSION_EXIT,
} from '../../../src/cli/commands/session';
import { isColorEnabled, setColorEnabled } from '../../../src/cli/utils/colors';
import { ScriptedProvider } from '../../../src/eval/scripted-provider';

const SALT = 's'.repeat(32);

const ROLE_WORKFLOW = `persona Writer { intent: "w" }
workflow Ship {
  steps: Writer -> approval("release", 30m, role("release-manager"))
}
`;

const AGENT_WORKFLOW = `persona Writer { intent: "w" }
persona Gatekeeper { intent: "judge" }
workflow Ship {
  steps: Writer -> approval("release", 30m, agent(Gatekeeper))
}
`;

async function waitFor(
  predicate: () => boolean,
  description: string,
  timeoutMs = 5_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for: ${description}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('pcl cmd and pcl repl — agent(P) needs --allow-agent-approval', () => {
  let dir: string;
  let colorsWereEnabled: boolean;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-session-agent-'));
    colorsWereEnabled = isColorEnabled();
    setColorEnabled(false);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setColorEnabled(colorsWereEnabled);
    rmSync(dir, { recursive: true, force: true });
  });

  it('pcl cmd: refused at load without the opt-in', async () => {
    const file = join(dir, 'ship.pcl');
    writeFileSync(file, AGENT_WORKFLOW);
    const errors = vi.mocked(console.error);

    const code = await commandCommand(
      '/persona workflow run Ship with "go"',
      { file },
      {
        env: { ANTHROPIC_API_KEY: 'test-key', PCL_AUDIT_SALT: SALT },
        interactive: true,
        ask: async () => 'y',
        createProvider: () =>
          new ScriptedProvider({ script: { Writer: [{ content: 'draft' }] } }),
      }
    );

    expect(code).toBe(SESSION_EXIT.USAGE);
    expect(errors.mock.calls.flat().join('\n')).toContain(
      'allowAgentApproval: true'
    );
  });

  it('pcl cmd: with --allow-agent-approval the persona decides, and nobody is asked', async () => {
    const file = join(dir, 'ship.pcl');
    writeFileSync(file, AGENT_WORKFLOW);
    const asked: string[] = [];

    const code = await commandCommand(
      '/persona workflow run Ship with "go"',
      { file, allowAgentApproval: true },
      {
        env: { ANTHROPIC_API_KEY: 'test-key', PCL_AUDIT_SALT: SALT },
        interactive: true,
        ask: async (question) => {
          asked.push(question);
          return 'y';
        },
        createProvider: () =>
          new ScriptedProvider({
            script: {
              Writer: [{ content: 'draft' }],
              Gatekeeper: [
                { content: '{"verdict":"approved","rationale":"fine"}' },
              ],
            },
          }),
      }
    );

    expect(code).toBe(SESSION_EXIT.OK);
    expect(asked).toEqual([]);
  });

  it('pcl repl: refused at load without the opt-in, and the session never starts a prompt loop', async () => {
    const file = join(dir, 'ship.pcl');
    writeFileSync(file, AGENT_WORKFLOW);
    const errors = vi.mocked(console.error);

    const code = await replCommand(
      { file, quiet: true },
      {
        env: { ANTHROPIC_API_KEY: 'test-key', PCL_AUDIT_SALT: SALT },
        interactive: true,
        ask: async () => 'y',
        createProvider: () =>
          new ScriptedProvider({ script: { Writer: [{ content: 'draft' }] } }),
      }
    );

    expect(code).toBe(SESSION_EXIT.USAGE);
    expect(errors.mock.calls.flat().join('\n')).toContain(
      'allowAgentApproval: true'
    );
  });

  it('pcl repl: with --allow-agent-approval the persona decides, and the session runs normally', async () => {
    const file = join(dir, 'ship.pcl');
    writeFileSync(file, AGENT_WORKFLOW);
    const asked: string[] = [];
    const stdin = new PassThrough();
    const stdout = new PassThrough();

    const result = replCommand(
      { file, allowAgentApproval: true },
      {
        env: { ANTHROPIC_API_KEY: 'test-key', PCL_AUDIT_SALT: SALT },
        interactive: true,
        ask: async (question) => {
          asked.push(question);
          return 'y';
        },
        createProvider: () =>
          new ScriptedProvider({
            script: {
              Writer: [{ content: 'draft' }],
              Gatekeeper: [
                { content: '{"verdict":"approved","rationale":"fine"}' },
              ],
            },
          }),
        stdin,
        stdout,
      }
    );

    stdin.write('/persona workflow run Ship with "go"\n');
    await waitFor(
      () =>
        vi
          .mocked(console.log)
          .mock.calls.flat()
          .some((line) => String(line).includes('Workflow Ship completed')),
      'the workflow to complete without asking anyone'
    );
    stdin.write('.exit\n');

    expect(await result).toBe(SESSION_EXIT.OK);
    expect(asked).toEqual([]);
  });
});

describe('pcl repl — the blocking approval prompt (ADR-031 D28)', () => {
  let dir: string;
  let colorsWereEnabled: boolean;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-session-blocking-'));
    colorsWereEnabled = isColorEnabled();
    setColorEnabled(false);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setColorEnabled(colorsWereEnabled);
    rmSync(dir, { recursive: true, force: true });
  });

  /**
   * Proves the pause/resume, not just that the flag is read: while the
   * approval is pending, a line that is a perfectly well-formed REPL command
   * (`/persona status`) is sent. If the loop were still reading commands —
   * the interleaving bug the host asked to rule out — that line would run
   * `/persona status` and print its "N active; N team(s)" summary. Instead
   * it must be consumed as the answer to "Approve? [y/N]", which is neither
   * "y" nor "yes", so the approval is refused and the summary never appears.
   * The REPL must still be alive afterwards and accept `.exit` normally,
   * proving it only paused rather than breaking.
   */
  it('the next line decides the pending approval — it is never read as the next command', async () => {
    const file = join(dir, 'ship.pcl');
    writeFileSync(file, ROLE_WORKFLOW);
    const stdin = new PassThrough();
    const stdout = new PassThrough();

    const result = replCommand(
      { file, approverRoles: ['release-manager'] },
      {
        env: { ANTHROPIC_API_KEY: 'test-key', PCL_AUDIT_SALT: SALT },
        interactive: true,
        createProvider: () =>
          new ScriptedProvider({ script: { Writer: [{ content: 'draft' }] } }),
        stdin,
        stdout,
      }
    );

    stdin.write('/persona workflow run Ship with "go"\n');
    await waitFor(
      () =>
        vi
          .mocked(console.error)
          .mock.calls.flat()
          .some((line) => String(line).includes('Approval needed')),
      'the approval prompt to be printed'
    );

    // Sent while the approval is pending: a well-formed command, not an
    // approval answer. The blocking model must still consume it as the
    // decision.
    stdin.write('/persona status\n');

    await waitFor(
      () =>
        vi
          .mocked(console.log)
          .mock.calls.flat()
          .some((line) => String(line).includes('Workflow Ship failed')),
      'the workflow to fail — refused by the mistyped "answer"'
    );

    // `/persona status` never ran as a command: its summary line never
    // appeared, because the line was consumed by the pending question.
    expect(
      vi
        .mocked(console.log)
        .mock.calls.flat()
        .some((line) => String(line).includes('team(s)'))
    ).toBe(false);

    // The REPL is still alive and reads the next line as an ordinary command.
    stdin.write('.exit\n');
    expect(await result).toBe(SESSION_EXIT.OK);
  });

  it('answered "y", the workflow completes and the REPL keeps reading commands', async () => {
    const file = join(dir, 'ship.pcl');
    writeFileSync(file, ROLE_WORKFLOW);
    const stdin = new PassThrough();
    const stdout = new PassThrough();

    const result = replCommand(
      { file, approverRoles: ['release-manager'] },
      {
        env: { ANTHROPIC_API_KEY: 'test-key', PCL_AUDIT_SALT: SALT },
        interactive: true,
        createProvider: () =>
          new ScriptedProvider({ script: { Writer: [{ content: 'draft' }] } }),
        stdin,
        stdout,
      }
    );

    stdin.write('/persona workflow run Ship with "go"\n');
    await waitFor(
      () =>
        vi
          .mocked(console.error)
          .mock.calls.flat()
          .some((line) => String(line).includes('Approval needed')),
      'the approval prompt to be printed'
    );

    stdin.write('y\n');
    await waitFor(
      () =>
        vi
          .mocked(console.log)
          .mock.calls.flat()
          .some((line) => String(line).includes('Workflow Ship completed')),
      'the workflow to complete'
    );

    // The session is still responsive to an ordinary command afterwards.
    stdin.write('/persona status\n');
    await waitFor(
      () =>
        vi
          .mocked(console.log)
          .mock.calls.flat()
          .some((line) => String(line).includes('team(s)')),
      '/persona status to run as an ordinary command after the decision'
    );

    stdin.write('.exit\n');
    expect(await result).toBe(SESSION_EXIT.OK);
  });
});
