/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Structured Logger Event Handler
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Logs events as structured JSON with additional metadata and context.
 * Entries carry the content-free event summary (see `describeRuntimeEvent`):
 * no prompt, response, input, output or persona memory.
 *
 * @packageDocumentation
 * @module @pcl/runtime/events/handlers
 */

import { describeRuntimeEvent, type EventLevel } from '../summary.js';
import type { RuntimeEvent, RuntimeEventHandler } from '../types.js';

/**
 * Structured log entry
 */
export interface StructuredLogEntry {
  /** Timestamp in ISO 8601 format */
  timestamp: string;
  /** Log level */
  level: EventLevel;
  /** Event type */
  event: string;
  /** Event message */
  message: string;
  /** Structured, content-free event data */
  data: Record<string, unknown>;
  /** Additional metadata */
  metadata?: Record<string, unknown>;
  /** Error details if applicable */
  error?: {
    message: string;
    stack?: string;
    name: string;
  };
}

/**
 * Structured logger configuration
 */
export interface StructuredLoggerConfig {
  /** Custom metadata to include in all log entries */
  metadata?: Record<string, unknown>;
  /** Include stack traces for errors */
  includeStack?: boolean;
  /** Output function (default: console.log) */
  output?: (entry: StructuredLogEntry) => void;
  /** Clock (injectable for tests) */
  now?: () => Date;
}

/**
 * Structured logger event handler
 *
 * Outputs structured JSON log entries suitable for log aggregation
 * systems like ELK, Splunk, Datadog, etc.
 *
 * @example
 * ```typescript
 * runtime.on(
 *   createStructuredLogger({
 *     metadata: { service: 'pcl-runtime', environment: 'production' },
 *   })
 * );
 * ```
 */
export class StructuredLogger {
  private readonly config: Required<StructuredLoggerConfig>;

  constructor(config: StructuredLoggerConfig = {}) {
    this.config = {
      metadata: config.metadata ?? {},
      includeStack: config.includeStack ?? true,
      output: config.output ?? ((entry) => console.log(JSON.stringify(entry))),
      now: config.now ?? (() => new Date()),
    };
  }

  /**
   * Get the event handler function
   */
  getHandler(): RuntimeEventHandler {
    return (event: RuntimeEvent) => this.handleEvent(event);
  }

  private handleEvent(event: RuntimeEvent): void {
    this.config.output(this.createLogEntry(event));
  }

  /**
   * Create structured log entry from event
   */
  createLogEntry(event: RuntimeEvent): StructuredLogEntry {
    const { level, message, data } = describeRuntimeEvent(event);

    const entry: StructuredLogEntry = {
      timestamp: this.config.now().toISOString(),
      level,
      event: event.type,
      message,
      data: { ...data },
    };

    if (Object.keys(this.config.metadata).length > 0) {
      entry.metadata = this.config.metadata;
    }

    if (event.type === 'error') {
      entry.error = {
        name: event.error.name,
        message: String(data.error ?? event.error.message),
        ...(this.config.includeStack && event.error.stack
          ? { stack: event.error.stack }
          : {}),
      };
    } else if (event.type === 'workflow:failed') {
      entry.error = {
        name: String(data.errorCode),
        message: String(data.error),
      };
    }

    return entry;
  }
}

/**
 * Create a structured logger event handler
 *
 * @example
 * ```typescript
 * runtime.on(
 *   createStructuredLogger({
 *     output: (entry) => loggingService.log(entry),
 *   })
 * );
 * ```
 */
export function createStructuredLogger(
  config: StructuredLoggerConfig = {}
): RuntimeEventHandler {
  return new StructuredLogger(config).getHandler();
}
