/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Error Tracking Adapter
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Adapter for error tracking services like Sentry, Rollbar, etc.
 *
 * Captures runtime errors and failed workflow runs. Context and breadcrumbs
 * are content-free event summaries: message content, persona configuration
 * and memory are never sent to the error tracking service.
 *
 * @packageDocumentation
 * @module @pcl/runtime/events/adapters
 */

import { describeRuntimeEvent } from '../summary.js';
import type { RuntimeEvent, RuntimeEventHandler } from '../types.js';

/**
 * Error tracking provider interface
 */
export interface ErrorTrackingProvider {
  /**
   * Capture an exception
   */
  captureException(
    error: Error,
    context?: Record<string, unknown>
  ): string | Promise<string>;

  /**
   * Capture a message
   */
  captureMessage?(
    message: string,
    level?: 'info' | 'warning' | 'error'
  ): void | Promise<void>;

  /**
   * Set user context
   */
  setUser?(user: { id?: string; email?: string; username?: string }): void;

  /**
   * Set tags/custom context
   */
  setContext?(name: string, context: Record<string, unknown>): void;
}

/**
 * Error tracking adapter configuration
 */
export interface ErrorTrackingAdapterConfig {
  /** Error tracking provider (e.g., Sentry, Rollbar) */
  provider: ErrorTrackingProvider;
  /** Environment name */
  environment?: string;
  /** Release version */
  release?: string;
  /** Additional tags to include with all errors */
  globalTags?: Record<string, string>;
  /** Capture non-error events as breadcrumbs */
  captureBreadcrumbs?: boolean;
}

export interface Breadcrumb {
  readonly type: string;
  readonly timestamp: Date;
  readonly message: string;
  readonly data: Readonly<Record<string, unknown>>;
}

const MAX_BREADCRUMBS = 50;
const BREADCRUMBS_PER_ERROR = 10;

/**
 * Error tracking adapter for monitoring runtime errors
 *
 * @example
 * ```typescript
 * runtime.on(
 *   createErrorTrackingAdapter({
 *     provider: {
 *       captureException: (error, context) =>
 *         Sentry.captureException(error, { extra: context }),
 *     },
 *     environment: 'production',
 *   })
 * );
 * ```
 */
export class ErrorTrackingAdapter {
  private readonly config: Required<ErrorTrackingAdapterConfig>;
  private breadcrumbs: Breadcrumb[] = [];

  constructor(config: ErrorTrackingAdapterConfig) {
    this.config = {
      provider: config.provider,
      environment: config.environment ?? 'development',
      release: config.release ?? 'unknown',
      globalTags: config.globalTags ?? {},
      captureBreadcrumbs: config.captureBreadcrumbs ?? true,
    };

    if (this.config.provider.setContext) {
      this.config.provider.setContext('pcl', {
        environment: this.config.environment,
        release: this.config.release,
        ...this.config.globalTags,
      });
    }
  }

  /**
   * Get the event handler function
   */
  getHandler(): RuntimeEventHandler {
    return (event: RuntimeEvent) => this.handleEvent(event);
  }

  private async handleEvent(event: RuntimeEvent): Promise<void> {
    const error = this.errorOf(event);
    if (!error) {
      if (this.config.captureBreadcrumbs) this.addBreadcrumb(event);
      return;
    }

    const { data } = describeRuntimeEvent(event);
    try {
      await this.config.provider.captureException(error, {
        eventType: event.type,
        timestamp: new Date(),
        breadcrumbs: this.breadcrumbs.slice(-BREADCRUMBS_PER_ERROR),
        ...this.config.globalTags,
        ...data,
      });
    } catch (captureError) {
      console.error(
        '[ErrorTrackingAdapter] Failed to capture error:',
        captureError
      );
    }
  }

  /** The error to report for an event, or null for non-error events. */
  private errorOf(event: RuntimeEvent): Error | null {
    if (event.type === 'error') {
      return event.error;
    }
    if (event.type === 'workflow:failed') {
      const error = new Error(
        String(describeRuntimeEvent(event).data.error ?? event.error)
      );
      error.name = event.errorCode ?? 'WorkflowError';
      return error;
    }
    return null;
  }

  private addBreadcrumb(event: RuntimeEvent): void {
    const { message, data } = describeRuntimeEvent(event);
    this.breadcrumbs.push({
      type: event.type,
      timestamp: new Date(),
      message,
      data,
    });
    if (this.breadcrumbs.length > MAX_BREADCRUMBS) {
      this.breadcrumbs.shift();
    }
  }

  /**
   * Breadcrumbs recorded so far, oldest first
   */
  getBreadcrumbs(): readonly Breadcrumb[] {
    return this.breadcrumbs;
  }

  /**
   * Clear breadcrumbs
   */
  clearBreadcrumbs(): void {
    this.breadcrumbs = [];
  }
}

/**
 * Create an error tracking adapter
 */
export function createErrorTrackingAdapter(
  config: ErrorTrackingAdapterConfig
): ErrorTrackingHandler {
  const adapter = new ErrorTrackingAdapter(config);
  // A handler first, so `runtime.on(createErrorTrackingAdapter(…))` stays the
  // one-line subscription; the breadcrumb buffer is reachable from it.
  return Object.assign(adapter.getHandler(), {
    getBreadcrumbs: () => adapter.getBreadcrumbs(),
    clearBreadcrumbs: () => adapter.clearBreadcrumbs(),
  });
}

/** The handler {@link createErrorTrackingAdapter} returns, with its buffer. */
export type ErrorTrackingHandler = RuntimeEventHandler & {
  /** Breadcrumbs recorded so far, oldest first. */
  readonly getBreadcrumbs: () => readonly Breadcrumb[];
  readonly clearBreadcrumbs: () => void;
};
