/**
 * PCL — `--observations <file>`: where `pcl run` and `pcl eval` append
 * `pcl.observation.v1` lines (ADR-067 D2).
 *
 * Appended, never truncated: observations accumulate across runs, and a fit
 * reads them all. Refused rather than followed: a symbolic link (the file
 * could be swapped for one that writes elsewhere) and a file already at the
 * reader's bound — `pcl fit` reads at most 64 MiB, and a file past it would
 * be a file every later fit refuses. A write that fails stops the recorder,
 * and the command reports it with a non-zero exit (fail closed).
 *
 * @module @pcl/cli/commands/observations-file
 */

import { appendFileSync, closeSync, lstatSync, openSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ObservationSink } from '../../observability/observation-recorder';

/** The size past which a file of observations is refused: the reader's bound. */
export const OBSERVATIONS_FILE_MAX_BYTES = 64 * 1024 * 1024;

export function openObservationsFile(
  path: string,
  cwd: string
): { readonly sink: ObservationSink } | { readonly error: string } {
  const full = resolve(cwd, path);
  let size = 0;
  try {
    const stat = lstatSync(full);
    if (stat.isSymbolicLink()) {
      return {
        error: `--observations ${path} is a symbolic link: name the file itself`,
      };
    }
    if (!stat.isFile()) {
      return { error: `--observations ${path} is not a file` };
    }
    size = stat.size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      return { error: `--observations ${path} cannot be read` };
    }
  }
  if (size >= OBSERVATIONS_FILE_MAX_BYTES) {
    return {
      error: `--observations ${path} already holds ${OBSERVATIONS_FILE_MAX_BYTES} bytes, the most pcl fit reads: start a new file`,
    };
  }
  try {
    // Created now, so a run that records nothing still leaves the file a
    // fit can be pointed at, and an unwritable path fails before the run.
    closeSync(openSync(full, 'a'));
  } catch {
    return { error: `--observations ${path} cannot be written` };
  }
  return {
    sink: {
      write(line: string): void {
        size += Buffer.byteLength(line, 'utf8');
        if (size > OBSERVATIONS_FILE_MAX_BYTES) {
          throw new Error(
            `${path} reached ${OBSERVATIONS_FILE_MAX_BYTES} bytes, the most pcl fit reads`
          );
        }
        appendFileSync(full, line, 'utf8');
      },
    },
  };
}
