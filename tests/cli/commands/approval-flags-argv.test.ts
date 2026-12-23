/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — `--approver-role`, `--allow-agent-approval`, `--verifiers`
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The runtime semantics of these three flags are covered elsewhere:
 * `tests/runtime/approval-decider.test.ts` (agent deciders),
 * `tests/cli/utils/terminal-approver.test.ts` (`pcl run`'s terminal approver),
 * `tests/cli/commands/session.test.ts` and `tests/cli/session.test.ts`
 * (`pcl cmd` / `pcl repl`), and `tests/cli/commands/serve-mcp-approvals.test.ts`
 * (`pcl serve mcp`). None of those exercise the command line itself — the
 * mapping from the literal argv strings to `RunOptions`/`ServeOptions` that
 * `src/cli/surface.ts`'s `parseArgv` performs for each command that declares
 * these options (`run`, `cmd`, `repl`, `serve mcp`). This file holds that gap,
 * the same way `tests/cli/commands/provider-name.test.ts` holds it for
 * `--provider-name`.
 */

import { parseArgv } from '../../../src/cli/surface';

describe('the command line — --verifiers', () => {
  it.each([
    ['run', 'f.pcl'],
    ['cmd', '/persona status'],
    ['repl', 'f.pcl'],
    ['serve', 'mcp', 'f.pcl'],
    ['serve', 'http'],
  ])(
    'pcl %s takes --verifiers, repeatable, every value kept in order',
    (...head) => {
      const parsed = parseArgv([
        ...head,
        '--verifiers',
        'sandbox=builtin:timeout=5s',
        '--verifiers',
        './verifiers.json',
      ]);

      expect(parsed.kind).toBe('command');
      if (parsed.kind !== 'command') return;
      expect(parsed.options.verifiers).toEqual([
        'sandbox=builtin:timeout=5s',
        './verifiers.json',
      ]);
    }
  );

  it('is refused by a command that never attaches a verifier', () => {
    const parsed = parseArgv(['check', 'f.pcl', '--verifiers', 'a=builtin']);
    expect(parsed.kind).toBe('error');
  });
});

describe('the command line — --approver-role', () => {
  it.each([
    ['run', 'f.pcl'],
    ['cmd', '/persona status'],
    ['repl', 'f.pcl'],
    ['serve', 'mcp', 'f.pcl'],
  ])(
    'pcl %s takes --approver-role, repeatable, every value kept in order',
    (...head) => {
      const parsed = parseArgv([
        ...head,
        '--approver-role',
        'release-manager',
        '--approver-role',
        'ops',
      ]);

      expect(parsed.kind).toBe('command');
      if (parsed.kind !== 'command') return;
      expect(parsed.options.approverRoles).toEqual(['release-manager', 'ops']);
    }
  );

  it('is refused by a command that never asks for an approver role (serve http)', () => {
    const parsed = parseArgv(['serve', 'http', '--approver-role', 'ops']);
    expect(parsed.kind).toBe('error');
  });
});

describe('the command line — --allow-agent-approval', () => {
  it.each([
    ['run', 'f.pcl'],
    ['cmd', '/persona status'],
    ['repl', 'f.pcl'],
    ['serve', 'mcp', 'f.pcl'],
  ])('pcl %s takes --allow-agent-approval as a bare flag', (...head) => {
    const parsed = parseArgv([...head, '--allow-agent-approval']);

    expect(parsed.kind).toBe('command');
    if (parsed.kind !== 'command') return;
    expect(parsed.options.allowAgentApproval).toBe(true);
  });

  it('absent, leaves allowAgentApproval unset rather than false', () => {
    const parsed = parseArgv(['run', 'f.pcl']);
    expect(parsed.kind).toBe('command');
    if (parsed.kind !== 'command') return;
    expect(parsed.options.allowAgentApproval).toBeUndefined();
  });

  it('is refused by a command that never attaches an agent(P) decider (serve http)', () => {
    const parsed = parseArgv(['serve', 'http', '--allow-agent-approval']);
    expect(parsed.kind).toBe('error');
  });

  it('a value after the bare flag is read as the next option, not consumed by it', () => {
    const parsed = parseArgv([
      'run',
      'f.pcl',
      '--allow-agent-approval',
      '--approver-role',
      'ops',
    ]);

    expect(parsed.kind).toBe('command');
    if (parsed.kind !== 'command') return;
    expect(parsed.options.allowAgentApproval).toBe(true);
    expect(parsed.options.approverRoles).toEqual(['ops']);
  });
});
