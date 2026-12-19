/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Event Integration Adapters
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Integration adapters for external services. They send content-free event
 * summaries only.
 *
 * @packageDocumentation
 * @module @pcl/runtime/events/adapters
 */

export {
  AnalyticsAdapter,
  ANALYTICS_EVENT_NAMES,
  createAnalyticsAdapter,
  type AnalyticsProvider,
  type AnalyticsAdapterConfig,
} from './analytics-adapter.js';

export {
  ErrorTrackingAdapter,
  createErrorTrackingAdapter,
  type Breadcrumb,
  type ErrorTrackingProvider,
  type ErrorTrackingAdapterConfig,
  type ErrorTrackingHandler,
} from './error-tracking-adapter.js';

export {
  DatabaseAdapter,
  createDatabaseAdapter,
  type DatabaseProvider,
  type DatabaseAdapterConfig,
} from './database-adapter.js';
