/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the CLI is the host that gives workflow checkpoints a place (ADR-055)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `RuntimeConfig.checkpoints` is **off by default**: the library never chooses
 * a directory, a key or a retention on its own (ADR-055 D1, the `memory {
 * store: disk(…) }` pattern of `session-stores.ts`). When the host is
 * `pcl run` or `pcl session`, this is the opt-in:
 *
 *   - the directory is `<project>/.pcl/checkpoints`, confined to the project
 *     by real path — exactly where `.pcl/memory` and `.pcl/knowledge` live;
 *   - the key is `PCL_CHECKPOINT_KEY` (32 bytes, base64), read here and
 *     nowhere else, consistently with `PCL_MEMORY_KEY` and `PCL_AUDIT_SALT`.
 *     Unlike those two, an absent key does not refuse or fall back to
 *     plaintext: a checkpoint is a resumability *convenience*, never a
 *     required store, so a random 32-byte key is generated for this process
 *     and a warning says, in the clearest terms, that this run's checkpoints
 *     will not be legible to any later process — including a later `pcl run`
 *     invoked to resume them. A key that **is** given but malformed is still
 *     a hard error: a value the operator typed is never silently replaced.
 *   - the retention defaults to 24 hours (`--checkpoint-retention`), the
 *     window after which a checkpoint is erased when the store next opens.
 *
 * Unlike memory and share, which open only when a loaded persona declares
 * them, a checkpoint store is opened only when the operator asks for it
 * (`--checkpoints` or `--resume <runId>`) — never merely because `.pcl/`
 * exists. A workflow checkpoint records the run's full input and every
 * step's output (ADR-055 D1): turning that recording on because a directory
 * happens to be present would persist potentially sensitive request and
 * response content to disk with no explicit instruction to do so, which is
 * the opposite of the data-minimisation default this project holds
 * everywhere else. The flag is the consent.
 *
 * @module @pcl/cli/utils/checkpoint-store
 */

import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { findProjectRoot } from '../config/project-root';
import { DirectoryCheckpointStore, type CheckpointStore } from '../../runtime';

/** `PCL_CHECKPOINT_KEY` (ADR-055), read here and nowhere else. */
export const CHECKPOINT_KEY_ENV = 'PCL_CHECKPOINT_KEY';

/** 24 hours, in milliseconds — the retention `--checkpoint-retention` overrides. */
export const DEFAULT_CHECKPOINT_RETENTION_MS = 24 * 60 * 60 * 1000;

/**
 * `PCL_CHECKPOINT_KEY` decoded, or null when it is absent or blank. Throws
 * when it is set but not 32 bytes of base64 — a value the operator wrote is
 * never silently discarded.
 */
function checkpointKeyFrom(text: string | undefined): Buffer | null {
  if (text === undefined || text.trim() === '') return null;
  const key = Buffer.from(text.trim(), 'base64');
  if (key.length !== 32) {
    throw new Error(
      `${CHECKPOINT_KEY_ENV} must be 32 bytes, base64-encoded (got ${key.length} bytes)`
    );
  }
  return key;
}

export interface OpenCheckpointStoreOptions {
  /** Where to look for the project from (the file being run's directory). */
  readonly from: string;
  readonly env: NodeJS.ProcessEnv;
  /** Whether the operator asked for checkpoints at all (`--checkpoints` or `--resume`). */
  readonly enabled: boolean;
  /** `--checkpoint-retention`'s raw text, parsed by the caller (`<n>ms|s|m|h`). */
  readonly retainMs?: number;
  /** Where a key-generation warning is printed. Never called when `enabled` is false. */
  readonly warn: (line: string) => void;
}

/**
 * Opens `<project>/.pcl/checkpoints` when `enabled`, or does nothing — no
 * directory created, no key read — when it is not.
 */
export function openCheckpointStore(
  options: OpenCheckpointStoreOptions
): { readonly store?: CheckpointStore } | { readonly error: string } {
  if (!options.enabled) return {};

  const root = findProjectRoot(options.from);
  if (root === null) {
    return {
      error:
        'checkpoints need a PCL project (a pcl.json or a .pcl/ directory) to write ' +
        'under <project>/.pcl/checkpoints: none was found from ' +
        options.from,
    };
  }

  let key: Buffer | null;
  try {
    key = checkpointKeyFrom(options.env[CHECKPOINT_KEY_ENV]);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  if (key === null) {
    key = randomBytes(32);
    options.warn(
      `warning: ${CHECKPOINT_KEY_ENV} is not set — this run's checkpoints are encrypted with a ` +
        'key generated for this process and held only in its memory, never written to disk. A ' +
        'later process (a later "pcl run --resume" included) has no way to decrypt what this one ' +
        'wrote and will refuse to read it as a wrong-key error, not resume the run. Set ' +
        'PCL_CHECKPOINT_KEY (32 bytes, base64) before this run to make its checkpoints resumable ' +
        'by a later process.'
    );
  }

  try {
    return {
      store: new DirectoryCheckpointStore({
        directory: join(root, '.pcl', 'checkpoints'),
        root,
        key,
        retainMs: options.retainMs ?? DEFAULT_CHECKPOINT_RETENTION_MS,
      }),
    };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
