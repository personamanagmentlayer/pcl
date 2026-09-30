/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Hot reload from a file (ADR-008, ROADMAP 8.4)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Watch a persona source, and on every save: read it, **parse it, analyse it**,
 * and swap the personas it declares into a live runtime. The order is the point
 * — a file that would not pass `pcl check` never reaches the runtime, and the
 * personas already loaded keep running exactly as they were.
 *
 * It lives in the loader, not the runtime: reading files is the loader's job,
 * and a runtime that opened a watcher of its own would be a runtime that
 * touches the file system. The host decides whether to start one and on which
 * path.
 *
 * Nothing here is reachable from a command. A session that could point a
 * watcher at a path would be a session that reads arbitrary files (ADR-007 D7);
 * the path comes from the host — a CLI flag, or a call from application code.
 *
 * @module @pcl/loader/hot-reload
 */

import { watch, type FSWatcher } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type * as AST from '../ast';
import type { PersonaSwap, Runtime } from '../runtime';
import { analyze } from '../semantic';
import type { PCLError } from '../types';
import { parseFile } from './index';

/** Milliseconds of quiet before a change is acted on. */
export const HOT_RELOAD_DEBOUNCE_MS = 50;

export interface HotReloadOptions {
  /** Runtime whose personas are replaced. */
  readonly runtime: Runtime;
  /** File to watch. Resolved by the caller; the watcher does not interpret it. */
  readonly file: string;
  /** One call per persona actually swapped. */
  readonly onSwap?: (swap: PersonaSwap) => void;
  /**
   * The file changed and was refused: it does not parse, does not check, or a
   * declaration could not be built. Nothing was swapped.
   */
  readonly onRefused?: (reason: HotReloadRefusal) => void;
  /** A change that swapped nothing because no declaration differed. */
  readonly onUnchanged?: () => void;
  /** Quiet period before acting. Default {@link HOT_RELOAD_DEBOUNCE_MS}. */
  readonly debounceMs?: number;
}

export interface HotReloadRefusal {
  readonly stage: 'read' | 'parse' | 'check' | 'swap';
  readonly message: string;
  readonly errors: readonly PCLError[];
}

export interface HotReloader {
  /** Re-reads the file now, as a save would. Returns what it did. */
  reload(): Promise<HotReloadOutcome>;
  stop(): void;
}

export type HotReloadOutcome =
  | { readonly ok: true; readonly swapped: readonly PersonaSwap[] }
  | { readonly ok: false; readonly refused: HotReloadRefusal };

/**
 * Starts watching `file`. Every save re-reads it and swaps what changed.
 *
 * The watcher is debounced: an editor writing a file often emits several
 * events, and each one would otherwise recompile and re-swap. It never throws
 * from the watch callback — a hot reload that killed the process on a
 * half-written file would be worse than no hot reload.
 */
export function createHotReloader(options: HotReloadOptions): HotReloader {
  const debounceMs = options.debounceMs ?? HOT_RELOAD_DEBOUNCE_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let watcher: FSWatcher | null = null;

  const reload = async (): Promise<HotReloadOutcome> => {
    let source: string;
    try {
      source = await readFile(options.file, 'utf8');
    } catch (error) {
      return refuse(
        'read',
        error instanceof Error ? error.message : String(error),
        []
      );
    }

    const parsed = parseFile(source, options.file);
    if (!parsed.ok) {
      return refuse('parse', first(parsed.error), parsed.error);
    }
    if (parsed.value.errors.length > 0) {
      return refuse('parse', first(parsed.value.errors), parsed.value.errors);
    }

    // The second phase of `pcl check`, in the same order. A file that would be
    // refused on disk must be refused here, or hot reload becomes the way to
    // load something the compiler rejects.
    const analysis = analyze(parsed.value.program);
    const errors = analysis.ok ? analysis.value.errors : analysis.error;
    if (errors.length > 0) {
      return refuse('check', first(errors), errors);
    }

    const personas = parsed.value.program.statements.filter(
      (statement): statement is AST.PersonaDeclaration =>
        statement.kind === 'PersonaDeclaration'
    );

    // Every declaration is swapped, or none is. A file that declares two
    // personas and fails on the second would otherwise leave the runtime
    // holding one new persona and one old one — a state the file never
    // described (ADR-008 D5).
    const planned = personas.filter((persona) =>
      options.runtime.getPersona(persona.id.name)
    );
    for (const persona of planned) {
      const check = options.runtime.canReplacePersona(persona);
      if (!check.ok) {
        return refuse('swap', check.error.message, []);
      }
    }

    const swapped: PersonaSwap[] = [];
    for (const persona of planned) {
      const result = options.runtime.replacePersona(persona);
      if (!result.ok) {
        // Unreachable after the dry run above; kept because "unreachable" is
        // not a reason to corrupt a runtime silently.
        return refuse('swap', result.error.message, []);
      }
      // A swap that changed nothing is not reported as one.
      if (isChange(result.value)) {
        swapped.push(result.value);
        options.onSwap?.(result.value);
      }
    }

    if (swapped.length === 0) options.onUnchanged?.();
    return { ok: true, swapped };
  };

  const refuse = (
    stage: HotReloadRefusal['stage'],
    message: string,
    errors: readonly PCLError[]
  ): HotReloadOutcome => {
    const refusal = { stage, message, errors };
    options.onRefused?.(refusal);
    return { ok: false, refused: refusal };
  };

  try {
    watcher = watch(options.file, () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        // One reload at a time: a save during a reload would interleave two
        // swaps of the same persona.
        if (running) return;
        running = true;
        void reload()
          .catch((error: unknown) => {
            options.onRefused?.({
              stage: 'read',
              message: error instanceof Error ? error.message : String(error),
              errors: [],
            });
          })
          .finally(() => {
            running = false;
          });
      }, debounceMs);
    });
  } catch (error) {
    // A path that cannot be watched is reported, not thrown: the caller asked
    // for a watcher, not for a crash.
    options.onRefused?.({
      stage: 'read',
      message: error instanceof Error ? error.message : String(error),
      errors: [],
    });
  }

  return {
    reload,
    stop() {
      clearTimeout(timer);
      watcher?.close();
      watcher = null;
    },
  };
}

/** True when a swap did anything an operator would want to hear about. */
function isChange(swap: PersonaSwap): boolean {
  return (
    swap.changed.length > 0 ||
    swap.overridden.length > 0 ||
    swap.from !== swap.to
  );
}

function first(errors: readonly PCLError[]): string {
  return errors[0]?.message ?? 'unknown error';
}
