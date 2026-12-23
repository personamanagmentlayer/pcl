/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — fd 1 belongs to the protocol (ADR-073 P5)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The engine's stdout carries `pcl.engine.v1` frames and nothing else: a line
 * that is not a frame is a fatal protocol violation on the host side, and a
 * text influenced by a model written to fd 1 could be read as a reply or a
 * callback (threat T4). `pcl serve`'s redirection covers `console.log` only;
 * this one covers every path that writes through the process's stdout stream:
 *
 * - `process.stdout.write` is replaced by a writer to stderr;
 * - every method of the global `console` is rebound to a `Console` whose two
 *   streams are stderr — `console.dir`, `console.table`, `console.trace`,
 *   `console.group*`, `console.count*`, `console.time*` included;
 * - the original `write` of stdout is captured **once**, here, and handed to
 *   the transport by {@link claimProtocolChannel}, which can be called once.
 *
 * It must run before any other module of the engine is evaluated: `main.ts`
 * imports it first and loads everything else afterwards, with a dynamic
 * `import()`, so no module can write to fd 1 while it is being evaluated.
 *
 * What this does not cover, said plainly: a native addon or a direct
 * `fs.writeSync(1, …)` writes to the file descriptor below the stream. The
 * engine contains neither; the platform-level guard is the permission model
 * of P15 (packaging, task F4).
 *
 * @module @pcl/engine/stdout-guard
 */

import { Console } from 'node:console';

type Write = (
  chunk: string | Uint8Array,
  callback?: (error?: Error | null) => void
) => boolean;

let original: Write | null = null;
let claimed = false;

function install(): void {
  if (original !== null) return;
  const stdout = process.stdout;
  const stderr = process.stderr;
  // Bound to the stream: the transport writes frames through it, nothing else.
  original = stdout.write.bind(stdout) as Write;

  // Anything else that writes through the stdout stream lands on stderr.
  const toStderr = function (
    this: unknown,
    chunk: string | Uint8Array,
    encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void),
    callback?: (error?: Error | null) => void
  ): boolean {
    if (typeof encodingOrCallback === 'function') {
      return stderr.write(chunk, encodingOrCallback);
    }
    if (encodingOrCallback !== undefined) {
      return stderr.write(chunk, encodingOrCallback, callback);
    }
    return stderr.write(chunk, callback);
  };
  Object.defineProperty(stdout, 'write', {
    value: toStderr,
    writable: true,
    configurable: true,
  });

  // The global console keeps a reference to the stdout stream it was created
  // with; rebinding every method to a console over stderr leaves no method
  // that reaches fd 1, whatever it formats.
  const replacement = new Console({ stdout: stderr, stderr });
  const target = console as unknown as Record<string, unknown>;
  const source = replacement as unknown as Record<string, unknown>;
  for (const key of Object.keys(source)) {
    const value = source[key];
    if (typeof value === 'function') {
      target[key] = (value as (...args: unknown[]) => unknown).bind(
        replacement
      );
    }
  }
}

install();

/**
 * The writer of fd 1, for the transport alone. A second claim is refused: two
 * writers would interleave frames.
 */
export function claimProtocolChannel(): Write {
  if (original === null || claimed) {
    throw new Error('the protocol channel (fd 1) is already claimed');
  }
  claimed = true;
  return original;
}

/** Whether the guard is in place — for the engine's own self-check. */
export function stdoutGuarded(): boolean {
  return original !== null;
}
