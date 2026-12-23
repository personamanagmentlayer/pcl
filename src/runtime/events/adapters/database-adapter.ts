/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Database Adapter
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Adapter for persisting runtime events to a database: an event log, persona
 * executions, workflow runs and model costs.
 *
 * Records are content-free event summaries: prompts, responses, workflow input
 * and output and persona memory are not persisted.
 *
 * @packageDocumentation
 * @module @pcl/runtime/events/adapters
 */

import type { CostCalculator } from '../../providers/cost-tracker.js';
import { describeRuntimeEvent } from '../summary.js';
import type { RuntimeEvent, RuntimeEventHandler } from '../types.js';

/**
 * Database provider interface
 */
export interface DatabaseProvider {
  /**
   * Insert an event record
   */
  insert(table: string, data: Record<string, unknown>): Promise<void>;

  /**
   * Batch insert multiple records
   */
  insertMany?(
    table: string,
    data: Array<Record<string, unknown>>
  ): Promise<void>;

  /**
   * Close database connection
   */
  close?(): Promise<void>;
}

/**
 * Database adapter configuration
 */
export interface DatabaseAdapterConfig {
  /** Database provider implementation */
  provider: DatabaseProvider;
  /** Table/collection name for events */
  eventsTable?: string;
  /** Table for persona execution history */
  personaExecutionsTable?: string;
  /** Table for workflow executions */
  workflowExecutionsTable?: string;
  /** Table for cost tracking */
  costsTable?: string;
  /** Batch size for bulk inserts (default: 10) */
  batchSize?: number;
  /** Flush interval in ms (default: 1000) */
  flushInterval?: number;
  /** Maximum events kept in memory while the database is unavailable (default: 1000) */
  maxBufferedEvents?: number;
  /** Filter function to select which events to persist */
  filter?: (event: RuntimeEvent) => boolean;
  /** Prices model usage; without it no cost record is written */
  costCalculator?: CostCalculator;
}

/**
 * Database adapter for persisting runtime events
 *
 * @example
 * ```typescript
 * const db = createDatabaseAdapter({
 *   provider: {
 *     insert: (table, data) => knex(table).insert(data),
 *   },
 *   costCalculator: new CostCalculator(),
 * });
 * runtime.on(db.handler);
 * // Later
 * await db.close();
 * ```
 */
export class DatabaseAdapter {
  private readonly config: Required<
    Omit<DatabaseAdapterConfig, 'filter' | 'costCalculator'>
  > &
    Pick<DatabaseAdapterConfig, 'filter' | 'costCalculator'>;
  private eventBatch: Array<Record<string, unknown>> = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private droppedEvents = 0;

  constructor(config: DatabaseAdapterConfig) {
    this.config = {
      provider: config.provider,
      eventsTable: config.eventsTable ?? 'pcl_events',
      personaExecutionsTable:
        config.personaExecutionsTable ?? 'pcl_persona_executions',
      workflowExecutionsTable:
        config.workflowExecutionsTable ?? 'pcl_workflow_executions',
      costsTable: config.costsTable ?? 'pcl_costs',
      batchSize: config.batchSize ?? 10,
      flushInterval: config.flushInterval ?? 1000,
      maxBufferedEvents: config.maxBufferedEvents ?? 1000,
      filter: config.filter,
      costCalculator: config.costCalculator,
    };

    this.startFlushTimer();
  }

  /**
   * Get the event handler function
   */
  getHandler(): RuntimeEventHandler {
    return (event: RuntimeEvent) => this.handleEvent(event);
  }

  /**
   * Events discarded because the buffer was full while the database failed
   */
  getDroppedEventCount(): number {
    return this.droppedEvents;
  }

  private async handleEvent(event: RuntimeEvent): Promise<void> {
    if (this.config.filter && !this.config.filter(event)) {
      return;
    }

    const { level, message, data } = describeRuntimeEvent(event);
    this.buffer([
      {
        type: event.type,
        level,
        message,
        timestamp: new Date(),
        data: JSON.stringify(data),
      },
    ]);

    if (this.eventBatch.length >= this.config.batchSize) {
      await this.flush();
    }

    await this.storeSpecializedRecords(event, data);
  }

  private async storeSpecializedRecords(
    event: RuntimeEvent,
    data: Readonly<Record<string, unknown>>
  ): Promise<void> {
    const timestamp = new Date();
    try {
      switch (event.type) {
        case 'persona:response': {
          const usage = event.response.metadata.usage;
          await this.config.provider.insert(
            this.config.personaExecutionsTable,
            {
              personaId: event.persona.id,
              personaName: event.persona.name,
              responseId: event.response.id,
              runId: data.runId ?? null,
              stepId: data.stepId ?? null,
              model: event.response.metadata.model ?? null,
              durationMs: event.response.metadata.duration ?? null,
              promptTokens: usage?.promptTokens ?? null,
              completionTokens: usage?.completionTokens ?? null,
              cacheReadTokens: usage?.cacheReadTokens ?? null,
              cacheWriteTokens: usage?.cacheWriteTokens ?? null,
              totalTokens:
                usage?.totalTokens ??
                event.response.metadata.tokensUsed ??
                null,
              timestamp,
            }
          );

          const model = event.response.metadata.model;
          const calculator = this.config.costCalculator;
          if (usage && model && calculator) {
            const cost = calculator.calculateCostBreakdown(usage, model);
            if (cost.known) {
              await this.config.provider.insert(this.config.costsTable, {
                provider: data.provider ?? null,
                model,
                personaId: event.persona.id,
                runId: data.runId ?? null,
                stepId: data.stepId ?? null,
                promptTokens: usage.promptTokens,
                completionTokens: usage.completionTokens,
                cacheReadTokens: usage.cacheReadTokens ?? 0,
                cacheWriteTokens: usage.cacheWriteTokens ?? 0,
                cost: cost.total,
                timestamp,
              });
            }
          }
          break;
        }

        case 'workflow:completed':
        case 'workflow:failed':
        case 'workflow:skipped':
          await this.config.provider.insert(
            this.config.workflowExecutionsTable,
            {
              runId: event.workflow.id,
              workflow: event.workflow.name,
              status: event.workflow.status,
              durationMs: data.durationMs ?? null,
              errorCode: data.errorCode ?? null,
              fallbackUsed: event.workflow.fallbackUsed ?? false,
              timestamp,
            }
          );
          break;
      }
    } catch (error) {
      console.error(
        '[DatabaseAdapter] Failed to store specialized record:',
        error
      );
    }
  }

  /**
   * Flush pending events to database
   */
  async flush(): Promise<void> {
    if (this.eventBatch.length === 0) {
      return;
    }

    const batch = this.eventBatch.splice(0);

    try {
      if (this.config.provider.insertMany) {
        await this.config.provider.insertMany(this.config.eventsTable, batch);
      } else {
        for (const record of batch) {
          await this.config.provider.insert(this.config.eventsTable, record);
        }
      }
    } catch (error) {
      console.error('[DatabaseAdapter] Failed to flush events:', error);
      // Keep the events for the next flush, within the buffer bound.
      this.buffer(batch, true);
    }
  }

  /** Adds records, dropping the oldest ones beyond the buffer bound. */
  private buffer(records: Array<Record<string, unknown>>, retry = false): void {
    this.eventBatch = retry
      ? [...records, ...this.eventBatch]
      : [...this.eventBatch, ...records];
    const overflow = this.eventBatch.length - this.config.maxBufferedEvents;
    if (overflow > 0) {
      this.eventBatch.splice(0, overflow);
      this.droppedEvents += overflow;
    }
  }

  private startFlushTimer(): void {
    this.flushTimer = setInterval(() => {
      void this.flush();
    }, this.config.flushInterval);
    this.flushTimer.unref?.();
  }

  /**
   * Stop flush timer and flush remaining events
   */
  async close(): Promise<void> {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }

    await this.flush();

    if (this.config.provider.close) {
      await this.config.provider.close();
    }
  }
}

/**
 * Create a database adapter
 */
export function createDatabaseAdapter(config: DatabaseAdapterConfig): {
  readonly handler: RuntimeEventHandler;
  /** Stops the flush timer and writes what is buffered. */
  readonly close: () => Promise<void>;
  /** Writes what is buffered now; failures keep the events for later. */
  readonly flush: () => Promise<void>;
  /** Events dropped because the backend stayed down past the buffer bound. */
  readonly getDroppedEventCount: () => number;
} {
  const adapter = new DatabaseAdapter(config);
  return {
    handler: adapter.getHandler(),
    close: () => adapter.close(),
    flush: () => adapter.flush(),
    getDroppedEventCount: () => adapter.getDroppedEventCount(),
  };
}
