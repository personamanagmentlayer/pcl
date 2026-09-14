/**
 * Git transactions on real temporary repositories.
 */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VerifierRegistry, type Verifier } from '../../src/runtime/gates';
import {
  GitTransaction,
  GitTransactionError,
  parseCheckedOutBranch,
  runInGitTransaction,
} from '../../src/transactions';

// Every test creates a repository and runs several git processes: allow for
// slow process creation (Windows, antivirus scanning of new files).
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
  }).trim();

const identity = { name: 'PCL Test', email: 'pcl-test@example.invalid' };

describe('Git transactions', () => {
  let root: string;
  let repo: string;
  let worktreeRoot: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'pcl-git-'));
    repo = join(root, 'repo');
    worktreeRoot = join(root, 'worktrees');
    execFileSync('git', ['init', '-b', 'main', repo], { windowsHide: true });
    git(repo, 'config', 'user.name', identity.name);
    git(repo, 'config', 'user.email', identity.email);
    await writeFile(join(repo, 'app.txt'), 'v1\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-m', 'init');
    // The user's checkout sits on another branch, so main can be updated.
    git(repo, 'checkout', '-b', 'user-work');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const registry = (status: 'pass' | 'fail', seen: string[] = []) => {
    const verifier: Verifier = {
      id: 'repo.check',
      async run(context) {
        seen.push(context.workspace ?? '');
        return { status, summary: status };
      },
    };
    return new VerifierRegistry([verifier]);
  };

  const options = (overrides: Record<string, unknown> = {}) => ({
    repository: repo,
    baseBranch: 'main',
    name: 'agent-change',
    worktreeRoot,
    identity,
    commitMessage: 'agent: update app',
    gates: ['repo.check'],
    verifiers: registry('pass'),
    ...overrides,
  });

  it('integrates verified changes by fast-forward without touching the user checkout', async () => {
    const before = git(repo, 'rev-parse', 'main');
    const seen: string[] = [];

    const outcome = await runInGitTransaction(
      options({ verifiers: registry('pass', seen) }),
      async (worktree) => writeFile(join(worktree, 'app.txt'), 'v2\n')
    );

    expect(outcome.status).toBe('integrated');
    expect(git(repo, 'rev-parse', 'main')).toBe(outcome.commit);
    expect(git(repo, 'merge-base', '--is-ancestor', before, 'main')).toBe('');
    expect(git(repo, 'show', 'main:app.txt')).toBe('v2');
    // The user's branch and working copy are untouched.
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('user-work');
    expect(await readFile(join(repo, 'app.txt'), 'utf8')).toBe('v1\n');
    expect(git(repo, 'status', '--porcelain')).toBe('');
    // Verifiers ran in the transaction worktree, which is gone afterwards.
    expect(seen).toHaveLength(1);
    expect(existsSync(seen[0])).toBe(false);
    expect(git(repo, 'branch', '--list', 'pcl/tx/*')).toBe('');
  });

  it('rolls back when a gate fails', async () => {
    const before = git(repo, 'rev-parse', 'main');
    const outcome = await runInGitTransaction(
      options({ verifiers: registry('fail') }),
      async (worktree) => writeFile(join(worktree, 'app.txt'), 'broken\n')
    );

    expect(outcome.status).toBe('rolled-back');
    expect(outcome.reason).toBe('gate "repo.check" fail');
    expect(git(repo, 'rev-parse', 'main')).toBe(before);
    expect(git(repo, 'branch', '--list', 'pcl/tx/*')).toBe('');
    expect(git(repo, 'worktree', 'list')).not.toContain('agent-change');
  });

  it('rolls back and rethrows when the work fails', async () => {
    await expect(
      runInGitTransaction(options(), async () => {
        throw new Error('agent crashed');
      })
    ).rejects.toThrow('agent crashed');
    expect(git(repo, 'branch', '--list', 'pcl/tx/*')).toBe('');
  });

  it('rolls back when nothing changed', async () => {
    const outcome = await runInGitTransaction(options(), async () => undefined);
    expect(outcome).toMatchObject({
      status: 'rolled-back',
      reason: 'no changes',
      commit: null,
    });
  });

  it('keeps the branch for a manual merge when the base branch is checked out', async () => {
    git(repo, 'checkout', 'main');
    const before = git(repo, 'rev-parse', 'main');

    const outcome = await runInGitTransaction(options(), async (worktree) =>
      writeFile(join(worktree, 'app.txt'), 'v2\n')
    );

    expect(outcome.status).toBe('pending-merge');
    expect(outcome.reason).toContain('checked out');
    expect(git(repo, 'rev-parse', 'main')).toBe(before);
    expect(git(repo, 'rev-parse', outcome.branch)).toBe(outcome.commit);
  });

  it('refuses to integrate when the base branch moved (compare-and-swap)', async () => {
    const tx = await GitTransaction.begin(options());
    await writeFile(join(tx.worktreePath, 'app.txt'), 'v2\n');
    await tx.commit('agent change');
    await tx.verify(registry('pass'), ['repo.check']);

    // Someone else updates main meanwhile.
    git(repo, 'branch', '-f', 'main', 'user-work');
    await writeFile(join(repo, 'other.txt'), 'x');
    git(repo, 'add', '.');
    git(repo, 'commit', '-m', 'concurrent');
    git(repo, 'branch', '-f', 'main', 'HEAD');
    const moved = git(repo, 'rev-parse', 'main');

    await expect(tx.integrate()).rejects.toThrow(GitTransactionError);
    expect(git(repo, 'rev-parse', 'main')).toBe(moved);
    await tx.rollback();
  });

  it('does not run repository hooks for transaction commits', async () => {
    const hooks = join(root, 'hooks');
    await rm(hooks, { recursive: true, force: true });
    execFileSync('git', ['-C', repo, 'config', 'core.hooksPath', hooks], {
      windowsHide: true,
    });
    await writeFile(join(root, 'marker-target'), '');
    const marker = join(root, 'hook-ran');
    const { mkdir } = await import('node:fs/promises');
    await mkdir(hooks, { recursive: true });
    await writeFile(
      join(hooks, 'pre-commit'),
      `#!/bin/sh\necho ran > "${marker.replace(/\\/g, '/')}"\n`,
      { mode: 0o755 }
    );

    const tx = await GitTransaction.begin(options());
    await writeFile(join(tx.worktreePath, 'app.txt'), 'v2\n');
    await tx.commit('agent change');
    expect(existsSync(marker)).toBe(false);
    await tx.rollback();
  });

  it('enforces the transaction lifecycle', async () => {
    const tx = await GitTransaction.begin(options());
    await expect(tx.integrate()).rejects.toThrow(/state "open"/);
    await expect(tx.verify(registry('pass'), ['repo.check'])).rejects.toThrow(
      /state "open"/
    );
    await tx.rollback();
    await tx.rollback(); // idempotent
    expect(tx.state).toBe('rolled-back');
  });

  it.each(['Bad Name', '-rf', '../escape', 'a'.repeat(49)])(
    'rejects the name %s',
    async (name) => {
      await expect(GitTransaction.begin(options({ name }))).rejects.toThrow(
        GitTransactionError
      );
    }
  );

  it('rejects an invalid base branch', async () => {
    await expect(
      GitTransaction.begin(options({ baseBranch: '--upload-pack=evil' }))
    ).rejects.toThrow(GitTransactionError);
    await expect(
      GitTransaction.begin(options({ baseBranch: 'does-not-exist' }))
    ).rejects.toThrow();
  });

  it('requires at least one gate', async () => {
    await expect(
      runInGitTransaction(options({ gates: [] }), async () => undefined)
    ).rejects.toThrow(/at least one gate/);
  });

  it('parses worktree listings', () => {
    const porcelain = [
      'worktree /repo',
      'HEAD abc',
      'branch refs/heads/main',
      '',
      'worktree /tmp/wt',
      'HEAD def',
      'branch refs/heads/feature',
    ].join('\n');
    expect(parseCheckedOutBranch(porcelain, 'main')).toBe('/repo');
    expect(parseCheckedOutBranch(porcelain, 'feature')).toBe('/tmp/wt');
    expect(parseCheckedOutBranch(porcelain, 'other')).toBeNull();
  });
});
