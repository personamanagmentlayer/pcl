/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — what PCL's own command language may ask of a runtime (ADR-080 D6)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * An inline workflow (`workflow A -> B [as X]`) is analysed in the runtime's
 * context and saved as an inline workflow. Neither is part of the public
 * API: a host loads programs it analysed, and the command language is PCL's.
 * The runtime registers its handle here when it is built; this module is
 * re-exported by no entry point of the package, so only PCL's code reaches
 * it (`tests/compose/analysed.test.ts` holds that for the analysis mark, and
 * `tests/runtime/inline-workflows.test.ts` for this handle).
 *
 * @module pcl/runtime/internal
 */

import type * as AST from '../ast';
import type { Result } from '../types';

export interface RuntimeInternals {
  /**
   * Analyses `declaration` in the runtime's context (D6): on success it is
   * marked, and `runWorkflow` and `saveInlineWorkflow` accept it while the
   * runtime's declarations stay as they were (I1).
   */
  analyseInContext(
    declaration: AST.WorkflowDeclaration,
    intent: { readonly save: boolean }
  ): Result<void, Error>;
  /** Saves an inline workflow analysed in context (I4, B2, B4). */
  saveInlineWorkflow(
    declaration: AST.WorkflowDeclaration
  ): Result<{ readonly replaced: boolean }, Error>;
  /**
   * Why a command may not save a workflow under `name` (I4): a loaded
   * program's workflow, a persona, a team or a router — or null.
   * `workflow import` asks it before each save.
   */
  saveNameRefusal(name: string): string | null;
}

/** Runtime → its internal handle. Written by the runtime's constructor only. */
export const RUNTIME_INTERNALS = new WeakMap<object, RuntimeInternals>();
