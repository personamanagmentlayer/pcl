/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — A module in the project becomes a CapabilityHandler
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-026 D4, the JavaScript half: `capabilities/<Name>.ts|.js|.mjs` is an ESM
 * module whose **default export** is a `CapabilityHandler`.
 *
 * Everything that can be wrong with that module is decided **at load**, and
 * that is the whole design of this file. A loader that returned a handler and
 * discovered at the first call that there was no default export would surface
 * the defect in the middle of a model send — the model would receive a
 * capability refusal for what is a project defect, and the author would read
 * "capability failed" instead of "this file exports nothing". So: imported,
 * inspected, and either a working handler or an error naming the file.
 *
 * What this module does **not** do: validate arguments or results. They arrive
 * already validated against the declared input shape and the returned value is
 * validated against the output shape afterwards (`validateShape`, ADR-013 D2).
 * A handler is executed, bounded and classified here — never second-guessed.
 *
 * @module @pcl/capabilities/esm-loader
 */

import { pathToFileURL } from 'node:url';
import type { CapabilityHandler } from '../runtime/capabilities';
import { CapabilityImplementationError } from './errors';

/**
 * The declared default export of an implementation module.
 *
 * Typed as the handler it must be and checked at runtime below, rather than
 * asserted: the value comes off a dynamic import, so the type system has
 * nothing to go on and an `as` here would be exactly the hole it looks like.
 */
interface ImplementationModule {
  readonly default?: unknown;
}

/**
 * Loads `file` and returns the handler its default export is.
 *
 * Throws `CapabilityImplementationError` with reason `not-a-module` (the import
 * itself failed), `no-default-export`, or `default-export-not-a-function`.
 */
export async function loadEsmCapability(
  name: string,
  file: string
): Promise<CapabilityHandler> {
  let loaded: ImplementationModule;
  try {
    // `pathToFileURL`, not the path: on Windows an absolute path is not a valid
    // import specifier, and a bare one would be resolved as a package name.
    loaded = (await import(pathToFileURL(file).href)) as ImplementationModule;
  } catch (error) {
    throw new CapabilityImplementationError(
      'not-a-module',
      name,
      `"${name}": ${file} could not be imported — ${error instanceof Error ? error.message : String(error)}`,
      { file, cause: error }
    );
  }

  const handler = loaded.default;
  if (handler === undefined) {
    throw new CapabilityImplementationError(
      'no-default-export',
      name,
      `"${name}": ${file} has no default export. An implementation module exports its handler as ` +
        `\`export default async function (args, { persona, signal }) { … }\``,
      { file }
    );
  }
  if (typeof handler !== 'function') {
    throw new CapabilityImplementationError(
      'default-export-not-a-function',
      name,
      `"${name}": the default export of ${file} is ${describe(handler)}, not a function. ` +
        `A capability's implementation is called with (args, { persona, signal })`,
      { file }
    );
  }

  const invoke = handler as CapabilityHandler;

  // Wrapped rather than returned bare, for two reasons that are both failure
  // modes: a handler written without `async` returns a plain value, and the
  // caller awaits a non-promise happily but a throw would then escape
  // synchronously past this module's classification.
  return async (args, context) => invoke(args, context);
}

function describe(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  const type = typeof value;
  return `${type === 'object' || type === 'undefined' ? 'an' : 'a'} ${type}`;
}
