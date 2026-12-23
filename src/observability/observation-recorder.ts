/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the producer of `pcl.observation.v1` lines (ADR-067 D2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Subscribed to a runtime's events, it writes one line per verified outcome:
 *
 *   - `persona:outcome` decided by a pinned route table → `kind: "route"`
 *     (the table's subject, the request's topic, the provider the rule chose);
 *   - `persona:outcome` with a measured confidence → `kind: "confidence"`;
 *   - `team:member-outcome` → `kind: "member"`;
 *   - `experiment:outcome` → `kind: "arm"`.
 *
 * Nothing else: no prompt, no answer, no caller, no digest of any of them
 * (security review C8). A line it cannot write is not dropped in silence: the
 * recorder stops, keeps the error, and `failed()` says so — the CLI turns it
 * into a refusal and a non-zero exit, because a set of observations with holes
 * in it biases every table fitted from it (parity ADR-029 D18).
 *
 * @module @pcl/observability/observation-recorder
 */

import type { RuntimeEvent } from '../runtime';
import {
  OBSERVATION_FORMAT,
  observationLine,
  type Observation,
  type ObservationSource,
} from './observations';

/** Where lines go: a file the CLI opened, or a host's own store. */
export interface ObservationSink {
  /** Writes one line, synchronously; throws when it cannot. */
  write(line: string): void;
}

export class ObservationRecorder {
  private error: Error | null = null;
  private written = 0;

  constructor(
    private readonly sink: ObservationSink,
    /** `run` for a real run, `eval` for a replay of scripted answers. */
    private readonly source: ObservationSource = 'run'
  ) {}

  /** The handler to pass to `runtime.on`. */
  readonly record = (event: RuntimeEvent): void => {
    if (this.error !== null) return;
    for (const observation of this.observationsOf(event)) {
      try {
        this.sink.write(observationLine(observation));
        this.written++;
      } catch (caught) {
        this.error =
          caught instanceof Error ? caught : new Error(String(caught));
        return;
      }
    }
  };

  /** The write that failed, or null. Once set, nothing more is written. */
  failed(): Error | null {
    return this.error;
  }

  /** Lines written so far. */
  count(): number {
    return this.written;
  }

  private observationsOf(event: RuntimeEvent): Observation[] {
    const base = { format: OBSERVATION_FORMAT, source: this.source } as const;
    switch (event.type) {
      case 'persona:outcome': {
        const out: Observation[] = [];
        if (event.route !== null && event.provider !== null) {
          out.push({
            ...base,
            kind: 'route',
            subject: event.route.subject,
            ...(event.route.topic !== null && { key: event.route.topic }),
            candidate: event.provider,
            outcome: event.outcome,
          });
        }
        if (event.confidenceBp !== null && event.provider !== null) {
          out.push({
            ...base,
            kind: 'confidence',
            subject: event.declared,
            provider: event.provider,
            confidenceBp: event.confidenceBp,
            outcome: event.outcome,
          });
        }
        return out;
      }
      case 'team:member-outcome':
        return [
          {
            ...base,
            kind: 'member',
            subject: event.team,
            candidate: event.member,
            outcome: event.outcome,
          },
        ];
      case 'experiment:outcome':
        return [
          {
            ...base,
            kind: 'arm',
            subject: event.experiment,
            arm: event.arm,
            outcome: event.outcome,
            ...(event.tokens !== undefined && { tokens: event.tokens }),
          },
        ];
      default:
        return [];
    }
  }
}
