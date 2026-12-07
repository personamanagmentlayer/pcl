/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the resolver contract, and the one rule for where a resolver comes from
 * (ADR-015 D6, amendment A17)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A resolver decides what syntax cannot — a symlink, a DNS answer — and three
 * sources may supply one (user decision D7, 2026-10-18):
 *
 *   - **built-in**: shipped by PCL (`./resolvers/`), available in every runtime;
 *   - **project**: a file in the project's implementation folder
 *     (`capabilities/<id>.resolver.ts`), loaded by the CLI (ADR-026 pattern);
 *   - **host**: registered by an embedding application
 *     (`createRuntime({ resolvers })`).
 *
 * One id from two sources is an **error, never an override**: a project must
 * not replace a security resolver PCL ships, and a precedence nobody wrote is a
 * decision nobody made. `mergeResolverSources` is where that rule lives, once.
 *
 * Pure: types, a map, and a merge. No resolver is called here.
 *
 * @module @pcl/access/resolver-registry
 */

import { VERIFIER_ID_PATTERN } from '../types';
import type { AccessClause } from './policy';
import type { ResourceKind } from './vocabulary';

/** What a resolver is asked: one canonical value, and the rule asking. */
export interface ResolverRequest {
  readonly persona: string;
  readonly kind: ResourceKind;
  /** The `K` of `Resource<K>`; null for every other kind. */
  readonly namespace: string | null;
  /** The canonical value — never the raw one the model produced. */
  readonly value: string;
  /** `read` / `write` for a path; null otherwise. */
  readonly mode: 'read' | 'write' | null;
  readonly rule: {
    readonly name: string;
    readonly effect: 'allow' | 'deny';
    readonly clauses: readonly AccessClause[];
  };
  /** Aborted on timeout or when the invocation is cancelled. */
  readonly signal: AbortSignal;
}

/**
 * A resolver's answer. For an **allow** rule, `allow` confirms the syntactic
 * permission (the symlink resolves inside the root); for a **deny** rule,
 * `deny` means the rule applies after resolution (the name resolves to a
 * private address). Evidence is digested, never logged.
 */
export interface ResolverVerdict {
  readonly verdict: 'allow' | 'deny';
  readonly evidence?: unknown;
}

/**
 * The stateful half of a rule. PCL's guarantee is that it **runs**, that its
 * verdict **binds**, and that its absence **refuses** — not that it is correct:
 * that belongs to whoever wrote it, PCL included for the two it ships.
 */
export interface ResourceResolver {
  /** Identifier a `resolve_with "…"` names: lowercase segments, `.` or `-`. */
  readonly id: string;
  /** Per-resolver bound; defaults to `DEFAULT_RESOLVER_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
  resolve(request: ResolverRequest): Promise<ResolverVerdict>;
}

/** Where a resolver came from, for a collision message a reader can act on. */
export type ResolverSource = 'built-in' | 'project' | 'host';

/**
 * An allowlist of resolvers. A rule naming an id that is not here is refused
 * when the persona loads, never skipped at invocation.
 */
export class ResolverRegistry {
  private readonly resolvers = new Map<string, ResourceResolver>();

  constructor(resolvers: Iterable<ResourceResolver> = []) {
    for (const resolver of resolvers) this.register(resolver);
  }

  register(resolver: ResourceResolver): this {
    if (
      typeof resolver.id !== 'string' ||
      resolver.id.length > 128 ||
      !VERIFIER_ID_PATTERN.test(resolver.id)
    ) {
      throw new Error(
        `Invalid resolver id "${String(resolver.id)}": expected lowercase segments separated by "." or "-", e.g. "fs.realpath-inside-root"`
      );
    }
    if (this.resolvers.has(resolver.id)) {
      throw new Error(`Resolver "${resolver.id}" is already registered`);
    }
    if (
      resolver.timeoutMs !== undefined &&
      (!Number.isInteger(resolver.timeoutMs) || resolver.timeoutMs <= 0)
    ) {
      throw new Error(
        `Invalid timeout for resolver "${resolver.id}": expected a positive integer number of milliseconds`
      );
    }
    this.resolvers.set(resolver.id, resolver);
    return this;
  }

  get(id: string): ResourceResolver | undefined {
    return this.resolvers.get(id);
  }

  has(id: string): boolean {
    return this.resolvers.has(id);
  }

  ids(): string[] {
    return [...this.resolvers.keys()].sort();
  }

  /** Every resolver, by id order — what a merge copies. */
  list(): readonly ResourceResolver[] {
    return this.ids().map((id) => this.resolvers.get(id)!);
  }
}

/** One id defined by two sources. */
export interface ResolverCollision {
  readonly id: string;
  readonly sources: readonly ResolverSource[];
}

/**
 * Merges resolver sources into one registry, refusing any id two of them
 * define. Returns the collisions instead of throwing, so each caller reports
 * in its own vocabulary (a load error, a compile error, a CLI message).
 */
export function mergeResolverSources(
  sources: readonly {
    readonly source: ResolverSource;
    readonly resolvers: Iterable<ResourceResolver>;
  }[]
):
  | { readonly ok: true; readonly registry: ResolverRegistry }
  | { readonly ok: false; readonly collisions: readonly ResolverCollision[] } {
  const owner = new Map<string, ResolverSource[]>();
  const merged: ResourceResolver[] = [];
  for (const { source, resolvers } of sources) {
    for (const resolver of resolvers) {
      const owners = owner.get(resolver.id);
      if (owners) {
        owners.push(source);
        continue;
      }
      owner.set(resolver.id, [source]);
      merged.push(resolver);
    }
  }
  const collisions = [...owner.entries()]
    .filter(([, owners]) => owners.length > 1)
    .map(([id, owners]) => ({ id, sources: owners }));
  if (collisions.length > 0) return { ok: false, collisions };
  return { ok: true, registry: new ResolverRegistry(merged) };
}

/** A collision as one sentence: which id, which sources, and the rule. */
export function describeResolverCollision(
  collision: ResolverCollision
): string {
  return (
    `resolver "${collision.id}" is defined by ${collision.sources.join(' and ')} — ` +
    `one id from two sources is refused, never overridden: ` +
    (collision.sources.includes('built-in')
      ? 'a built-in security resolver cannot be replaced; give yours another id'
      : 'remove one of the two, or rename it')
  );
}
