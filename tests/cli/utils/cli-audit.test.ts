/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — what a terminal approval leaves in the sealed audit log
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `--audit <dir>` (ADR-029, ADR-031 D30). Each test reads the log back from
 * disk and asserts the entries themselves, never a return value:
 *
 *   - the session's self-attested declaration — pseudonym, roles,
 *     `attestation: "self"` — is written once, before the first decision;
 *   - every decision, a refusal included, is journalled as `approval:decided`
 *     with decider, role, pseudonym and attestation; a yes also gets its
 *     `approval` intent before the effect;
 *   - the OS user name appears nowhere; the log verifies;
 *   - a log that cannot be opened or written stops the run before anyone is
 *     asked.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { createHmac } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { RUN_EXIT, runCommand } from '../../../src/cli/commands/run';
import {
  commandCommand,
  SESSION_EXIT,
} from '../../../src/cli/commands/session';
import {
  APPROVER_DECLARED,
  recordApproverDeclaration,
} from '../../../src/cli/utils/cli-audit';
import { isColorEnabled, setColorEnabled } from '../../../src/cli/utils/colors';
import { AuditLog } from '../../../src/audit/log';
import { DirectoryAuditSink } from '../../../src/audit/sink';
import { contentsOf, verifyAuditLog } from '../../../src/audit/verify';
import { parseEntry, type AuditEntry } from '../../../src/audit/entry';
import { ScriptedProvider } from '../../../src/eval/scripted-provider';

const SALT = 's'.repeat(32);
const PSEUDONYM = createHmac('sha256', SALT)
  .update(userInfo().username)
  .digest('hex');

const SHIP = `persona Writer { intent: "w" }
workflow Ship {
  steps: Writer -> approval("release", 30m, role("release-manager"))
}
`;

function entriesIn(directory: string): AuditEntry[] {
  const sink = new DirectoryAuditSink(directory);
  return sink
    .segments()
    .flatMap((segment) => sink.read(segment))
    .map((line) => {
      const entry = parseEntry(line);
      if (entry === null) throw new Error(`unreadable audit line: ${line}`);
      return entry;
    });
}

function rawLog(directory: string): string {
  const sink = new DirectoryAuditSink(directory);
  return sink
    .segments()
    .flatMap((segment) => sink.read(segment))
    .join('\n');
}

let dir: string;
let colorsWereEnabled: boolean;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pcl-cli-audit-'));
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

async function runShip(
  answer: string,
  audit: string | null = join(dir, 'audit')
) {
  const file = join(dir, 'ship.pcl');
  writeFileSync(file, SHIP);
  const provider = new ScriptedProvider({
    script: { Writer: [{ content: 'draft' }] },
  });
  const stderr: string[] = [];
  const asked: string[] = [];
  const code = await runCommand(
    file,
    {
      input: 'go',
      approverRoles: ['release-manager', 'ops'],
      ...(audit !== null ? { audit } : {}),
    },
    {
      env: { ANTHROPIC_API_KEY: 'test-key', PCL_AUDIT_SALT: SALT },
      cwd: dir,
      createProvider: () => provider,
      signal: new AbortController().signal,
      stdout: () => undefined,
      stderr: (line) => stderr.push(line),
      interactive: true,
      ask: async (question) => {
        asked.push(question);
        return answer;
      },
    }
  );
  return { code, stderr, asked };
}

describe('pcl run --audit with the terminal approver', () => {
  it('writes the declaration once, first, then the approval and its decision', async () => {
    const { code } = await runShip('y');
    expect(code).toBe(RUN_EXIT.OK);

    const entries = entriesIn(join(dir, 'audit'));
    const declared = entries.filter(
      (entry) => entry.type === APPROVER_DECLARED
    );
    expect(declared).toHaveLength(1);
    expect(declared[0]).toMatchObject({
      kind: 'intent',
      entity: null,
      data: {
        decider: 'human',
        approver: PSEUDONYM,
        roles: ['release-manager', 'ops'],
        attestation: 'self',
      },
    });

    const approval = entries.find((entry) => entry.type === 'approval')!;
    expect(approval).toMatchObject({
      kind: 'intent',
      data: {
        kind: 'step',
        decider: 'human',
        role: 'release-manager',
        approver: PSEUDONYM,
        attestation: 'self',
      },
    });
    const decided = entries.find((entry) => entry.type === 'approval:decided')!;
    expect(decided).toMatchObject({
      kind: 'event',
      data: {
        decider: 'human',
        role: 'release-manager',
        outcome: 'approved',
        approver: PSEUDONYM,
        attestation: 'self',
      },
    });

    // The declaration precedes every decision; the yes precedes its outcome.
    expect(declared[0]!.seq).toBeLessThan(approval.seq);
    expect(approval.seq).toBeLessThan(decided.seq);
    expect(rawLog(join(dir, 'audit'))).not.toContain(userInfo().username);
    expect(
      verifyAuditLog(
        contentsOf(new DirectoryAuditSink(join(dir, 'audit'))),
        null
      ).ok
    ).toBe(true);
  });

  it('journals a refusal with who refused, and writes no approval intent', async () => {
    const { code } = await runShip('n');
    expect(code).toBe(RUN_EXIT.FAILED);

    const entries = entriesIn(join(dir, 'audit'));
    expect(entries.some((entry) => entry.type === 'approval')).toBe(false);
    expect(
      entries.find((entry) => entry.type === 'approval:decided')
    ).toMatchObject({
      data: {
        decider: 'human',
        role: 'release-manager',
        outcome: 'refused',
        approver: PSEUDONYM,
        attestation: 'self',
      },
    });
  });

  it('writes nothing anywhere without --audit', async () => {
    const { code } = await runShip('y', null);
    expect(code).toBe(RUN_EXIT.OK);
    expect(existsSync(join(dir, 'audit'))).toBe(false);
  });

  it('refuses the run, asking nobody, when the log cannot be opened', async () => {
    const notADirectory = join(dir, 'taken');
    writeFileSync(notADirectory, 'a file, not a log');
    const { code, stderr, asked } = await runShip('y', notADirectory);
    expect(code).toBe(RUN_EXIT.USAGE);
    expect(asked).toEqual([]);
    expect(stderr.join('\n')).toContain(`Error: --audit ${notADirectory}:`);
    expect(readFileSync(notADirectory, 'utf8')).toBe('a file, not a log');
  });

  it('refuses the run, asking nobody, when the declaration cannot be written', async () => {
    const intent = AuditLog.prototype.intent;
    vi.spyOn(AuditLog.prototype, 'intent').mockImplementation(function (
      this: AuditLog,
      effect,
      entity,
      data
    ) {
      if (effect === APPROVER_DECLARED) throw new Error('disk full');
      return intent.call(this, effect, entity, data);
    });
    const { code, stderr, asked } = await runShip('y');
    expect(code).toBe(RUN_EXIT.USAGE);
    expect(asked).toEqual([]);
    expect(stderr.at(-1)).toBe(
      "Error: the audit log could not record who answers this run's approvals, so nothing runs: disk full"
    );
  });
});

describe('recordApproverDeclaration', () => {
  it('lets a write failure through: the caller must not run', () => {
    expect(() =>
      recordApproverDeclaration(
        {
          intent: () => {
            throw new Error('unwritable');
          },
        },
        { pseudonym: PSEUDONYM, roles: [] }
      )
    ).toThrow('unwritable');
  });
});

describe('pcl cmd — the session ships the terminal approver too (D28)', () => {
  async function cmd(interactive: boolean) {
    const file = join(dir, 'ship.pcl');
    writeFileSync(file, SHIP);
    const asked: string[] = [];
    const code = await commandCommand(
      '/persona workflow run Ship with "go"',
      { file, approverRoles: ['release-manager'], audit: join(dir, 'audit') },
      {
        env: { ANTHROPIC_API_KEY: 'test-key', PCL_AUDIT_SALT: SALT },
        interactive,
        ask: async (question) => {
          asked.push(question);
          return 'y';
        },
        createProvider: () =>
          new ScriptedProvider({ script: { Writer: [{ content: 'draft' }] } }),
      }
    );
    return { code, asked };
  }

  it('asks at the terminal, and the log names the session declaration and the decision', async () => {
    const { code, asked } = await cmd(true);
    expect(code).toBe(SESSION_EXIT.OK);
    expect(asked).toEqual(['   Approve? [y/N] ']);

    const entries = entriesIn(join(dir, 'audit'));
    expect(
      entries
        .filter((entry) => entry.type === APPROVER_DECLARED)
        .map((entry) => entry.data)
    ).toEqual([
      {
        decider: 'human',
        approver: PSEUDONYM,
        roles: ['release-manager'],
        attestation: 'self',
      },
    ]);
    expect(
      entries.find((entry) => entry.type === 'approval:decided')
    ).toMatchObject({
      data: {
        outcome: 'approved',
        role: 'release-manager',
        approver: PSEUDONYM,
      },
    });
  });

  it('without a TTY refuses the program at load, says why, and declares nothing', async () => {
    const errors = vi.mocked(console.error);
    const { code, asked } = await cmd(false);
    expect(code).toBe(SESSION_EXIT.USAGE);
    expect(asked).toEqual([]);
    expect(errors.mock.calls.flat().join('\n')).toContain(
      'note: no approver in this session — no interactive terminal'
    );
    expect(
      entriesIn(join(dir, 'audit')).some(
        (entry) => entry.type === APPROVER_DECLARED
      )
    ).toBe(false);
  });
});
