/**
 * MCP Stdio Transport
 *
 * Newline-delimited JSON-RPC over a pair of streams — by default this
 * process's stdin and stdout, as an MCP client launching `pcl serve mcp`
 * expects. stdout carries protocol messages and nothing else; anything a
 * human should read goes to stderr.
 */

import { stdin, stdout } from 'node:process';
import { StringDecoder } from 'node:string_decoder';
import type { JsonRpcMessage } from '../types/jsonrpc.js';
import type { McpTransport } from '../types/mcp.js';

/**
 * Longest message accepted, in bytes, when none is configured: 4 MiB.
 *
 * A line is buffered until its newline arrives, so without a bound a peer
 * that never sends one grows the buffer until the process dies.
 */
export const DEFAULT_MAX_MESSAGE_BYTES = 4 * 1024 * 1024;

/**
 * Stdio Transport Configuration
 */
export interface StdioTransportConfig {
  /**
   * Log every frame to stderr. Frames carry prompts and answers: leave this
   * off anywhere the stderr log is kept.
   */
  readonly debug?: boolean;

  /**
   * Stream to read incoming messages from. Defaults to process.stdin.
   * Injecting the streams keeps the transport usable over any pair of pipes
   * (a child process, a socket) instead of only the current process's stdio.
   */
  readonly input?: NodeJS.ReadableStream;

  /**
   * Stream to write outgoing messages to. Defaults to process.stdout.
   */
  readonly output?: NodeJS.WritableStream;

  /** Longest message accepted, in bytes. Longer ones are a parse error. */
  readonly maxMessageBytes?: number;
}

/**
 * MCP Stdio Transport Implementation
 */
export class StdioTransport implements McpTransport {
  private connected = false;
  private messageHandler: ((message: unknown) => void) | null = null;
  private parseErrorHandler: (() => void) | null = null;
  private closeHandler: (() => void) | null = null;
  private readonly debug: boolean;
  private readonly input: NodeJS.ReadableStream;
  private readonly output: NodeJS.WritableStream;
  private readonly maxMessageBytes: number;

  private readonly decoder = new StringDecoder('utf8');
  private buffer = '';
  private bufferedBytes = 0;
  /** Set while the rest of an over-long line is being discarded. */
  private discarding = false;

  private readonly onData = (chunk: Buffer | string) => this.receive(chunk);
  private readonly onEnd = () => this.finish();

  constructor(config: StdioTransportConfig = {}) {
    this.debug = config.debug ?? false;
    this.input = config.input ?? stdin;
    this.output = config.output ?? stdout;
    this.maxMessageBytes = config.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES;
  }

  /**
   * Send a message through stdout
   */
  public async send(message: JsonRpcMessage): Promise<void> {
    if (!this.connected) {
      throw new Error('Transport not connected');
    }

    const json = JSON.stringify(message);

    if (this.debug) {
      console.error(`[MCP Stdio] Sending: ${json}`);
    }

    // One message per line; JSON.stringify never emits a raw newline.
    await new Promise<void>((resolve, reject) => {
      this.output.write(json + '\n', (error) =>
        error ? reject(error) : resolve()
      );
    });
  }

  /**
   * Set up message handler for incoming messages from stdin
   */
  public onMessage(
    handler: (message: unknown) => void,
    onParseError?: () => void
  ): void {
    this.messageHandler = handler;
    this.parseErrorHandler = onParseError ?? null;

    if (!this.connected) {
      this.connect();
    }
  }

  /**
   * Called once when the input ends or fails.
   */
  public onClose(handler: () => void): void {
    this.closeHandler = handler;
  }

  /**
   * Close the transport
   */
  public async close(): Promise<void> {
    this.detach();
    this.messageHandler = null;
    this.parseErrorHandler = null;
    this.closeHandler = null;
  }

  /**
   * Check if transport is connected
   */
  public isConnected(): boolean {
    return this.connected;
  }

  /**
   * Connect and start reading from stdin
   */
  private connect(): void {
    if (this.connected) {
      return;
    }

    this.input.on('data', this.onData);
    this.input.on('end', this.onEnd);
    this.input.on('error', this.onEnd);
    this.input.resume?.();

    this.connected = true;

    if (this.debug) {
      console.error('[MCP Stdio] Connected');
    }
  }

  private detach(): void {
    this.input.off('data', this.onData);
    this.input.off('end', this.onEnd);
    this.input.off('error', this.onEnd);
    this.connected = false;
    this.buffer = '';
    this.bufferedBytes = 0;
    this.discarding = false;
  }

  /** The other side is gone: stop, and tell whoever listens, once. */
  private finish(): void {
    if (!this.connected) return;
    if (this.debug) {
      console.error('[MCP Stdio] Input closed');
    }
    const handler = this.closeHandler;
    this.detach();
    handler?.();
  }

  /**
   * Split incoming bytes into lines, bounded.
   *
   * Decoded with a `StringDecoder` so a multi-byte character split across two
   * chunks is not mangled. A line longer than the bound is dropped whole —
   * the rest of it discarded up to its newline — and reported as a parse
   * error, so the peer learns its message was not read.
   */
  private receive(chunk: Buffer | string): void {
    let text =
      typeof chunk === 'string' ? chunk : this.decoder.write(chunk as Buffer);

    while (text.length > 0) {
      const newline = text.indexOf('\n');
      const segment = newline === -1 ? text : text.slice(0, newline);
      text = newline === -1 ? '' : text.slice(newline + 1);

      if (!this.discarding) {
        this.bufferedBytes += Buffer.byteLength(segment, 'utf8');
        if (this.bufferedBytes > this.maxMessageBytes) {
          this.discarding = true;
          this.buffer = '';
          this.bufferedBytes = 0;
        } else {
          this.buffer += segment;
        }
      }

      if (newline === -1) break;

      if (this.discarding) {
        this.discarding = false;
        this.parseErrorHandler?.();
      } else {
        const line = this.buffer;
        this.buffer = '';
        this.bufferedBytes = 0;
        this.handleLine(line);
      }
    }
  }

  /**
   * Handle a line of input from stdin
   */
  private handleLine(line: string): void {
    const trimmed = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (!trimmed.trim()) {
      return; // Skip empty lines
    }

    if (this.debug) {
      console.error(`[MCP Stdio] Received: ${trimmed}`);
    }

    let message: unknown;
    try {
      message = JSON.parse(trimmed);
    } catch {
      // JSON-RPC answers an unparseable message with -32700. Dropping it in
      // silence left the peer waiting for an answer that never came.
      this.parseErrorHandler?.();
      return;
    }

    this.messageHandler?.(message);
  }
}
