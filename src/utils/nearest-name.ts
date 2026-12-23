/**
 * The nearest spelling of a word among a closed vocabulary — the "did you
 * mean" of a diagnostic.
 *
 * One implementation for every phase: the analyzer suggests a merge mode with
 * it, and the refused-form rules (ADR-039) a hook name.
 *
 * @module pcl/utils/nearest-name
 */

/**
 * The candidate closest to `word` by edit distance, or null when none is
 * close enough to be a typo (at most a third of the word, and never more
 * than 3 edits). Ties go to the earlier candidate.
 */
export function nearestName(
  word: string,
  candidates: readonly string[]
): string | null {
  const limit = Math.min(3, Math.max(1, Math.floor(word.length / 3)));
  let best: string | null = null;
  let bestDistance = limit + 1;
  for (const candidate of candidates) {
    const distance = editDistance(word.toLowerCase(), candidate.toLowerCase());
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

/** Levenshtein distance, two rows. */
function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        previous[j]! + 1,
        current[j - 1]! + 1,
        previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    previous = current;
  }
  return previous[b.length]!;
}
