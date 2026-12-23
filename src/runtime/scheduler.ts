/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Task Scheduler
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Priority-based task scheduling with concurrency limits
 *
 * @packageDocumentation
 * @module @pcl/runtime/scheduler
 * @version 1.0.0
 */

import { requireHandler } from './events/dispatch';

// ═══════════════════════════════════════════════════════════════════════════════
//                              TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export type TaskPriority = 'urgent' | 'high' | 'normal' | 'low';

export interface Task<T = unknown> {
  readonly id: string;
  readonly priority: TaskPriority;
  readonly fn: () => Promise<T>;
  readonly signal?: AbortSignal;
  /**
   * Milliseconds the task may run once started; `null` sets no timer, for
   * work whose own signal bounds it (the scheduler cannot cancel what it
   * runs, so a timer would only orphan it). Absent: `defaultTimeout`.
   */
  readonly timeout?: number | null;
}

/** A slot asked for with {@link TaskScheduler.acquire}. */
export interface SlotRequest {
  readonly id?: string;
  readonly priority?: TaskPriority;
  /** Aborted while queued, the request is withdrawn and refused. */
  readonly signal?: AbortSignal;
}

export interface ScheduledTask<T = unknown> extends Task<T> {
  readonly resolve: (value: T) => void;
  readonly reject: (error: Error) => void;
  readonly enqueuedAt: Date;
  startedAt?: Date;
  completedAt?: Date;
}

export interface SchedulerOptions {
  readonly maxConcurrent: number;
  readonly defaultTimeout: number;
  readonly priorityWeights: Record<TaskPriority, number>;
}

/**
 * What the scheduler did with one task. Identifiers, priorities and timings
 * only — never the task's function or result.
 */
export type SchedulerEvent =
  | {
      readonly type: 'task:queued' | 'task:cancelled' | 'task:started';
      readonly taskId: string;
      readonly priority: TaskPriority;
    }
  | {
      readonly type: 'task:completed';
      readonly taskId: string;
      readonly priority: TaskPriority;
      readonly waitMs: number;
      readonly executionMs: number;
    }
  | {
      readonly type: 'task:failed';
      readonly taskId: string;
      readonly priority: TaskPriority;
      readonly waitMs: number;
    };

export type SchedulerEventHandler = (event: SchedulerEvent) => void;

export interface SchedulerStats {
  readonly queued: number;
  readonly running: number;
  readonly completed: number;
  readonly failed: number;
  readonly averageWaitTime: number;
  readonly averageExecutionTime: number;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              SCHEDULER
// ═══════════════════════════════════════════════════════════════════════════════

const DEFAULT_OPTIONS: SchedulerOptions = {
  maxConcurrent: 5,
  defaultTimeout: 30000,
  priorityWeights: {
    urgent: 1000,
    high: 100,
    normal: 10,
    low: 1,
  },
};

/**
 * Priority-based task scheduler with concurrency limits
 */
export class TaskScheduler {
  private readonly options: SchedulerOptions;
  private readonly queue: ScheduledTask<any>[] = [];
  private readonly running = new Set<ScheduledTask<any>>();
  private readonly handlers = new Set<SchedulerEventHandler>();
  private stats = {
    completed: 0,
    failed: 0,
    totalWaitTime: 0,
    totalExecutionTime: 0,
  };

  constructor(options: Partial<SchedulerOptions> = {}) {
    this.options = { ...DEFAULT_OPTIONS, ...options };
    const { maxConcurrent, defaultTimeout } = this.options;
    // A limit of 0 queued every task forever; NaN admitted every one.
    if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) {
      throw new RangeError(
        `maxConcurrent must be a positive integer; got ${String(maxConcurrent)}`
      );
    }
    if (!Number.isFinite(defaultTimeout) || defaultTimeout <= 0) {
      throw new RangeError(
        `defaultTimeout must be a positive number of milliseconds; got ${String(defaultTimeout)}`
      );
    }
  }

  /**
   * Waits for a slot and holds it until the returned function is called —
   * for work that is not one promise, such as a stream consumed elsewhere.
   * The slot counts toward `maxConcurrent`, is queued by priority, and is
   * reported like any task; releasing twice is harmless.
   */
  acquire(request: SlotRequest = {}): Promise<() => void> {
    return new Promise((granted, refused) => {
      let done!: () => void;
      const held = new Promise<void>((resolve) => {
        done = resolve;
      });
      let released = false;
      const release = (): void => {
        if (released) return;
        released = true;
        done();
      };
      this.schedule<void>({
        ...(request.id !== undefined && { id: request.id }),
        priority: request.priority ?? 'normal',
        ...(request.signal !== undefined && { signal: request.signal }),
        timeout: null,
        fn: () => {
          granted(release);
          return held;
        },
      }).catch(refused);
    });
  }

  /** Subscribe to what happens to each task; returns the unsubscribe. */
  on(handler: SchedulerEventHandler): () => void {
    this.handlers.add(requireHandler(handler, 'scheduler.on()'));
    return () => this.handlers.delete(handler);
  }

  private emit(event: SchedulerEvent): void {
    for (const handler of this.handlers) {
      // An observer that throws must not fail, or strand, the task it watched.
      try {
        handler(event);
      } catch {
        // Observation is best effort by contract; the task's outcome is not.
      }
    }
  }

  /**
   * Schedule a task for execution
   */
  schedule<T>(task: Omit<Task<T>, 'id'> & { id?: string }): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const scheduledTask: ScheduledTask<T> = {
        id: task.id ?? generateTaskId(),
        priority: task.priority,
        fn: task.fn,
        signal: task.signal,
        timeout:
          task.timeout === undefined
            ? this.options.defaultTimeout
            : task.timeout,
        resolve: resolve as (value: unknown) => void,
        reject,
        enqueuedAt: new Date(),
      };

      if (scheduledTask.signal?.aborted) {
        reject(new Error(`Task ${scheduledTask.id} aborted`));
        return;
      }

      // Add to queue
      this.queue.push(scheduledTask);
      this.emit({
        type: 'task:queued',
        taskId: scheduledTask.id,
        priority: scheduledTask.priority,
      });
      // Aborted while it waits: withdrawn, not left to start and fail.
      scheduledTask.signal?.addEventListener(
        'abort',
        () => {
          const index = this.queue.indexOf(scheduledTask);
          if (index === -1) return;
          this.queue.splice(index, 1);
          this.emit({
            type: 'task:cancelled',
            taskId: scheduledTask.id,
            priority: scheduledTask.priority,
          });
          reject(new Error(`Task ${scheduledTask.id} aborted`));
        },
        { once: true }
      );

      // Sort by priority (higher priority first)
      this.sortQueue();

      // Try to execute
      this.executeNext();
    });
  }

  /**
   * Execute multiple tasks in parallel with priority
   */
  async scheduleAll<T>(
    tasks: Array<Omit<Task<T>, 'id'> & { id?: string }>
  ): Promise<T[]> {
    return Promise.all(tasks.map((task) => this.schedule(task)));
  }

  /**
   * Cancel all pending tasks
   */
  cancelAll(): void {
    const cancelled = this.queue.splice(0, this.queue.length);
    for (const task of cancelled) {
      this.emit({
        type: 'task:cancelled',
        taskId: task.id,
        priority: task.priority,
      });
      task.reject(new Error('Task cancelled'));
    }
  }

  /**
   * Cancel a specific task by ID
   */
  cancel(taskId: string): boolean {
    const index = this.queue.findIndex((t) => t.id === taskId);
    if (index !== -1) {
      const [task] = this.queue.splice(index, 1);
      this.emit({
        type: 'task:cancelled',
        taskId: task.id,
        priority: task.priority,
      });
      task.reject(new Error('Task cancelled'));
      return true;
    }
    return false;
  }

  /**
   * Get scheduler statistics
   */
  getStats(): SchedulerStats {
    const totalTasks = this.stats.completed + this.stats.failed;
    return {
      queued: this.queue.length,
      running: this.running.size,
      completed: this.stats.completed,
      failed: this.stats.failed,
      averageWaitTime:
        totalTasks > 0 ? this.stats.totalWaitTime / totalTasks : 0,
      averageExecutionTime:
        totalTasks > 0 ? this.stats.totalExecutionTime / totalTasks : 0,
    };
  }

  /**
   * Clear all statistics
   */
  resetStats(): void {
    this.stats = {
      completed: 0,
      failed: 0,
      totalWaitTime: 0,
      totalExecutionTime: 0,
    };
  }

  private sortQueue(): void {
    const weights = this.options.priorityWeights;
    this.queue.sort((a, b) => {
      // Higher priority first
      const priorityDiff = weights[b.priority] - weights[a.priority];
      if (priorityDiff !== 0) return priorityDiff;

      // Earlier enqueued first (FIFO within same priority)
      return a.enqueuedAt.getTime() - b.enqueuedAt.getTime();
    });
  }

  private async executeTask(
    task: ScheduledTask<any>,
    waitMs: number
  ): Promise<void> {
    try {
      // Execute with timeout and abort signal
      const result = await this.executeWithTimeout(task);

      // Mark as completed
      task.completedAt = new Date();
      const executionTime =
        task.completedAt.getTime() - task.startedAt!.getTime();
      this.stats.totalExecutionTime += executionTime;
      this.stats.completed++;
      this.emit({
        type: 'task:completed',
        taskId: task.id,
        priority: task.priority,
        waitMs,
        executionMs: executionTime,
      });

      task.resolve(result);
    } catch (error) {
      this.stats.failed++;
      this.emit({
        type: 'task:failed',
        taskId: task.id,
        priority: task.priority,
        waitMs,
      });
      task.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private async executeNext(): Promise<void> {
    // Check if we can run more tasks
    if (
      this.running.size >= this.options.maxConcurrent ||
      this.queue.length === 0
    ) {
      return;
    }

    // Get next task
    const task = this.queue.shift();
    if (!task) return;

    // Mark as running
    this.running.add(task);
    task.startedAt = new Date();

    // Calculate wait time
    const waitTime = task.startedAt.getTime() - task.enqueuedAt.getTime();
    this.stats.totalWaitTime += waitTime;
    this.emit({
      type: 'task:started',
      taskId: task.id,
      priority: task.priority,
    });

    try {
      await this.executeTask(task, waitTime);
    } finally {
      // Remove from running
      this.running.delete(task);

      // Try to execute next task
      this.executeNext();
    }
  }

  private async executeWithTimeout<T>(task: ScheduledTask<T>): Promise<T> {
    const timeout =
      task.timeout === undefined ? this.options.defaultTimeout : task.timeout;

    // The timer and the abort listener are released however the race ends:
    // left armed, every completed task kept a timer alive for its whole
    // timeout (holding the process open) and a listener on the signal.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      if (timeout !== null) {
        timer = setTimeout(() => {
          reject(new Error(`Task ${task.id} timed out after ${timeout}ms`));
        }, timeout);
      }
      onAbort = () => reject(new Error(`Task ${task.id} aborted`));
      if (task.signal?.aborted) onAbort();
      else task.signal?.addEventListener('abort', onAbort, { once: true });
    });

    try {
      return await Promise.race([task.fn(), timeoutPromise]);
    } finally {
      clearTimeout(timer);
      if (onAbort) task.signal?.removeEventListener('abort', onAbort);
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              UTILITIES
// ═══════════════════════════════════════════════════════════════════════════════

let taskIdCounter = 0;

function generateTaskId(): string {
  return `task-${Date.now()}-${++taskIdCounter}`;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              EXPORTS
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Create a new task scheduler
 */
export function createScheduler(
  options?: Partial<SchedulerOptions>
): TaskScheduler {
  return new TaskScheduler(options);
}
