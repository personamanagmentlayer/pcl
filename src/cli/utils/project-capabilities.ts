/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The CLI is the only thing that reads implementations off the disk
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-026 D4. Three surfaces build a runtime that may invoke a capability —
 * `pcl run`, `pcl repl` / `pcl <command>` and `pcl serve mcp` (ADR-033) — and
 * all need the same three steps: find the project, load what it implements,
 * union it with anything the host passed in. One function, so they cannot
 * drift into separate policies.
 *
 * `pcl eval` is deliberately absent, and must stay absent: its capability
 * results are **scripted** (ADR-013 D9, ADR-026 D8), which is what keeps an
 * offline replay deterministic and keyless. Wiring the project in there would
 * make a replay depend on the machine it runs on.
 *
 * @module @pcl/cli/utils/project-capabilities
 */

import type { Program } from '../../ast';
import {
  createProjectCapabilityResolver,
  declaredCapabilityNames,
  declaredMergeStrategyNames,
  declaredResolverIds,
  loadProjectCapabilities,
  loadProjectResolvers,
  unionCapabilities,
  CapabilityImplementationError,
} from '../../capabilities';
import { ResolverRegistry } from '../../access/resolver-registry';
import type { CapabilityHandler } from '../../runtime/capabilities';

/** An empty map, shared: no project is not an error, it is no implementations. */
const NONE: ReadonlyMap<string, CapabilityHandler> = new Map();

/**
 * The capability handlers a run should be given, or the refusal to print.
 *
 * Returns `{ error }` rather than throwing, so each command reports in its own
 * voice and with its own exit code. A load failure is always an error: a run
 * that started with a broken implementation would reach it in the middle of a
 * model send, and the author would read a capability refusal instead of the
 * defect in their own file.
 */
export async function openProjectCapabilities(options: {
  /** Where to look for the project from — the `.pcl`'s own directory. */
  readonly from: string;
  /**
   * The parsed program, when there is one.
   *
   * Given, only the capabilities it declares and the merge strategies its
   * teams name are loaded, so no module nobody declared is imported. Absent (a REPL whose files come later), the folder's
   * top-level files are loaded.
   */
  readonly program?: Program;
  /** Handlers the embedding host wired by hand; unioned, never overridden. */
  readonly host?: ReadonlyMap<string, CapabilityHandler>;
  /** Where a subprocess's stderr goes. */
  readonly log: (line: string) => void;
}): Promise<
  | {
      readonly capabilities: ReadonlyMap<string, CapabilityHandler>;
      /**
       * The project's resource resolvers (`capabilities/<id>.resolver.*`,
       * ADR-015 A17), for `createRuntime({ projectResolvers })`. Empty
       * outside a project.
       */
      readonly resolvers: ResolverRegistry;
    }
  | { readonly error: string }
> {
  let resolver;
  try {
    resolver = createProjectCapabilityResolver(options.from);
  } catch (error) {
    // A malformed `capabilities.dir`, or an unreadable `pcl.json`.
    return { error: messageOf(error) };
  }

  if (resolver === null) {
    return {
      capabilities: options.host ?? NONE,
      resolvers: new ResolverRegistry(),
    };
  }

  const load = await loadProjectCapabilities({
    resolver,
    // Capabilities and custom merge strategies live in one folder and one map
    // (ADR-028): a run loads both, and nothing either does not name.
    ...(options.program
      ? {
          names: [
            ...declaredCapabilityNames(options.program),
            ...declaredMergeStrategyNames(options.program),
          ],
        }
      : {}),
    onStderr: ({ capability, persona, text }) => {
      for (const line of text.split('\n')) {
        if (line.trim() !== '') {
          options.log(`capability ${capability} (${persona}): ${line}`);
        }
      }
    },
  });

  // Resolvers from the same folder, through the same loaders (A17): the ids
  // the program names, or the folder's own when no program is known yet.
  const resolvers = await loadProjectResolvers({
    resolver,
    ...(options.program ? { ids: declaredResolverIds(options.program) } : {}),
    onStderr: ({ capability, persona, text }) => {
      for (const line of text.split('\n')) {
        if (line.trim() !== '') {
          options.log(`resolver ${capability} (${persona}): ${line}`);
        }
      }
    },
  });

  const failures = [...load.failures, ...resolvers.failures];
  if (failures.length > 0) {
    return {
      error: failures
        .map((failure) => `[${failure.reason}] ${failure.message}`)
        .join('\n'),
    };
  }

  try {
    return {
      capabilities: unionCapabilities(load.handlers, options.host ?? NONE),
      resolvers: resolvers.resolvers,
    };
  } catch (error) {
    return { error: messageOf(error) };
  }
}

/**
 * Loads into `into` the implementations a program declares that a folder
 * load could not know of: an interface's `fn` and an override live in
 * `capabilities/<Owner>/<name>.*` (ADR-040), and the folder load reads the
 * top level only — subfolders also hold helper modules that are not
 * capabilities. Called by a session before it loads a file, so the program's
 * own keys are what decide which subfolder files are imported, and nothing
 * else is.
 *
 * Returns the refusal to print, or null when every key is loaded or has no
 * file (the runtime then refuses the persona at load, naming the key).
 */
export async function loadDeclaredCapabilities(options: {
  readonly from: string;
  readonly program: Program;
  readonly into: Map<string, CapabilityHandler>;
  readonly log: (line: string) => void;
}): Promise<string | null> {
  let resolver;
  try {
    resolver = createProjectCapabilityResolver(options.from);
  } catch (error) {
    return messageOf(error);
  }
  if (resolver === null) return null;

  const missing = declaredCapabilityNames(options.program).filter(
    (key) => !options.into.has(key)
  );
  if (missing.length === 0) return null;

  const load = await loadProjectCapabilities({
    resolver,
    names: missing,
    onStderr: ({ capability, persona, text }) => {
      for (const line of text.split('\n')) {
        if (line.trim() !== '') {
          options.log(`capability ${capability} (${persona}): ${line}`);
        }
      }
    },
  });
  if (load.failures.length > 0) {
    return load.failures
      .map((failure) => `[${failure.reason}] ${failure.message}`)
      .join('\n');
  }
  for (const [key, handler] of load.handlers) options.into.set(key, handler);
  return null;
}

function messageOf(error: unknown): string {
  if (error instanceof CapabilityImplementationError) return error.message;
  return error instanceof Error ? error.message : String(error);
}
