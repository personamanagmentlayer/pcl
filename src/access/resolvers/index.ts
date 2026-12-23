/**
 * The resolvers PCL ships (ADR-015 amendment A17, user decision D7).
 *
 * The only I/O in `src/access`, isolated here: the pure modules beside it never
 * import this folder, and the analyzer knows these resolvers by id alone
 * (`BUILTIN_RESOLVERS` in `../vocabulary.ts`). A runtime registers them by
 * default; a host can only add others under other ids — one id from two
 * sources is refused, so a project cannot replace a security resolver.
 *
 * @module @pcl/access/resolvers
 */

import type { ResourceResolver } from '../resolver-registry';
import { BUILTIN_RESOLVER_IDS } from '../vocabulary';
import { createFsRealpathInsideRoot } from './fs-realpath-inside-root';
import { createNetResolvesPublic } from './net-resolves-public';

export {
  createFsRealpathInsideRoot,
  resolveThroughNearestAncestor,
  segmentsInside,
  FS_REALPATH_INSIDE_ROOT,
  type FsProbe,
} from './fs-realpath-inside-root';
export {
  createNetResolvesPublic,
  isPublicAddress,
  NET_RESOLVES_PUBLIC,
  NON_PUBLIC_IPV4,
  NON_PUBLIC_IPV6,
  type AddressLookup,
} from './net-resolves-public';

/** The shipped resolvers, freshly built, in id order. */
export function builtinResolvers(): readonly ResourceResolver[] {
  const built = [createFsRealpathInsideRoot(), createNetResolvesPublic()];
  // The id list in the vocabulary and the implementations here are one fact
  // written twice; a drift is a configuration error, caught at first use.
  const ids = built.map((resolver) => resolver.id).sort();
  if (ids.join() !== BUILTIN_RESOLVER_IDS.join()) {
    throw new Error(
      `built-in resolvers ${ids.join(', ')} do not match the declared ${BUILTIN_RESOLVER_IDS.join(', ')}`
    );
  }
  return built;
}
