/**
 * The handler behind `capability RunTests` in ../agent.pcl.
 *
 * A demo stand-in: a real project would shell out to its own test runner.
 * What matters for the example is the shape, validated on the way out like
 * any other result — `passed` must be a `Bool`, `failures` an `Array<String>`.
 */
export default async function RunTests(): Promise<{
  readonly passed: boolean;
  readonly failures: readonly string[];
}> {
  return { passed: true, failures: [] };
}
