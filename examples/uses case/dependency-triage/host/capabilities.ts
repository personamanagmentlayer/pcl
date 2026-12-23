/**
 * What `capability ManifestLookup` actually runs.
 *
 * The PCL file carries the shape; this is the implementation, and the runtime
 * is the only thing that connects them. Note what the handler does NOT do:
 * it never trusts its arguments (the runtime has already checked them against
 * the declared `input`, and it validates the return against `output`), and it
 * reaches nothing but the project's own files.
 */

import type { CapabilityHandler } from '../../../../src/runtime/capabilities.js';
import { lookupPackage } from './manifest.js';

export function createCapabilities(): Map<string, CapabilityHandler> {
  const manifestLookup: CapabilityHandler = async (args) => {
    // `args.package` is a String by the time it arrives: the runtime refused a
    // missing field, a wrong type and an unknown field before calling us, and
    // coerced nothing. The cast states that, it does not create it.
    const name = args.package as string;
    const entry = lookupPackage(name);

    // The shape is `{ declared: Bool, range: String?, installed: String? }`.
    // An optional field is omitted rather than sent as null, because `null` is
    // not a String and the runtime will say so.
    const result: Record<string, unknown> = { declared: entry.declared };
    if (entry.range !== null) result.range = entry.range;
    if (entry.installed !== null) result.installed = entry.installed;
    return result;
  };

  return new Map<string, CapabilityHandler>([
    ['ManifestLookup', manifestLookup],
  ]);
}
