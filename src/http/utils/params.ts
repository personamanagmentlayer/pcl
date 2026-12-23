/**
 * Route parameter handling
 *
 * Express types a route parameter as `string | string[]`. Every controller
 * and route unwrapped it with its own inline ternary - twenty-three copies -
 * while this module, written for the purpose, had no importer. One function,
 * used everywhere; the three siblings nothing called are gone.
 */

/**
 * Extract string value from Express route parameter
 * Handles both single string and array of strings
 *
 * @param value - Route parameter value (string | string[])
 * @returns First string value if array, or the string itself
 *
 * @example
 * const userId = getStringParam(req.params.id);
 */
export function getStringParam(value: string | string[]): string {
  return Array.isArray(value) ? value[0] : value;
}
