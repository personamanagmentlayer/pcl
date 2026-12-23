/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Analytics Adapter
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Generic analytics tracking adapter for runtime events. Tracked properties
 * are the content-free event summary: no prompt, response or persona memory
 * is sent to the analytics service.
 *
 * @packageDocumentation
 * @module @pcl/runtime/events/adapters
 */

import { describeRuntimeEvent } from '../summary.js';
import type {
  RuntimeEvent,
  RuntimeEventHandler,
  RuntimeEventType,
} from '../types.js';

/**
 * Analytics tracking interface
 */
export interface AnalyticsProvider {
  /**
   * Track an event
   */
  track(
    event: string,
    properties: Record<string, unknown>
  ): void | Promise<void>;

  /**
   * Identify a user/session
   */
  identify?(
    userId: string,
    traits: Record<string, unknown>
  ): void | Promise<void>;
}

/**
 * Analytics adapter configuration
 */
export interface AnalyticsAdapterConfig {
  /** Analytics provider implementation */
  provider: AnalyticsProvider;
  /** User/session ID for tracking */
  userId?: string;
  /** Additional properties to include with all events */
  globalProperties?: Record<string, unknown>;
  /** Filter function to select which events to track */
  filter?: (event: RuntimeEvent) => boolean;
}

/** Analytics event name of each runtime event. */
export const ANALYTICS_EVENT_NAMES: Readonly<Record<RuntimeEventType, string>> =
  {
    'persona:activated': 'Persona Activated',
    'runtime:load-unanalysed': 'Program Loaded Without Analysis',
    'workflow:inline': 'Inline Workflow Analysed or Saved',
    'hook:invoked': 'Lifecycle Hook Invoked',
    'persona:autonomous': 'Persona Loaded Autonomous',
    'persona:requirement-bypassed': 'Persona Requirement Bypassed',
    'persona:deactivated': 'Persona Deactivated',
    'persona:provider-failed': 'Persona Provider Failed',
    'persona:spawned': 'Persona Instances Spawned',
    'persona:variant-selected': 'Persona Variant Selected',
    'persona:args-refused': 'Persona Arguments Refused',
    'persona:instantiated': 'Agent Instantiated',
    'persona:slot-refused': 'Agent Instantiation Refused',
    'persona:retired': 'Agent Retired',
    'persona:despawned': 'Persona Instances Removed',
    'persona:swapped': 'Persona Swapped',
    'persona:context-trimmed': 'Persona Context Trimmed',
    'persona:images': 'Persona Images Sent',
    'persona:capability': 'Persona Capability',
    'persona:access': 'Persona Access Decision',
    'persona:lock-refused': 'Persona Lock Refused a Change',
    'approval:requested': 'Approval Requested',
    'approval:decided': 'Approval Decided',
    'persona:handover': 'Persona Handed Over',
    'team:handover': 'Team Handed Over',
    'persona:message': 'Persona Message Received',
    'persona:response': 'Persona Responded',
    'persona:contract-failed': 'Persona Contract Violated',
    'persona:stream-mode': 'Persona Stream Mode',
    'team:formed': 'Team Formed',
    'team:disbanded': 'Team Disbanded',
    'session:marker': 'Session Marker',
    'workflow:paused': 'Workflow Held',
    'team:delegated': 'Team Delegated Subject',
    'team:merge': 'Team Responses Merged',
    'team:custom-merge': 'Team Custom Merge',
    'persona:memory-view': 'Persona Memory View Changed',
    'persona:memory-managed': 'Persona Memory Managed',
    'persona:cache-hit': 'Persona Cache Hit',
    'persona:outcome': 'Persona Call Outcome',
    'persona:escalation': 'Persona Escalated on Low Confidence',
    'team:member-outcome': 'Team Member Outcome',
    'knowledge:shared': 'Knowledge Shared',
    'persona:memory-written': 'Persona Memory Written',
    'session:forgotten': 'Session Memory Erased',
    'team:debate-round': 'Team Debate Round',
    'router:selected': 'Router Selected a Target',
    'experiment:assigned': 'Experiment Assigned an Arm',
    'experiment:outcome': 'Experiment Arm Outcome',
    'state_machine:transition': 'State Machine Transition',
    'state_machine:completed': 'State Machine Completed',
    'state_machine:failed': 'State Machine Failed',
    'team:member-failed': 'Team Member Failed',
    'workflow:started': 'Workflow Started',
    'workflow:step': 'Workflow Step',
    'workflow:resumed': 'Workflow Resumed',
    'workflow:step-replayed': 'Workflow Step Replayed',
    'workflow:completed': 'Workflow Completed',
    'workflow:failed': 'Workflow Failed',
    'workflow:skipped': 'Workflow Skipped',
    'workflow:gate': 'Gate Evaluated',
    'workflow:retry': 'Step Retry Scheduled',
    'workflow:escalation': 'Step Escalated',
    'workflow:fallback': 'Workflow Fallback Used',
    'workflow:iteration-limit': 'Iteration Limit Reached',
    'command:executed': 'Command Executed',
    'command:failed': 'Command Failed',
    error: 'Runtime Error',
  };

/**
 * Analytics adapter for tracking runtime events
 *
 * Translates PCL runtime events into analytics events for
 * services like Segment, Mixpanel, Google Analytics, etc.
 *
 * @example
 * ```typescript
 * runtime.on(
 *   createAnalyticsAdapter({
 *     provider: { track: (event, properties) => segment.track({ event, properties }) },
 *     userId: 'user-123',
 *     filter: (event) => event.type.startsWith('workflow:'),
 *   })
 * );
 * ```
 */
export class AnalyticsAdapter {
  private readonly config: Required<Omit<AnalyticsAdapterConfig, 'filter'>> & {
    filter?: (event: RuntimeEvent) => boolean;
  };

  constructor(config: AnalyticsAdapterConfig) {
    this.config = {
      provider: config.provider,
      userId: config.userId ?? 'anonymous',
      globalProperties: config.globalProperties ?? {},
      filter: config.filter,
    };
  }

  /**
   * Get the event handler function
   */
  getHandler(): RuntimeEventHandler {
    return (event: RuntimeEvent) => this.handleEvent(event);
  }

  private async handleEvent(event: RuntimeEvent): Promise<void> {
    if (this.config.filter && !this.config.filter(event)) {
      return;
    }

    const { data } = describeRuntimeEvent(event);

    try {
      await this.config.provider.track(ANALYTICS_EVENT_NAMES[event.type], {
        ...this.config.globalProperties,
        ...data,
        eventType: event.type,
        userId: this.config.userId,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      console.error('[AnalyticsAdapter] Failed to track event:', error);
    }
  }
}

/**
 * Create an analytics adapter
 */
export function createAnalyticsAdapter(
  config: AnalyticsAdapterConfig
): RuntimeEventHandler {
  return new AnalyticsAdapter(config).getHandler();
}
