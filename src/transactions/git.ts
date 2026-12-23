/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Git Transactions
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Isolates changes produced by personas in a dedicated branch and worktree,
 * verifies them with the host's verifiers, and integrates them into the base
 * branch only when every gate passes (ADR-003 D6).
 *
 * Guarantees:
 * - The user's working copy and index are never modified.
 * - Integration is a fast-forward performed by an atomic compare-and-swap of
 *   the base branch reference: if the base moved meanwhile, nothing changes.
 * - Integration is refused while the base branch is checked out in a worktree
 *   (updating its reference would desynchronize that checkout); the verified
 *   branch is then kept for a manual merge.
 * - Failure or exception removes the worktree and the branch.
 * - Repository hooks never run for transaction commits: the worktree content
 *   is produced by models and could redirect `core.hooksPath`.
 * - `git` runs through `execFile`, without a shell; names are validated with
 *   `git check-ref-format`.
 *
 * Not covered: effects outside the repository (API calls, messages sent)
 * cannot be rolled back.
 *
 * @module @pcl/transactions/git
 */

import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  type GateOutcome,
  runVerifier,
  type VerifierRegistry,
} from '../runtime/gates';

export class GitTransactionError extends Error {}

export interface GitTransactionOptions {
  /** Top-level directory of the repository. */
  readonly repository: string;
  /** Branch the changes are integrated into. */
  readonly baseBranch: string;
  /** Short label: lowercase letters, digits and dashes (1-48 characters). */
  readonly name: string;
  /** Directory under which worktrees are created. Default: OS temp dir. */
  readonly worktreeRoot?: string;
  /** Git executable. Default: git. */
  readonly git?: string;
  /** Commit identity; the repository configuration is used when absent. */
  readonly identity?: { readonly name: string; readonly email: string };
  /** Timeout of each git command. Default: 60 000 ms. */
  readonly commandTimeoutMs?: number;
}

export type GitTransactionState =
  | 'open'
  | 'committed'
  | 'verified'
  | 'integrated'
  | 'pending-merge'
  | 'rolled-back';

export type IntegrationResult =
  | { readonly status: 'integrated'; readonly commit: string }
  | {
      readonly status: 'pending-merge';
      readonly commit: string;
      readonly branch: string;
      readonly reason: string;
    };

const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;

interface GitRunner {
  (
    args: readonly string[],
    options?: { cwd?: string; allowFailure?: boolean }
  ): Promise<{
    stdout: string;
    stderr: string;
    code: number;
  }>;
}

function createGitRunner(binary: string, timeoutMs: number): GitRunner {
  return (args, options = {}) =>
    new Promise((resolveRun, reject) => {
      execFile(
        binary,
        [...args],
        {
          cwd: options.cwd,
          timeout: timeoutMs,
          maxBuffer: 16 * 1024 * 1024,
          windowsHide: true,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
        },
        (error, stdout, stderr) => {
          const code =
            error && typeof (error as { code?: unknown }).code === 'number'
              ? (error as { code: number }).code
              : error
                ? -1
                : 0;
          if (error && !options.allowFailure) {
            reject(
              new GitTransactionError(
                `git ${args[0]} failed (${code}): ${String(stderr).trim() || error.message}`
              )
            );
            return;
          }
          resolveRun({ stdout: String(stdout), stderr: String(stderr), code });
        }
      );
    });
}

export class GitTransaction {
  private stateValue: GitTransactionState = 'open';
  private verifiedCommit: string | null = null;
  private committedHead: string | null = null;

  private constructor(
    readonly repository: string,
    readonly baseBranch: string,
    readonly baseCommit: string,
    readonly branch: string,
    readonly worktreePath: string,
    private readonly hooksDir: string,
    private readonly identity: GitTransactionOptions['identity'],
    private readonly git: GitRunner
  ) {}

  get state(): GitTransactionState {
    return this.stateValue;
  }

  /** Creates the transaction branch and worktree from the base branch head. */
  static async begin(options: GitTransactionOptions): Promise<GitTransaction> {
    if (!NAME_PATTERN.test(options.name)) {
      throw new GitTransactionError(
        `Invalid transaction name "${options.name}": use 1-48 lowercase letters, digits and dashes`
      );
    }
    const git = createGitRunner(
      options.git ?? 'git',
      options.commandTimeoutMs ?? 60_000
    );

    const repository = await realpath(options.repository);
    const topLevel = (
      await git(['rev-parse', '--show-toplevel'], { cwd: repository })
    ).stdout.trim();
    if (!samePath(await realpath(topLevel), repository)) {
      throw new GitTransactionError(
        `${options.repository} is not the top-level directory of its repository`
      );
    }

    const base = await checkBranchName(git, repository, options.baseBranch);
    const baseCommit = (
      await git(
        [
          'rev-parse',
          '--verify',
          '--end-of-options',
          `refs/heads/${base}^{commit}`,
        ],
        {
          cwd: repository,
        }
      )
    ).stdout.trim();

    const suffix = randomBytes(4).toString('hex');
    const branch = await checkBranchName(
      git,
      repository,
      `pcl/tx/${options.name}-${suffix}`
    );

    const root = resolve(
      options.worktreeRoot ?? join(tmpdir(), 'pcl-transactions')
    );
    await mkdir(root, { recursive: true });
    const hooksDir = await mkdtemp(join(root, '.no-hooks-'));
    const worktreePath = join(root, `${options.name}-${suffix}`);

    try {
      await git(['worktree', 'add', '-b', branch, worktreePath, baseCommit], {
        cwd: repository,
      });
    } catch (error) {
      await rm(hooksDir, { recursive: true, force: true });
      throw error;
    }

    return new GitTransaction(
      repository,
      base,
      baseCommit,
      branch,
      await realpath(worktreePath),
      hooksDir,
      options.identity,
      git
    );
  }

  /** Commits every change of the worktree. Returns null when nothing changed. */
  async commit(message: string): Promise<string | null> {
    this.expectState('open', 'commit');
    if (message.trim() === '') {
      throw new GitTransactionError('Commit message must not be empty');
    }

    const cwd = this.worktreePath;
    await this.git([...this.safeConfig(), 'add', '--all'], { cwd });
    const staged = await this.git(['diff', '--cached', '--quiet'], {
      cwd,
      allowFailure: true,
    });
    if (staged.code === 0) {
      return null;
    }

    await this.git(
      [...this.safeConfig(), 'commit', '--no-verify', '-m', message],
      { cwd }
    );
    this.committedHead = await this.head();
    this.stateValue = 'committed';
    return this.committedHead;
  }

  /**
   * Runs the given verifiers on the worktree; all must pass. Verifiers must
   * not modify the worktree: any change after verification fails closed.
   */
  async verify(
    verifiers: VerifierRegistry,
    verifierIds: readonly string[],
    signal: AbortSignal = new AbortController().signal
  ): Promise<GateOutcome[]> {
    this.expectState('committed', 'verify');
    if (verifierIds.length === 0) {
      throw new GitTransactionError(
        'At least one verifier is required to verify a transaction'
      );
    }

    const head = await this.head();
    const subject = (
      await this.git(['diff', '--stat', this.baseCommit, head], {
        cwd: this.worktreePath,
      })
    ).stdout;

    const outcomes: GateOutcome[] = [];
    for (const id of verifierIds) {
      const verifier = verifiers.get(id);
      if (!verifier) {
        throw new GitTransactionError(`Verifier "${id}" is not registered`);
      }
      const outcome = await runVerifier(
        verifier,
        {
          workflow: 'git-transaction',
          runId: this.branch,
          stepId: `${this.branch}:${id}`,
          gate: id,
          verifier: id,
          subject,
          workspace: this.worktreePath,
        },
        signal
      );
      outcomes.push(outcome);
      if (outcome.status !== 'pass') return outcomes;
    }

    const status = await this.git(['status', '--porcelain'], {
      cwd: this.worktreePath,
    });
    if (status.stdout.trim() !== '' || (await this.head()) !== head) {
      throw new GitTransactionError('The worktree changed during verification');
    }

    this.verifiedCommit = head;
    this.stateValue = 'verified';
    return outcomes;
  }

  /** Fast-forwards the base branch to the verified commit. */
  async integrate(): Promise<IntegrationResult> {
    this.expectState('verified', 'integrate');
    const head = await this.head();
    if (head !== this.verifiedCommit) {
      throw new GitTransactionError(
        'The transaction changed after verification'
      );
    }

    const worktrees = (
      await this.git(['worktree', 'list', '--porcelain'], {
        cwd: this.repository,
      })
    ).stdout;
    const checkedOut = parseCheckedOutBranch(worktrees, this.baseBranch);
    if (checkedOut) {
      await this.removeWorktree();
      this.stateValue = 'pending-merge';
      return {
        status: 'pending-merge',
        commit: head,
        branch: this.branch,
        reason: `base branch "${this.baseBranch}" is checked out in ${checkedOut}; merge ${this.branch} manually`,
      };
    }

    const ancestor = await this.git(
      ['merge-base', '--is-ancestor', this.baseCommit, head],
      { cwd: this.repository, allowFailure: true }
    );
    if (ancestor.code !== 0) {
      throw new GitTransactionError(
        'The transaction is not a fast-forward of the base commit'
      );
    }

    // Atomic: fails if the base branch no longer points at baseCommit.
    await this.git(
      [
        'update-ref',
        '-m',
        `pcl transaction ${this.branch}`,
        `refs/heads/${this.baseBranch}`,
        head,
        this.baseCommit,
      ],
      { cwd: this.repository }
    );

    await this.removeWorktree();
    await this.git(['branch', '-D', this.branch], {
      cwd: this.repository,
      allowFailure: true,
    });
    this.stateValue = 'integrated';
    return { status: 'integrated', commit: head };
  }

  /** Discards the worktree and the branch. Safe to call more than once. */
  async rollback(): Promise<void> {
    if (this.stateValue === 'integrated' || this.stateValue === 'rolled-back') {
      return;
    }
    await this.removeWorktree();
    if (this.stateValue !== 'pending-merge') {
      await this.git(['branch', '-D', this.branch], {
        cwd: this.repository,
        allowFailure: true,
      });
    }
    this.stateValue = 'rolled-back';
  }

  private async removeWorktree(): Promise<void> {
    await this.git(['worktree', 'remove', '--force', this.worktreePath], {
      cwd: this.repository,
      allowFailure: true,
    });
    await this.git(['worktree', 'prune'], {
      cwd: this.repository,
      allowFailure: true,
    });
    await rm(this.worktreePath, { recursive: true, force: true });
    await rm(this.hooksDir, { recursive: true, force: true });
  }

  private async head(): Promise<string> {
    return (
      await this.git(['rev-parse', 'HEAD'], { cwd: this.worktreePath })
    ).stdout.trim();
  }

  private safeConfig(): string[] {
    const config = ['-c', `core.hooksPath=${this.hooksDir}`];
    if (this.identity) {
      config.push(
        '-c',
        `user.name=${this.identity.name}`,
        '-c',
        `user.email=${this.identity.email}`
      );
    }
    return config;
  }

  private expectState(expected: GitTransactionState, action: string): void {
    if (this.stateValue !== expected) {
      throw new GitTransactionError(
        `Cannot ${action} a transaction in state "${this.stateValue}" (expected "${expected}")`
      );
    }
  }
}

export interface TransactionRunOptions extends GitTransactionOptions {
  readonly verifiers: VerifierRegistry;
  /** Verifier ids that must all pass before integration. */
  readonly gates: readonly string[];
  readonly commitMessage: string;
  readonly signal?: AbortSignal;
}

export interface TransactionOutcome<T> {
  readonly status: 'integrated' | 'pending-merge' | 'rolled-back';
  readonly result: T;
  readonly branch: string;
  readonly commit: string | null;
  readonly gates: readonly GateOutcome[];
  readonly reason?: string;
}

/**
 * Runs `work` in a transaction worktree, then commits, verifies and
 * integrates. Any failure rolls the transaction back; exceptions propagate
 * after rollback.
 */
export async function runInGitTransaction<T>(
  options: TransactionRunOptions,
  work: (worktreePath: string, transaction: GitTransaction) => Promise<T>
): Promise<TransactionOutcome<T>> {
  if (options.gates.length === 0) {
    throw new GitTransactionError(
      'A transaction requires at least one gate: integrating unverified changes is not allowed'
    );
  }

  const transaction = await GitTransaction.begin(options);
  try {
    const result = await work(transaction.worktreePath, transaction);

    const commit = await transaction.commit(options.commitMessage);
    if (commit === null) {
      await transaction.rollback();
      return {
        status: 'rolled-back',
        result,
        branch: transaction.branch,
        commit: null,
        gates: [],
        reason: 'no changes',
      };
    }

    const gates = await transaction.verify(
      options.verifiers,
      options.gates,
      options.signal
    );
    const failed = gates.find((gate) => gate.status !== 'pass');
    if (failed || gates.length !== options.gates.length) {
      await transaction.rollback();
      return {
        status: 'rolled-back',
        result,
        branch: transaction.branch,
        commit,
        gates,
        reason: failed
          ? `gate "${failed.gate}" ${failed.status}`
          : 'verification incomplete',
      };
    }

    const integration = await transaction.integrate();
    return integration.status === 'integrated'
      ? {
          status: 'integrated',
          result,
          branch: transaction.branch,
          commit: integration.commit,
          gates,
        }
      : {
          status: 'pending-merge',
          result,
          branch: integration.branch,
          commit: integration.commit,
          gates,
          reason: integration.reason,
        };
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

async function checkBranchName(
  git: GitRunner,
  cwd: string,
  name: string
): Promise<string> {
  if (name.startsWith('-')) {
    throw new GitTransactionError(`Invalid branch name "${name}"`);
  }
  const result = await git(['check-ref-format', '--branch', name], {
    cwd,
    allowFailure: true,
  });
  if (result.code !== 0) {
    throw new GitTransactionError(`Invalid branch name "${name}"`);
  }
  return result.stdout.trim();
}

/** Path of the worktree that has `branch` checked out, or null. */
export function parseCheckedOutBranch(
  porcelain: string,
  branch: string
): string | null {
  let currentPath: string | null = null;
  for (const line of porcelain.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) {
      currentPath = line.slice('worktree '.length);
    } else if (line === `branch refs/heads/${branch}`) {
      return currentPath ?? '(unknown worktree)';
    }
  }
  return null;
}

function samePath(a: string, b: string): boolean {
  const normalize = (p: string) => {
    const resolved = resolve(p);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  return normalize(a) === normalize(b);
}
