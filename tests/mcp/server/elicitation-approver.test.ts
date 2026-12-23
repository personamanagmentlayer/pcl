/**
 * The elicitation approver — what `pcl serve mcp --approve-via-client`
 * installs, and what a library host serving `PclServer` (stdio or streamable
 * HTTP) imports from `@pcl/sdk/mcp`: an approval put to the MCP client's user
 * through `elicitation/create`, under the self-attested approver's rules. Only `accept` with exactly `{ decision: "approve" }`
 * approves; every other answer refuses or throws, and a client that cannot
 * elicit is never asked.
 */

import { createHmac } from 'node:crypto';

// Through the public entry (`@pcl/sdk/mcp`): what a library host imports.
import { elicitationApprover, type ElicitingServer } from '../../../src/mcp';
import type { ApprovalRequest } from '../../../src/runtime/approval';

const SALT = 's'.repeat(32);

const REQUEST: ApprovalRequest = {
  id: 'r1',
  persona: 'Deployer',
  workflow: null,
  kind: 'capability',
  target: 'Deploy',
  decider: 'human',
  role: 'ops',
  agent: null,
  withinMs: 60_000,
  reason: null,
  subject: { target: 'prod\u001b[2J' },
  subjectDigest: 'd'.repeat(64),
  requestedAt: new Date(0),
};

function fakeServer(
  answer: unknown,
  overrides: Partial<ElicitingServer> = {}
): ElicitingServer & { asked: Record<string, unknown>[] } {
  const asked: Record<string, unknown>[] = [];
  return {
    asked,
    protocolVersion: '2025-06-18',
    clientDeclares: (capability) => capability === 'elicitation',
    requestClient: async (_method, params) => {
      asked.push({ ...params });
      return answer;
    },
    ...overrides,
  };
}

function approverFor(server: ElicitingServer | null, roles = ['ops']) {
  const built = elicitationApprover({
    roles,
    salt: SALT,
    user: 'alice',
    server: () => server,
  });
  if ('unavailable' in built) throw new Error(built.unavailable);
  return built.approver;
}

const decide = (server: ElicitingServer | null, request = REQUEST) =>
  approverFor(server).decide(request, new AbortController().signal);

describe('elicitationApprover', () => {
  it('approves on accept + approve, self-attested, under the pseudonym', async () => {
    const server = fakeServer({
      action: 'accept',
      content: { decision: 'approve' },
    });
    expect(await decide(server)).toEqual({
      verdict: 'approved',
      decider: 'human',
      role: 'ops',
      approver: createHmac('sha256', SALT).update('alice').digest('hex'),
      attestation: 'self',
    });
    const message = server.asked[0]!.message as string;
    expect(message).toContain('Deployer wants to invoke capability Deploy');
    // A terminal escape in an argument is neutralised before the user sees it.
    expect(message).not.toContain('\u001b');
  });

  it.each([
    [{ action: 'accept', content: { decision: 'refuse' } }],
    [{ action: 'decline' }],
    [{ action: 'cancel' }],
  ])('refuses on %j', async (answer) => {
    expect((await decide(fakeServer(answer))).verdict).toBe('refused');
  });

  it.each([
    ['not an object', 'yes'],
    ['an unknown action', { action: 'approve' }],
    ['accept without content', { action: 'accept' }],
    [
      'an extra field',
      { action: 'accept', content: { decision: 'approve', role: 'admin' } },
    ],
    ['another value', { action: 'accept', content: { decision: 'yes' } }],
  ])('throws — so the runtime refuses — on %s', async (_label, answer) => {
    await expect(decide(fakeServer(answer))).rejects.toThrow();
  });

  it('never asks a client that did not declare elicitation, or speaks 2024-11-05', async () => {
    for (const overrides of [
      { clientDeclares: () => false },
      { protocolVersion: '2024-11-05' },
    ]) {
      const server = fakeServer(
        { action: 'accept', content: { decision: 'approve' } },
        overrides
      );
      await expect(decide(server)).rejects.toThrow(
        'did not declare elicitation'
      );
      expect(server.asked).toEqual([]);
    }
  });

  it('never asks for a role the operator did not declare', async () => {
    const server = fakeServer({
      action: 'accept',
      content: { decision: 'approve' },
    });
    await expect(
      approverFor(server, ['qa']).decide(REQUEST, new AbortController().signal)
    ).rejects.toThrow('needs role "ops"');
    expect(server.asked).toEqual([]);
  });

  it('refuses before the server exists', async () => {
    await expect(decide(null)).rejects.toThrow('not running');
  });

  it('is unavailable without the salt, named as the host names it', () => {
    const without = {
      roles: [],
      salt: undefined,
      user: 'a',
      server: () => null,
    };
    expect(elicitationApprover(without)).toEqual({
      unavailable: expect.stringContaining('salt is not set'),
    });
    expect(
      elicitationApprover({ ...without, saltName: 'PCL_AUDIT_SALT' })
    ).toEqual({
      unavailable: expect.stringContaining('PCL_AUDIT_SALT is not set'),
    });
  });

  it('a library host is told how to declare a role, the CLI names its option', async () => {
    const server = fakeServer({
      action: 'accept',
      content: { decision: 'approve' },
    });
    const build = (roleOption?: string) => {
      const built = elicitationApprover({
        roles: ['qa'],
        salt: SALT,
        user: 'alice',
        server: () => server,
        ...(roleOption !== undefined ? { roleOption } : {}),
      });
      if ('unavailable' in built) throw new Error(built.unavailable);
      return built.approver;
    };
    await expect(
      build().decide(REQUEST, new AbortController().signal)
    ).rejects.toThrow('(declare it in roles)');
    await expect(
      build('--approver-role').decide(REQUEST, new AbortController().signal)
    ).rejects.toThrow('(pcl … --approver-role ops)');
  });
});
