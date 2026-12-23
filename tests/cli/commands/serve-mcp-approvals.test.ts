/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — `pcl serve mcp` keeps an audit log and asks approvals of the
 * client's user
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A persona at `risk: high` needs an audit log at load (ADR-030 D23), and an
 * approval needs a human (ADR-031). stdio is the protocol, so the human is
 * asked through the client — `elicitation/create` — and only with
 * `--approve-via-client`. Only an explicit approve approves; a client that
 * declared no elicitation, a decline and a role nobody declared refuse.
 */

import { createHmac } from 'node:crypto';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import {
  SERVE_EXIT,
  serveMcpCommand,
  type ServeMcpOptions,
} from '../../../src/cli/commands/serve';
import { ScriptedProvider } from '../../../src/eval/scripted-provider';
import { MCP_VERSION } from '../../../src/mcp/types/mcp';

const PROGRAM = `persona Writer {
  intent: "Draft the release notes"
  risk: high because "publishes release notes"
}
workflow Ship {
  steps: Writer -> approval("release", 30m, role("ops"))
}
`;

const SALT = 's'.repeat(32);

let dir: string;
let said: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pcl-serve-mcp-approvals-'));
  said = [];
  writeFileSync(join(dir, 'ship.pcl'), PROGRAM);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A client end of an in-process `serve mcp`, frames by arrival. */
function client() {
  const input = new PassThrough();
  const output = new PassThrough();
  const frames: Record<string, unknown>[] = [];
  let buffer = '';
  output.on('data', (chunk: Buffer) => {
    buffer += chunk.toString();
    let newline: number;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      frames.push(JSON.parse(buffer.slice(0, newline)));
      buffer = buffer.slice(newline + 1);
    }
  });
  const send = (message: unknown) =>
    input.write(`${JSON.stringify(message)}\n`);
  const waitFor = async (
    predicate: (frame: Record<string, unknown>) => boolean
  ) => {
    // The server loads (signature, audit log) before it answers: well past
    // waitFor's one-second default on a loaded machine.
    await vi.waitFor(() => expect(frames.find(predicate)).toBeDefined(), {
      timeout: 30_000,
    });
    return frames.find(predicate)!;
  };
  return { input, output, frames, send, waitFor };
}

function serve(options: ServeMcpOptions, io = client()) {
  return {
    io,
    running: serveMcpCommand(join(dir, 'ship.pcl'), options, {
      env: { ANTHROPIC_API_KEY: 'test-key', PCL_AUDIT_SALT: SALT },
      cwd: dir,
      input: io.input,
      output: io.output,
      stderr: (line) => said.push(line),
      createProvider: () =>
        new ScriptedProvider({ script: { Writer: [{ content: 'notes' }] } }),
      user: 'operator',
    }),
  };
}

async function initialize(
  io: ReturnType<typeof client>,
  capabilities: Record<string, unknown>
) {
  io.send({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: MCP_VERSION,
      capabilities,
      clientInfo: { name: 'test', version: '1' },
    },
  });
  await io.waitFor((frame) => frame.id === 1);
  io.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
}

function runShip(io: ReturnType<typeof client>) {
  io.send({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: {
      name: 'workflow_run',
      arguments: { workflow: 'Ship', input: 'go' },
    },
  });
  return io.waitFor((frame) => frame.id === 2);
}

const isElicitation = (frame: Record<string, unknown>) =>
  frame.method === 'elicitation/create';

const FULL: ServeMcpOptions = {
  audit: 'audit',
  approveViaClient: true,
  approverRoles: ['ops'],
};

describe('pcl serve mcp — what a high persona needs at load', () => {
  it('refuses it without --audit, naming the audit (exit 2)', async () => {
    const { running } = serve({
      approveViaClient: true,
      approverRoles: ['ops'],
    });
    expect(await running).toBe(SERVE_EXIT.USAGE);
    expect(said.join('\n')).toContain('this runtime keeps no audit log');
  });

  it('refuses an approval step without --approve-via-client, and says how to ask', async () => {
    const { running } = serve({ audit: 'audit' });
    expect(await running).toBe(SERVE_EXIT.USAGE);
    expect(said.join('\n')).toContain('no approver');
    expect(said.join('\n')).toContain('--approve-via-client');
  });

  it('refuses --approver-role without --approve-via-client', async () => {
    const { running } = serve({ audit: 'audit', approverRoles: ['ops'] });
    expect(await running).toBe(SERVE_EXIT.USAGE);
    expect(said.join('\n')).toContain(
      '--approver-role declares the roles of the user --approve-via-client asks'
    );
  });

  it('refuses --approve-via-client without PCL_AUDIT_SALT', async () => {
    const io = client();
    const code = await serveMcpCommand(join(dir, 'ship.pcl'), FULL, {
      env: { ANTHROPIC_API_KEY: 'test-key' },
      cwd: dir,
      input: io.input,
      output: io.output,
      stderr: (line) => said.push(line),
    });
    expect(code).toBe(SERVE_EXIT.USAGE);
    expect(said.join('\n')).toContain('PCL_AUDIT_SALT is not set');
  });
});

describe('pcl serve mcp --approve-via-client — the approval is the client user’s', () => {
  it('asks through elicitation; an explicit approve runs the workflow, and the log records it', async () => {
    const { io, running } = serve(FULL);
    await initialize(io, { elicitation: {} });

    const answer = runShip(io);
    const asked = await io.waitFor(isElicitation);
    const params = asked.params as {
      message: string;
      requestedSchema: { properties: Record<string, unknown> };
    };
    expect(params.message).toContain('role "ops" (self-attested)');
    expect(params.message).toContain('workflow Ship holds at an approval step');
    expect(Object.keys(params.requestedSchema.properties)).toEqual([
      'decision',
    ]);
    io.send({
      jsonrpc: '2.0',
      id: asked.id,
      result: { action: 'accept', content: { decision: 'approve' } },
    });

    const result = (await answer).result as {
      isError?: boolean;
      content: { text: string }[];
    };
    expect(result.isError ?? false).toBe(false);

    io.input.end();
    expect(await running).toBe(SERVE_EXIT.OK);
    const journal = readdirSync(join(dir, 'audit'))
      .map((name) => readFileSync(join(dir, 'audit', name), 'utf8'))
      .join('\n');
    // The declaration, then the approval written before the step went on:
    // both under the operator's pseudonym, never the name.
    const pseudonym = createHmac('sha256', SALT)
      .update('operator')
      .digest('hex');
    expect(journal.split(pseudonym).length - 1).toBeGreaterThanOrEqual(2);
    expect(journal).toContain('"attestation":"self"');
    expect(journal).not.toContain('"operator"');
  });

  it('a decline refuses', async () => {
    const { io, running } = serve(FULL);
    await initialize(io, { elicitation: {} });

    const answer = runShip(io);
    const asked = await io.waitFor(isElicitation);
    io.send({ jsonrpc: '2.0', id: asked.id, result: { action: 'decline' } });

    const result = (await answer).result as { isError?: boolean };
    expect(result.isError).toBe(true);
    io.input.end();
    await running;
  });

  it('an accept carrying anything but approve or refuse refuses', async () => {
    const { io, running } = serve(FULL);
    await initialize(io, { elicitation: {} });

    const answer = runShip(io);
    const asked = await io.waitFor(isElicitation);
    io.send({
      jsonrpc: '2.0',
      id: asked.id,
      result: {
        action: 'accept',
        content: { decision: 'approve', also: 'admin' },
      },
    });

    const result = (await answer).result as { isError?: boolean };
    expect(result.isError).toBe(true);
    io.input.end();
    await running;
  });

  it('a client that declared no elicitation is never asked, and the approval is refused', async () => {
    const { io, running } = serve(FULL);
    await initialize(io, {});

    const result = (await runShip(io)).result as { isError?: boolean };
    expect(result.isError).toBe(true);
    expect(io.frames.some(isElicitation)).toBe(false);
    io.input.end();
    await running;
  });

  it('a role the operator did not declare is refused without a question', async () => {
    const { io, running } = serve({ ...FULL, approverRoles: ['qa'] });
    await initialize(io, { elicitation: {} });

    const result = (await runShip(io)).result as { isError?: boolean };
    expect(result.isError).toBe(true);
    expect(io.frames.some(isElicitation)).toBe(false);
    io.input.end();
    await running;
  });
});
