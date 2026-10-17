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
import { dirname } from 'node:path';
import type * as AST from '../ast';
import { implementationsFrom } from '../capabilities/analysis-resolver';
import { desugarCapabilities } from '../compose/capability-desugar';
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
    // Including what the project implements, as `pcl check` asks it: a `fn`
    // whose file was deleted is refused here too (ADR-026 D5).
    const implementations = implementationsFrom(dirname(options.file));
    if (!implementations.ok) {
      return refuse('check', implementations.error, []);
    }
    const analysis = analyze(parsed.value.program, {
      source: options.file,
      ...(implementations.resolver
        ? { capabilityImplementations: implementations.resolver }
        : {}),
    });
    const errors = analysis.ok ? analysis.value.errors : analysis.error;
    if (errors.length > 0) {
      return refuse('check', first(errors), errors);
    }

    // The personas as the runtime knows them: a persona's `fn` is a capability
    // declaration plus a grant (ADR-026 D3), and swapping the raw parse would
    // hand over a persona whose `fn` the runtime cannot see.
    const { program } = desugarCapabilities(parsed.value.program);

    // Hot reload swaps personas, never declarations of capabilities. A signature
    // that changed would otherwise leave the persona validating arguments and
    // results against the shape the runtime loaded first — the file would say
    // one thing and the runtime enforce another, with nothing reported. So a
    // changed or new signature is refused, and the message says what does work.
    const drift = capabilityDrift(options.runtime, program.statements, '');
    if (drift !== null) return refuse('swap', drift, []);

    const personas = program.statements.filter(
      (statement): statement is AST.PersonaDeclaration =>
        statement.kind === 'PersonaDeclaration'
    );

    // Every declaration is swapped, or none is — one call, because the file is
    // the unit: a file that declares two personas and fails on the second must
    // not leave the runtime holding one new persona and one old one (ADR-008
    // D5), and the inherited-contract rule is checked against the whole batch,
    // so a file that adds a contract to a parent *and* binds it on each child
    // is accepted while either half alone is refused (ADR-010 D2).
    const planned = personas.filter((persona) =>
      options.runtime.getPersona(persona.id.name)
    );
    const result = options.runtime.replacePersonas(planned);
    if (!result.ok) {
      return refuse('swap', result.error.message, []);
    }

    // A swap that changed nothing is not reported as one.
    const swapped = result.value.filter(isChange);
    for (const swap of swapped) options.onSwap?.(swap);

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
    // A parent whose own declared values are untouched can still change what
    // its descendants are: rebuilding them is the change (ADR-010 D7).
    swap.children.length > 0 ||
    swap.from !== swap.to
  );
}

function first(errors: readonly PCLError[]): string {
  return errors[0]?.message ?? 'unknown error';
}

/** A capability declaration as a comparable value: its shapes, spans dropped. */
function signatureOf(decl: AST.CapabilityDeclaration): string {
  return JSON.stringify([decl.input, decl.output], (key, value: unknown) =>
    key === 'span' ? undefined : value
  );
}

/**
 * The first capability this file declares differently from the runtime, as the
 * refusal to print, or null when every signature is the one already loaded.
 */
function capabilityDrift(
  runtime: Runtime,
  statements: readonly AST.Statement[],
  namespace: string
): string | null {
  for (const statement of statements) {
    if (statement.kind === 'ModuleDeclaration') {
      const module = statement as AST.ModuleDeclaration;
      const name = module.id.parts.map((part) => part.name).join('::');
      const inner = capabilityDrift(
        runtime,
        module.body,
        namespace === '' ? name : `${namespace}::${name}`
      );
      if (inner !== null) return inner;
      continue;
    }
    if (statement.kind !== 'CapabilityDeclaration') continue;

    const decl = statement as AST.CapabilityDeclaration;
    const name =
      namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`;
    const loaded = runtime.getCapabilityDeclaration(name);
    const spelled = decl.spelling === 'fn' ? 'fn' : 'capability';
    if (loaded === null) {
      return `${spelled} "${name}" is new in this file. Hot reload swaps personas, not capability declarations — restart the run to load it.`;
    }
    if (signatureOf(loaded) !== signatureOf(decl)) {
      return `${spelled} "${name}" changed its signature. Hot reload swaps personas, not capability declarations, and the runtime would keep validating against the old shape — restart the run to load it.`;
    }
  }
  return null;
}
