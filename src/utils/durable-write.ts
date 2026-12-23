/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — writing a file so it survives a power cut, with or without Node's
 * permission model
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The audit log, workflow checkpoints and the json-file registry acknowledge a
 * write only once it is on disk. They used `fsync`, which Node's permission
 * model disables outright ("fsync API is disabled when Permission Model is
 * enabled", measured on Node 22.23.3, 24.21.0 and 26.8.1) — and the engine a
 * Python host runs is always under `--permission` (ADR-073 P15). So:
 *
 * - without the permission model, the file is written then `fsync`ed, as before;
 * - under it, the file is opened `O_SYNC`: each write returns once it is on disk
 *   (write-through on Windows). Node defines `O_SYNC` on Windows only from 26;
 *   where it is missing, the flag string `'as'` silently means `'a'`, so the
 *   write is **refused** rather than acknowledged without being durable.
 *
 * @module pcl/utils/durable-write
 */

import { closeSync, constants, fsyncSync, openSync, writeSync } from 'node:fs';

/** Thrown when a durable write is asked for and this Node cannot give one. */
export class DurableWriteUnavailableError extends Error {
  constructor() {
    super(
      'A durable write was refused: Node’s permission model disables fsync, and this Node defines no O_SYNC to write through instead (Windows before Node 26). Run on Node 26 or later, or without --permission.'
    );
    this.name = 'DurableWriteUnavailableError';
  }
}

function underPermissionModel(): boolean {
  return (process as { permission?: unknown }).permission !== undefined;
}

function syncFlag(): number {
  const flag = (constants as { O_SYNC?: number }).O_SYNC;
  if (typeof flag !== 'number' || flag === 0) {
    throw new DurableWriteUnavailableError();
  }
  return flag;
}

/** The way a file is opened for a durable write. */
export type DurableOpening = 'append' | 'create-exclusive';

/**
 * Opens `path`, writes `data` and closes it; when `durable` is true the data is
 * on disk before this returns, or it throws. `mode` applies to a file created.
 */
export function writeDurably(
  path: string,
  data: string | Uint8Array,
  options: {
    readonly opening: DurableOpening;
    readonly durable: boolean;
    readonly mode?: number;
  }
): void {
  const base =
    options.opening === 'append'
      ? constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY
      : constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY;
  const writeThrough = options.durable && underPermissionModel();
  const fd = openSync(
    path,
    writeThrough ? base | syncFlag() : base,
    options.mode ?? 0o666
  );
  try {
    if (typeof data === 'string') writeSync(fd, data);
    else writeSync(fd, data);
    if (options.durable && !writeThrough) fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
