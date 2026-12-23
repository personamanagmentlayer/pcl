/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The project's implementations become the map the runtime is given
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-026 D4: `RuntimeConfig.capabilities` is populated from the project, in
 * **union** with whatever the host wired by hand. A collision between the two
 * is an error and not a precedence, for the reason ADR-026 refuses to arbitrate
 * two files for one name: a precedence nobody wrote is a decision nobody made,
 * and the loser would be the one the author was looking at.
 *
 * Only the CLI calls this. The library never reads the disk on its own — a host
 * embedding PCL passes `createRuntime({ capabilities })` and decides for itself
 * what may run.
 *
 * Failures are **collected**, not thrown one at a time: an author with three
 * broken implementations should see three messages, not go round the loop three
 * times. The caller refuses to run when the list is non-empty, which is where
 * fail-closed happens — this function reports, it does not decide.
 *
 * @module @pcl/capabilities/load
 */

import type { CapabilityHandler } from '../runtime/capabilities';
import {
  ResolverRegistry,
  type ResolverVerdict,
  type ResourceResolver,
} from '../access/resolver-registry';
import {
  builtinResolverKinds,
  DEFAULT_RESOLVER_TIMEOUT_MS,
} from '../access/vocabulary';
import {
  CapabilityImplementationError,
  type CapabilityImplementationFailure,
} from './errors';
import { loadEsmCapability } from './esm-loader';
import {
  implementationKindOf,
  type ProjectCapabilityResolver,
} from './project-resolver';
import {
  createSubprocessCapability,
  readSubprocessDescriptor,
} from './subprocess';

/** One implementation that could not be loaded, and why. */
export interface CapabilityLoadFailure {
  readonly capability: string;
  readonly reason: CapabilityImplementationFailure;
  readonly message: string;
}

/** What the project implements, and what it got wrong. */
export interface ProjectCapabilityLoad {
  /** Ready handlers, by declared name. */
  readonly handlers: ReadonlyMap<string, CapabilityHandler>;
  /** Everything refused at load. Non-empty means: do not run. */
  readonly failures: readonly CapabilityLoadFailure[];
}

/**
 * Loads the project's capability implementations.
 *
 * `names`, when given, restricts loading to the capabilities a program actually
 * declares — `pcl run` knows them, having parsed the file, and passing them
 * means no module is imported that nothing declared. `pcl session` cannot know
 * them, since its files are loaded (and swapped) after the runtime exists, so
 * it loads the folder: every top-level file there is an implementation by its
 * own placement.
 */
export async function loadProjectCapabilities(options: {
  readonly resolver: ProjectCapabilityResolver;
  readonly onStderr: (event: {
    readonly capability: string;
    readonly persona: string;
    readonly text: string;
  }) => void;
  readonly names?: Iterable<string>;
}): Promise<ProjectCapabilityLoad> {
  const { resolver } = options;
  const wanted =
    options.names === undefined
      ? resolver.implementedNames()
      : [...new Set(options.names)].sort();

  const handlers = new Map<string, CapabilityHandler>();
  const failures: CapabilityLoadFailure[] = [];

  for (const name of wanted) {
    let found: readonly string[];
    try {
      found = resolver.resolve(name);
    } catch (error) {
      failures.push(describe(name, error));
      continue;
    }

    // Nothing found is not a failure here: a `capability` is implemented by the
    // host, and ADR-026 D5 is the analyzer's refusal, with the candidate paths
    // in its message. Reporting it twice, in two vocabularies, would not help.
    if (found.length === 0) continue;

    if (found.length > 1) {
      failures.push({
        capability: name,
        reason: 'ambiguous',
        message:
          `"${name}" has ${found.length} implementations — ${found.join(', ')}. ` +
          `Exactly one file implements one name; which of these wins is not a question this resolves for you`,
      });
      continue;
    }

    const file = found[0]!;
    try {
      handlers.set(
        name,
        implementationKindOf(file) === 'subprocess'
          ? createSubprocessCapability(
              name,
              readSubprocessDescriptor(name, file),
              { cwd: resolver.dir, onStderr: options.onStderr }
            )
          : await loadEsmCapability(name, file)
      );
    } catch (error) {
      failures.push(describe(name, error));
    }
  }

  return { handlers, failures };
}

/** The project's resource resolvers, and what it got wrong (ADR-015 A17). */
export interface ProjectResolverLoad {
  readonly resolvers: ResolverRegistry;
  readonly failures: readonly CapabilityLoadFailure[];
}

/**
 * Loads the project's resource resolvers — `capabilities/<id>.resolver.*` —
 * through the **same** loaders a capability uses (ESM module, `.cap.json`
 * subprocess protocol) and the same confinement (ADR-026 D6, D7).
 *
 * A resolver module's default export is called as a capability's is, with the
 * request's data and `{ persona, signal }`, and must answer
 * `{ verdict: 'allow' | 'deny', evidence? }`; the runtime validates the answer
 * and denies on anything else. Over the subprocess protocol the request is the
 * `arguments` object and the `capability` field carries the resolver id.
 *
 * An id a shipped resolver already owns is a failure, not an override: a
 * project cannot replace `fs.realpath-inside-root` (A17).
 */
export async function loadProjectResolvers(options: {
  readonly resolver: ProjectCapabilityResolver;
  /** Restrict to the ids a program names; absent, the folder's own ids. */
  readonly ids?: Iterable<string>;
  readonly onStderr: (event: {
    readonly capability: string;
    readonly persona: string;
    readonly text: string;
  }) => void;
}): Promise<ProjectResolverLoad> {
  const { resolver } = options;
  const wanted =
    options.ids === undefined
      ? resolver.resolverIds()
      : [...new Set(options.ids)].sort();

  const loaded: ResourceResolver[] = [];
  const failures: CapabilityLoadFailure[] = [];

  for (const id of wanted) {
    let found: readonly string[];
    try {
      found = resolver.resolveResolver(id);
    } catch (error) {
      failures.push(describe(id, error));
      continue;
    }
    if (found.length === 0) continue;
    if (found.length > 1) {
      failures.push({
        capability: id,
        reason: 'ambiguous',
        message:
          `resolver "${id}" has ${found.length} implementations — ${found.join(', ')}. ` +
          'Exactly one file implements one id (E_SEMANTIC_109)',
      });
      continue;
    }
    if (builtinResolverKinds(id) !== null) {
      failures.push({
        capability: id,
        reason: 'ambiguous',
        message:
          `resolver "${id}" is shipped by PCL and also implemented in the project (${found[0]}). ` +
          'A shipped security resolver is never replaced: give yours another id (E_SEMANTIC_109)',
      });
      continue;
    }

    const file = found[0]!;
    try {
      const subprocess = implementationKindOf(file) === 'subprocess';
      const descriptor = subprocess ? readSubprocessDescriptor(id, file) : null;
      const handler = descriptor
        ? createSubprocessCapability(id, descriptor, {
            cwd: resolver.dir,
            onStderr: options.onStderr,
          })
        : await loadEsmCapability(id, file);
      loaded.push(asResolver(id, handler, descriptor?.timeoutMs));
    } catch (error) {
      failures.push(describe(id, error));
    }
  }

  return { resolvers: new ResolverRegistry(loaded), failures };
}

/**
 * A capability-shaped implementation, seen as a resolver. The request's data
 * goes in as the arguments; the signal and the persona as the context. Nothing
 * is trusted about the answer: the runtime denies on any verdict but the two.
 */
function asResolver(
  id: string,
  handler: CapabilityHandler,
  timeoutMs: number | undefined
): ResourceResolver {
  return {
    id,
    timeoutMs: timeoutMs ?? DEFAULT_RESOLVER_TIMEOUT_MS,
    async resolve(request) {
      const { signal, persona, ...data } = request;
      return (await handler(data as Readonly<Record<string, unknown>>, {
        persona,
        signal,
      })) as ResolverVerdict;
    },
  };
}

/**
 * Merges the project's handlers with the host's, refusing any collision.
 *
 * Both halves are named in the message: told only that "analyze" collides, a
 * reader does not know which of the two to remove.
 */
export function unionCapabilities(
  project: ReadonlyMap<string, CapabilityHandler>,
  host: ReadonlyMap<string, CapabilityHandler>
): ReadonlyMap<string, CapabilityHandler> {
  const collisions = [...host.keys()].filter((name) => project.has(name));
  if (collisions.length > 0) {
    throw new CapabilityImplementationError(
      'ambiguous',
      collisions[0]!,
      `${collisions.map((name) => `"${name}"`).join(', ')} ${collisions.length === 1 ? 'is' : 'are'} ` +
        `implemented both in this project and by the host that passed a handler in. ` +
        `Remove one of the two: silently preferring either would run code the other author was not looking at`
    );
  }
  return new Map([...project, ...host]);
}

function describe(name: string, error: unknown): CapabilityLoadFailure {
  if (error instanceof CapabilityImplementationError) {
    return {
      capability: error.capability,
      reason: error.reason,
      message: error.message,
    };
  }
  return {
    capability: name,
    reason: 'not-a-module',
    message: `"${name}" could not be loaded — ${error instanceof Error ? error.message : String(error)}`,
  };
}
