/**
 * ADR-015 D4 — `matches` is fenced on both sides.
 *
 * At analysis: every construct outside the linear subset is refused by name.
 * At run time: a Thompson NFA under a step budget, where exhaustion is
 * asserted as **no-match-equivalent refusal** — `budget-exhausted`, which
 * every caller denies on — and never as a match.
 */

import {
  LinearRegex,
  MAX_REGEX_REPEAT,
  REGEX_STEP_BUDGET,
  suggestGlob,
} from '../../src/access/regex';

function compile(pattern: string): LinearRegex {
  const result = LinearRegex.compile(pattern);
  if (!result.ok) throw new Error(`refused: ${result.refusal.reason}`);
  return result.regex;
}

function refusal(pattern: string): string {
  const result = LinearRegex.compile(pattern);
  if (result.ok) throw new Error(`accepted ${pattern}`);
  return result.refusal.construct;
}

describe('the subset that is accepted, and what it matches', () => {
  it.each([
    ['^/srv/[a-z]+\\.md$', '/srv/readme.md', 'match'],
    ['^/srv/[a-z]+\\.md$', '/srv/README.md', 'no-match'],
    ['^/srv/[a-z]+\\.md$', '/srv/readme.md/x', 'no-match'],
    ['^PROJ-\\d{1,5}$', 'PROJ-42', 'match'],
    ['^PROJ-\\d{1,5}$', 'PROJ-123456', 'no-match'],
    ['^(?:api|www)\\.acme\\.com$', 'api.acme.com', 'match'],
    ['^(?:api|www)\\.acme\\.com$', 'evil.acme.com', 'no-match'],
    ['^a?b*c+$', 'bbbc', 'match'],
    ['^a?b*c+$', 'ab', 'no-match'],
    ['^[^/]+$', 'a.b', 'match'],
    ['^[^/]+$', 'a/b', 'no-match'],
    ['^\\w+\\s\\w+$', 'hello world', 'match'],
    ['^.{3}$', 'abc', 'match'],
    ['^.{3}$', 'abcd', 'no-match'],
    ['^(ab)+$', 'ababab', 'match'],
    ['^$', '', 'match'],
    ['^x{2,}$', 'xxxx', 'match'],
    ['^x{2,}$', 'x', 'no-match'],
    ['^[a\\-z]$', '-', 'match'],
    ['^café$', 'café', 'match'],
  ])('%s on %j → %s', (pattern, value, expected) => {
    expect(compile(pattern).test(value)).toBe(expected);
  });

  it('anchors are whole-value: an unanchored match inside the value is impossible', () => {
    expect(compile('^acme\\.com$').test('evil.acme.com')).toBe('no-match');
  });
});

describe('the fence: each refused construct, by name', () => {
  it.each([
    ['^(a)\\1$', 'backreference'],
    ['^(?<n>a)\\k<n>$', 'named group'],
    ['^(?=a)a$', 'lookahead'],
    ['^(?!a)b$', 'lookahead'],
    ['^(?<=a)b$', 'lookbehind'],
    ['^(?<!a)b$', 'lookbehind'],
    ['^(a+)+$', 'nested quantifier'],
    ['^(a*)*$', 'nested quantifier'],
    ['^(a|b+){2}$', 'nested quantifier'],
    ['^(?:x(?:y+)z)*$', 'nested quantifier'],
    ['^a+?$', 'stacked quantifier'],
    ['^a{2}{3}$', 'stacked quantifier'],
    ['acme', 'unanchored pattern'],
    ['^acme', 'unanchored pattern'],
    ['acme$', 'unanchored pattern'],
    ['^a^b$', '"^" inside the pattern'],
    ['^a$b$', '"$" inside the pattern'],
    ['^\\bword$', '\\b'],
    ['^\\p{L}$', '\\p'],
    ['^\\u0041$', '\\u'],
    ['^\\x41$', '\\x'],
    [`^a{${MAX_REGEX_REPEAT + 1}}$`, `{${MAX_REGEX_REPEAT + 1}}`],
    ['^a{3,2}$', '{3,2}'],
    ['^[[a]]$', 'nested class'],
    ['^*a$', '"*"'],
    ['^(?Pa)$', '(?P'],
  ])('%s is refused as %s', (pattern, construct) => {
    expect(refusal(pattern)).toBe(construct);
  });

  it('a catastrophic-backtracking pattern that would hang is refused at compile time', () => {
    // `(a+)+$` on "aaaa…!" is the textbook ReDoS. It never reaches an engine.
    expect(refusal('^(a+)+$')).toBe('nested quantifier');
  });

  it('suggests the glob a refused pattern is usually trying to be', () => {
    expect(suggestGlob('^/srv/.*\\.md$')).toBe('/srv/**.md');
  });
});

describe('the run-time budget fails closed', () => {
  it('a pathological-but-legal pattern exhausts the budget and is never a match', () => {
    // Legal: no nesting, anchored. Large: 256 optional atoms, simulated over a
    // long value — the state set stays wide on every character.
    const wide = compile(`^${'[ab]?'.repeat(200)}[ab]{200}$`);
    const outcome = wide.test('ab'.repeat(2_000), 50_000);
    expect(outcome).toBe('budget-exhausted');
    expect(outcome).not.toBe('match');
  });

  it('the same pattern within budget decides normally', () => {
    const small = compile('^[ab]{2}$');
    expect(small.test('ab', REGEX_STEP_BUDGET)).toBe('match');
    expect(small.test('abc', REGEX_STEP_BUDGET)).toBe('no-match');
  });

  it('cost is linear: doubling the value roughly doubles the steps, never squares them', () => {
    const pattern = compile('^[a-z]*x[a-z]*$');
    // Find the smallest budget each length needs; linear growth means the
    // ratio stays near 2.
    const needed = (length: number): number => {
      const value = 'a'.repeat(length) + 'x';
      let low = 1;
      let high = 10_000_000;
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (pattern.test(value, mid) === 'budget-exhausted') low = mid + 1;
        else high = mid;
      }
      return low;
    };
    const ratio = needed(4_000) / needed(2_000);
    expect(ratio).toBeLessThan(2.2);
    expect(ratio).toBeGreaterThan(1.8);
  });
});
