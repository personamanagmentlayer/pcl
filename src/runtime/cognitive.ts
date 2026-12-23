/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Cognitive vocabulary and session bounds
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The words a persona's cognitive settings accept, the bounds a session may not
 * exceed, and the two derivations that turn a setting into behaviour
 * (`CONTEXT_WINDOW_MESSAGES`, {@link languageName}).
 *
 * The vocabularies are **re-exported from `../types`**, never restated. They
 * were restated once, and the copy was wrong within a day: `TONE_SET` here listed
 * twelve of the twenty-four tones `Tone` declares, so `tone: rigorous` — which
 * the shipped examples use and the LSP offers in completion — was refused by
 * the command language. A closed vocabulary must have exactly one
 * declaration, and it is the one its type is built from.
 *
 * A leaf module on purpose: both the runtime and the command language read it,
 * and neither may import the other's implementation to get it. Before it
 * existed the command executor kept its own copies, and they had already
 * drifted — it accepted `merge=parallel`, which is not a merge mode, and
 * refused `merge=vote`, which is.
 *
 * @module @pcl/runtime/cognitive
 */

import {
  CONTEXT_SIZES,
  DEPTH_LEVELS,
  MERGE_MODES as MERGE_MODE_LIST,
  OUTPUT_FORMATS as OUTPUT_FORMAT_LIST,
  TONES as TONE_LIST,
  VERBOSITY_LEVELS,
} from '../types';
import type {
  ContextSize,
  Depth,
  MergeMode,
  OutputFormat,
  Tone,
  Verbosity,
} from '../types';

/**
 * `depth=N` and `verbosity=N` are documented as numbers; the runtime uses
 * words. The order is the mapping, so a number and a word mean the same thing.
 */
export const DEPTH_BY_LEVEL: readonly Depth[] = DEPTH_LEVELS;

export const VERBOSITY_BY_LEVEL: readonly Verbosity[] = VERBOSITY_LEVELS;

/** Every `Tone` of the language, as a set a command can test against. */
export const TONE_SET: ReadonlySet<Tone> = new Set(TONE_LIST);

export const OUTPUT_FORMAT_SET: ReadonlySet<OutputFormat> = new Set(
  OUTPUT_FORMAT_LIST
);

/** Every merge mode `TeamInstance.mergeResponses` implements. */
export const MERGE_MODE_SET: ReadonlySet<MergeMode> = new Set(MERGE_MODE_LIST);

export const CONTEXT_SIZE_VALUES: ReadonlySet<ContextSize> = new Set(
  CONTEXT_SIZES
);

/**
 * The persona settings a **session** may change, by command.
 *
 * Everything else in a `PersonaConfig` comes from the declaration and can only
 * change by editing the file. The list exists so a hot swap can tell a setting
 * an operator chose from a setting the file states — without that distinction a
 * reload either silently undoes every command, or silently ignores the file
 * (ADR-008 D2).
 */
export const SESSION_SETTABLE_KEYS = [
  'tone',
  'depth',
  'verbosity',
  'outputFormat',
  'language',
  'contextSize',
] as const;

export type SessionSettableKey = (typeof SESSION_SETTABLE_KEYS)[number];

/**
 * Upper bound on `spawn N`, for the reason ADR-002 bounds every iteration:
 * each instance costs a full invocation on every message the team sends.
 */
export const SPAWN_LIMITS = { min: 1, max: 10 } as const;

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
