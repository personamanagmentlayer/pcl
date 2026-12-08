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
import type { InterfaceReplacement, PersonaSwap, Runtime } from '../runtime';
import { lookupsFromProgram } from '../compose/capability-desugar';
import { runKey } from '../compose/capability-identity';
import type { PCLError } from '../types';
import { formatOf, parseFile } from './index';
import { loadProgramFile } from './program-loader';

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
  let stopped = false;
  const watchers = new Map<string, FSWatcher>();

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

    // `pcl check`'s loader, in the same order: a file that would be refused
    // on disk must be refused here, or hot reload becomes the way to load
    // something the compiler rejects. Its imports are resolved and checked,
    // and every file it imports is watched too (ADR-037 D10); what the
    // project implements is asked as `pcl check` asks it (ADR-026 D5).
    if (formatOf(options.file) === null) {
      const refused = parseFile(source, options.file);
      const errors = refused.ok ? [] : refused.error;
      return refuse('parse', first(errors), errors);
    }
    const loaded = loadProgramFile(options.file, source);
    watchFiles(
      loaded.files
        .filter((loadedFile) => loadedFile !== loaded.entry)
        .map((loadedFile) => loadedFile.file)
    );

    const unread = loaded.files.flatMap((loadedFile) =>
      loadedFile.analysed ? [] : loadedFile.errors
    );
    if (unread.length > 0) return refuse('parse', first(unread), unread);
    const errors = loaded.files.flatMap((loadedFile) => loadedFile.errors);
    if (errors.length > 0) return refuse('check', first(errors), errors);

    // The personas as the runtime knows them: a persona's `fn` is a capability
    // declaration plus a grant (ADR-026 D3), and swapping the raw parse would
    // hand over a persona whose `fn` the runtime cannot see. Every file of the
    // closure, so a parent edited in an imported file reaches its children.
    const program = loaded.program;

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
    // An interface the file changes reaches its implementers in the same
    // batch (ADR-040, ADR-010 A1): installed with the personas, or not at all.
    const interfaces = changedInterfaces(options.runtime, program);
    const result = options.runtime.replacePersonas(planned, '', interfaces);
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

  const onChange = () => {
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
  };

  /**
   * Watches the entry and exactly `files` — what it imports, as the last
   * load found them. An import added starts being watched on the save that adds
   * it; one removed stops.
   */
  const watchFiles = (files: readonly string[]): void => {
    if (stopped) return;
    const wanted = new Set(files);
    for (const [file, existing] of watchers) {
      if (wanted.has(file) || file === options.file) continue;
      existing.close();
      watchers.delete(file);
    }
    for (const file of wanted) {
      if (watchers.has(file)) continue;
      try {
        watchers.set(file, watch(file, onChange));
      } catch (error) {
        // A path that cannot be watched is reported, not thrown: the caller
        // asked for a watcher, not for a crash.
        options.onRefused?.({
          stage: 'read',
          message: error instanceof Error ? error.message : String(error),
          errors: [],
        });
      }
    }
  };

  try {
    watchers.set(options.file, watch(options.file, onChange));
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
      stopped = true;
      clearTimeout(timer);
      for (const existing of watchers.values()) existing.close();
      watchers.clear();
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

/** A declaration as a comparable value, spans dropped. */
function comparable(value: unknown): string {
  return JSON.stringify(value, (key, entry: unknown) =>
    key === 'span' ? undefined : entry
  );
}

/**
 * The interfaces of the reloaded program that differ from the loaded ones —
 * in their requirements, their `extends`, or the `fn`s they provide. An
 * unchanged interface is not handed over: rebuilding its implementers would
 * refuse a save because of a locked implementer the save never touched.
 */
function changedInterfaces(
  runtime: Runtime,
  program: AST.Program
): readonly InterfaceReplacement[] {
  const lookups = lookupsFromProgram(program);
  const changed: InterfaceReplacement[] = [];
  const walk = (
    statements: readonly AST.Statement[],
    namespace: string
  ): void => {
    for (const statement of statements) {
      if (statement.kind === 'ModuleDeclaration') {
        const name = (statement as AST.ModuleDeclaration).id.name;
        walk(
          (statement as AST.ModuleDeclaration).body,
          namespace === '' ? name : `${namespace}::${name}`
        );
        continue;
      }
      if (statement.kind !== 'InterfaceDeclaration') continue;
      const declaration = statement as AST.InterfaceDeclaration;
      const capabilities = lookups.interfaceCapabilities(declaration);
      // By canonical key: a module's interface is not the top-level one of
      // its name (ADR-041 D4).
      const loaded = runtime.getInterface(
        namespace === ''
          ? declaration.id.name
          : `${namespace}::${declaration.id.name}`
      );
      if (
        loaded !== null &&
        comparable([loaded.declaration, loaded.capabilities]) ===
          comparable([declaration, capabilities])
      ) {
        continue;
      }
      changed.push({ declaration, capabilities });
    }
  };
  walk(program.statements, '');
  return changed;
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
      const name = module.id.name;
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
    // By implementation key: an interface's `search` and an override of it
    // are two declarations, either of which may be new (ADR-040).
    const name = runKey(namespace === '' ? [] : namespace.split('::'), decl);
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
