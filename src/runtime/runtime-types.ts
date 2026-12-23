/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Runtime Types
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Type-only view of the runtime's own types, for modules that must not import
 * the runtime's implementation (`snapshot.ts`, `team-edge-cases.ts`).
 *
 * It used to **redeclare** them, and the copies had drifted: `PersonaConfig.tone`
 * listed five of the twelve tones, `TeamState` carried a `mergeStrategy` field
 * the runtime does not have, and `WorkflowState` had four of its fifteen
 * members. `SnapshotManager` was therefore typed against a runtime that does
 * not exist — it could not have accepted a real `PersonaState`. Re-exporting
 * makes drift impossible: there is one declaration, in `./index`.
 *
 * `export type` only, so nothing is imported at run time and the cycle
 * (`snapshot` → here → `index`) never exists outside the type checker.
 *
 * @packageDocumentation
 * @module @pcl/runtime/runtime-types
 */

export type {
  Message,
  MessageMetadata,
  PersonaConfig,
  PersonaConstraint,
  PersonaMemory,
  PersonaState,
  PersonaStats,
  Response,
  ResponseMetadata,
  TeamConfig,
  TeamState,
  TeamStats,
  WorkflowState,
  WorkflowStatus,
  WorkflowStepState,
} from './index';

/**
 * What a member needs to offer to be driven by the team helpers: the real
 * `PersonaInstance` satisfies it, and a test double can too without carrying
 * providers, contracts and memory.
 */
export interface PersonaInstance {
  process(
    message: import('./index').Message
  ): Promise<import('./index').Response>;
  getState(): import('./index').PersonaState;
}

/** A team member, as `TeamState.members` identifies one. */
export interface TeamMember {
  readonly id: string;
  readonly name: string;
}
