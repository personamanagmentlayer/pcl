/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl.engine.v1` framing: one JSON object per line, 4 MiB both ways
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The framing of `src/mcp/transports/stdio.ts` (newline-delimited JSON, a
 * bound on what is buffered before a newline), with the two properties that
 * transport lacks and ADR-073 P5 requires:
 *
 * - **the bound holds outward too**: a frame longer than 4 MiB is never
 *   written — the caller is told, and fails the call it belonged to;
 * - **a line that is not a frame is a violation, never skipped**: an
 *   over-long line, a line that is not UTF-8 or not JSON is reported to the
 *   server, which ends the session (a peer that wrote it cannot be trusted
 *   with the next one). The MCP transport's `debug` mode, which logs whole
 *   frames, does not exist here.
 *
 * @module @pcl/engine/transport
 */

import { MAX_FRAME_BYTES } from './protocol/validate';

/** Why a line could not be read as a frame. Never its content. */
export type LineFault = 'oversized' | 'not-utf8' | 'not-json';

export interface LineHandlers {
  readonly frame: (value: unknown) => void;
  readonly fault: (fault: LineFault) => void;
  readonly end: () => void;
}

const NEWLINE = 0x0a;

/**
 * Reads newline-delimited frames from `input`, bounded per line. Stops at the
 * first fault: nothing after a violation is read.
 */
export function readFrames(
  input: NodeJS.ReadableStream,
  handlers: LineHandlers,
  maxBytes: number = MAX_FRAME_BYTES
): () => void {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let parts: Buffer[] = [];
  let size = 0;
  let stopped = false;

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    input.removeListener('data', onData);
    input.removeListener('end', onEnd);
    input.removeListener('error', onEnd);
  };

  const line = (bytes: Buffer): boolean => {
    let text: string;
    try {
      text = decoder.decode(bytes);
    } catch {
      stop();
      handlers.fault('not-utf8');
      return false;
    }
    // A lone carriage return before the newline is tolerated (a Windows pipe).
    if (text.endsWith('\r')) text = text.slice(0, -1);
    if (text.trim() === '') {
      stop();
      handlers.fault('not-json');
      return false;
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      stop();
      handlers.fault('not-json');
      return false;
    }
    handlers.frame(value);
    return true;
  };

  const onData = (chunk: Buffer | string): void => {
    if (stopped) return;
    let buffer = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    for (;;) {
      const index = buffer.indexOf(NEWLINE);
      if (index < 0) {
        size += buffer.length;
        if (size > maxBytes) {
          stop();
          handlers.fault('oversized');
          return;
        }
        if (buffer.length > 0) parts.push(buffer);
        return;
      }
      const head = buffer.subarray(0, index);
      if (size + head.length > maxBytes) {
        stop();
        handlers.fault('oversized');
        return;
      }
      parts.push(head);
      const whole = parts.length === 1 ? parts[0]! : Buffer.concat(parts);
      parts = [];
      size = 0;
      if (!line(whole)) return;
      if (stopped) return;
      buffer = buffer.subarray(index + 1);
    }
  };

  const onEnd = (): void => {
    if (stopped) return;
    stop();
    // Bytes after the last newline are an unterminated frame: a violation,
    // unless there are none.
    if (size > 0) {
      handlers.fault('not-json');
      return;
    }
    handlers.end();
  };

  input.on('data', onData);
  input.on('end', onEnd);
  input.on('error', onEnd);
  return stop;
}

/** Where frames go: a whole line, newline included. */
export type LineSink = (line: string) => void;

/** Why a frame was not written. */
export type WriteRefusal = 'oversized' | 'not-serializable';

/**
 * Serializes `frame` and writes it as one line, unless it exceeds the bound —
 * then nothing is written and the refusal is returned (P5: the engine refuses
 * to emit a frame larger than 4 MiB; the call it belonged to fails closed).
 */
export function writeFrame(
  sink: LineSink,
  frame: unknown,
  maxBytes: number = MAX_FRAME_BYTES
): WriteRefusal | null {
  let text: string;
  try {
    text = JSON.stringify(frame);
  } catch {
    return 'not-serializable';
  }
  if (typeof text !== 'string') return 'not-serializable';
  // JSON.stringify never emits a raw newline, so one frame is one line.
  if (Buffer.byteLength(text, 'utf8') > maxBytes) return 'oversized';
  sink(`${text}\n`);
  return null;
}
