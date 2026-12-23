/**
 * PCL — when two topics are one (ADR-019, ADR-067 C11).
 *
 * The one rule every reader of a request's `topic` applies — a router's rule,
 * a team's `delegates`, a pinned route table's row — so two of them cannot
 * route one request two ways. Compared case-insensitively.
 *
 * @module @pcl/compose/topic
 */

export function sameTopic(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}
