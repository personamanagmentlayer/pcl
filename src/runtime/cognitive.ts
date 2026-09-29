/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Cognitive vocabulary and session bounds
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The words a persona's cognitive settings accept, the bounds a session may
 * not exceed, and the two derivations that turn a setting into behaviour
 * (`CONTEXT_WINDOW_MESSAGES`, {@link languageName}).
 *
 * A leaf module on purpose: both the runtime and the command language read it,
 * and neither may import the other's implementation to get it. Before it
 * existed the command executor kept its own copies of these lists, and they
 * had already drifted — it accepted `merge=parallel`, which is not a merge
 * mode, and refused `merge=vote`, which is.
 *
 * @module @pcl/runtime/cognitive
 */

import type {
  ContextSize,
  MergeMode,
  OutputFormat,
  Tone,
  Verbosity,
} from '../types';
import type { Depth } from '../types';

/**
 * `depth=N` and `verbosity=N` are documented as numbers; the runtime uses
 * words. The order is the mapping, so a number and a word mean the same thing.
 */
export const DEPTH_BY_LEVEL: readonly Depth[] = [
  'shallow',
  'standard',
  'detailed',
  'thorough',
  'exhaustive',
];

export const VERBOSITY_BY_LEVEL: readonly Verbosity[] = [
  'minimal',
  'concise',
  'normal',
  'detailed',
  'verbose',
];

/** Every `Tone` of the language, as a set a command can test against. */
export const TONES: ReadonlySet<Tone> = new Set<Tone>([
  'formal',
  'professional',
  'friendly',
  'creative',
  'critical',
  'balanced',
  'concise',
  'direct',
  'casual',
  'socratic',
  'academic',
  'analytical',
]);

export const OUTPUT_FORMATS: ReadonlySet<OutputFormat> = new Set<OutputFormat>([
  'prose',
  'markdown',
  'json',
  'yaml',
  'code',
  'table',
  'RFC',
  'PRD',
  'ADR',
  'C4',
  'mermaid',
  'plantuml',
  'openapi',
  'executive',
  'minimal',
]);

/** Every merge mode `TeamInstance.mergeResponses` implements. */
export const MERGE_MODES: ReadonlySet<MergeMode> = new Set<MergeMode>([
  'primary',
  'consensus',
  'majority',
  'dissent',
  'compare',
  'append',
  'debate',
  'chain',
  'vote',
  'weighted',
  'roundrobin',
  'random',
]);

export const CONTEXT_SIZE_VALUES: ReadonlySet<ContextSize> =
  new Set<ContextSize>(['minimal', 'compact', 'standard', 'full']);

/**
 * Messages a persona keeps per `context` size. `standard` is the historical
 * bound (100), so a persona that never sets `context` behaves as before.
 */
export const CONTEXT_WINDOW_MESSAGES: Readonly<Record<ContextSize, number>> = {
  minimal: 2,
  compact: 10,
  standard: 100,
  full: 1000,
};

/**
 * Upper bound on `spawn N`, for the reason ADR-002 bounds every iteration:
 * each instance costs a full invocation on every message the team sends.
 */
export const SPAWN_LIMITS = { min: 1, max: 10 } as const;

/**
 * Name of a BCP-47 language tag, in English, or null when the tag names no
 * language the platform knows.
 *
 * Used both to validate `/persona lang=…` and to write the instruction, so a
 * tag that cannot be named is refused rather than pasted into a prompt — the
 * prompt is the only place the setting has an effect, and an unnamed tag has
 * none.
 */
export function languageName(tag: string): string | null {
  if (!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/.test(tag)) return null;
  try {
    const display = new Intl.DisplayNames(['en'], {
      type: 'language',
      fallback: 'none',
    });
    return display.of(tag) ?? null;
  } catch {
    return null;
  }
}
