/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — one duration syntax, every flag that takes one
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `<n>ms`, `<n>s`, `<n>m` or `<n>h`: `pcl run --checkpoint-retention` reads
 * it this way, matching the syntax `pcl serve http --timeout` and
 * `--caller-budget-window` already use (`parseDuration` in
 * `src/cli/commands/serve.ts`, identical regex and factors). The two are not
 * merged into this one in this pass: `serve.ts` is outside this change's
 * scope (another agent's surface), and this module exists so `pcl run` does
 * not import from `serve.ts` — which already imports from `run.ts` — and
 * create a cycle. A later pass may converge both on this module.
 *
 * @module @pcl/cli/utils/duration
 */

/** `<n>ms`, `<n>s`, `<n>m` or `<n>h`, in milliseconds; null otherwise. */
export function parseDuration(text: string): number | null {
  const match = /^([1-9]\d{0,8})(ms|s|m|h)$/.exec(text);
  if (match === null) return null;
  const factor = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 }[
    match[2] as 'ms' | 's' | 'm' | 'h'
  ];
  return Number(match[1]) * factor;
}
