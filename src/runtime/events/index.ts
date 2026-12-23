/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Runtime Event System
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Loggers, integration adapters and an emitter for the events the runtime
 * emits (`RuntimeEvent`). Loggers and adapters record content-free summaries
 * (`describeRuntimeEvent`): no prompt, response, input, output or persona
 * memory leaves the process through them.
 *
 * @packageDocumentation
 * @module @pcl/runtime/events
 *
 * @example
 * ```typescript
 * import { createRuntime, createConsoleLogger, createFileLogger } from '@pcl/sdk/runtime';
 *
 * const runtime = createRuntime();
 * runtime.on(createConsoleLogger({ level: 'info' }));
 *
 * const fileLogger = createFileLogger({ directory: './logs' });
 * runtime.on(fileLogger.handler);
 * ```
 */

// ═══════════════════════════════════════════════════════════════════════════════
//                              EVENT TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export type {
  RuntimeEvent,
  RuntimeEventHandler,
  RuntimeEventType,
  EventFilter,
  TypedEventHandler,
} from './types.js';

export {
  describeRuntimeEvent,
  MAX_SUMMARY_ERROR_CHARS,
  type EventLevel,
  type RuntimeEventSummary,
} from './summary.js';

export { dispatchRuntimeEvent } from './dispatch.js';

// ═══════════════════════════════════════════════════════════════════════════════
//                              EVENT EMITTER
// ═══════════════════════════════════════════════════════════════════════════════

export { EventEmitter, createEventEmitter } from './emitter.js';

// ═══════════════════════════════════════════════════════════════════════════════
//                              EVENT HANDLERS
// ═══════════════════════════════════════════════════════════════════════════════

export {
  ConsoleLogger,
  createConsoleLogger,
  type ConsoleLoggerConfig,
  type LogLevel,
  FileLogger,
  createFileLogger,
  type FileLoggerConfig,
  StructuredLogger,
  createStructuredLogger,
  type StructuredLoggerConfig,
  type StructuredLogEntry,
} from './handlers/index.js';

// ═══════════════════════════════════════════════════════════════════════════════
//                              INTEGRATION ADAPTERS
// ═══════════════════════════════════════════════════════════════════════════════

export {
  AnalyticsAdapter,
  ANALYTICS_EVENT_NAMES,
  createAnalyticsAdapter,
  type AnalyticsProvider,
  type AnalyticsAdapterConfig,
  ErrorTrackingAdapter,
  createErrorTrackingAdapter,
  type Breadcrumb,
  type ErrorTrackingProvider,
  type ErrorTrackingAdapterConfig,
  type ErrorTrackingHandler,
  DatabaseAdapter,
  createDatabaseAdapter,
  type DatabaseProvider,
  type DatabaseAdapterConfig,
} from './adapters/index.js';
