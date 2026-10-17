/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The CLI is the only thing that reads implementations off the disk
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-026 D4. Two surfaces build a runtime that may invoke a capability —
 * `pcl run` and `pcl repl` / `pcl <command>` — and both need the same three
 * steps: find the project, load what it implements, union it with anything the
 * host passed in. One function, so the two cannot drift into two policies.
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
  loadProjectCapabilities,
  unionCapabilities,
  CapabilityImplementationError,
} from '../../capabilities';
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
   * Given, only the capabilities it declares are loaded, so no module nobody
   * declared is imported. Absent (a REPL whose files come later), the folder's
   * top-level files are loaded.
   */
  readonly program?: Program;
  /** Handlers the embedding host wired by hand; unioned, never overridden. */
  readonly host?: ReadonlyMap<string, CapabilityHandler>;
  /** Where a subprocess's stderr goes. */
  readonly log: (line: string) => void;
}): Promise<
  | { readonly capabilities: ReadonlyMap<string, CapabilityHandler> }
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
    };
  }

  const load = await loadProjectCapabilities({
    resolver,
    ...(options.program
      ? { names: declaredCapabilityNames(options.program) }
      : {}),
    onStderr: ({ capability, persona, text }) => {
      for (const line of text.split('\n')) {
        if (line.trim() !== '') {
          options.log(`capability ${capability} (${persona}): ${line}`);
        }
      }
    },
  });

  if (load.failures.length > 0) {
    return {
      error: load.failures
        .map((failure) => `[${failure.reason}] ${failure.message}`)
        .join('\n'),
    };
  }

  try {
    return {
      capabilities: unionCapabilities(load.handlers, options.host ?? NONE),
    };
  } catch (error) {
    return { error: messageOf(error) };
  }
}

function messageOf(error: unknown): string {
  if (error instanceof CapabilityImplementationError) return error.message;
  return error instanceof Error ? error.message : String(error);
}
