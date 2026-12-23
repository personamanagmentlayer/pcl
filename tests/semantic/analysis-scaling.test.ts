/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — analysis cost is linear in the number of personas
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `access { }` governs its descendants' arguments, so each persona's check
 * needs the personas that inherit from it. That set used to be recomputed by
 * resolving every persona in scope for every persona analysed: 1000 personas
 * took about 20 s. It is now an index built once per scope, rebuilt only when
 * a definition can change what a name resolves to.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { vi } from 'vitest';

const counter = vi.hoisted(() => ({ resolutions: 0 }));

vi.mock('../../src/compose/persona-inheritance', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../src/compose/persona-inheritance')
    >();
  return {
    ...actual,
    resolveEffectivePersona: (
      ...args: Parameters<typeof actual.resolveEffectivePersona>
    ) => {
      counter.resolutions++;
      return actual.resolveEffectivePersona(...args);
    },
  };
});

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import type { PCLError } from '../../src/types';

/** `n` personas, every other one extending its predecessor. */
function family(n: number): string {
  const parts: string[] = [];
  for (let i = 0; i < n; i++) {
    const parent = i > 0 && i % 2 === 0 ? ` extends P${i - 1}` : '';
    parts.push(`persona P${i}${parent} {\n  intent: "p${i}"\n}`);
  }
  return parts.join('\n');
}

function check(source: string): PCLError[] {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return [...analysis.value.errors];
}

function resolutionsFor(n: number): number {
  const source = family(n);
  counter.resolutions = 0;
  expect(check(source)).toEqual([]);
  return counter.resolutions;
}

describe('persona analysis scales linearly', () => {
  it('resolves each persona a bounded number of times, not once per other persona', () => {
    const small = resolutionsFor(100);
    const large = resolutionsFor(400);
    // Linear: 4x the personas, about 4x the resolutions. The quadratic
    // version made 16x as many (each persona resolved every other one).
    expect(large).toBeLessThanOrEqual(small * 5);
    expect(large / 400).toBeLessThan(10);
  });

  it('analyses 1000 personas in seconds, not tens of seconds', () => {
    // 0.34 s alone on 2026-12-18, against about 20 s quadratic. The bound
    // leaves room for a loaded machine running the suite in parallel; the
    // count above is what proves linearity.
    const source = family(1000);
    const started = performance.now();
    expect(check(source)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(5000);
  }, 30_000);
});

const READ = `capability ReadFile {
  input { path: Path<read> }
  output { text: String }
}
`;

const BOUNDARY = `access { path { platform: posix  allow read under "/srv" } }`;

describe('the descendant index answers what the per-persona walk answered', () => {
  it('a grandchild consumes its grandparent block, wherever it is declared', () => {
    const source =
      READ +
      `persona Leaf extends Middle {
  intent: "Reader"
  capabilities: [ReadFile]
}
persona Middle extends Base {
  intent: "Between"
}
persona Base {
  intent: "Family boundary"
  ${BOUNDARY}
}
`;
    expect(check(source)).toEqual([]);
  });

  it('a block with no consuming descendant still governs nothing', () => {
    const source =
      READ +
      `persona Base {
  intent: "Family boundary"
  ${BOUNDARY}
}
persona Unrelated {
  intent: "Reader"
  capabilities: [ReadFile]
}
`;
    // `Unrelated` is not a descendant: Base's block governs nothing, and
    // Unrelated's own path argument is ungoverned.
    const errors = check(source);
    expect(errors.map((error) => [error.code, error.span?.start.line])).toEqual(
      [
        ['E_SEMANTIC_066', 7],
        ['E_SEMANTIC_066', 11],
      ]
    );
    expect(errors[0]!.message).toMatch(/"Base" .* governs nothing/);
  });

  it('is rebuilt for a module scope, where the module personas are visible', () => {
    const source =
      READ +
      `module Family {
  persona Base {
    intent: "Family boundary"
    ${BOUNDARY}
  }
  persona Child extends Base {
    intent: "Reader"
    capabilities: [ReadFile]
  }
}
persona Outside {
  intent: "Family boundary too"
  ${BOUNDARY}
}
`;
    // `Outside` has no descendant: the index built inside the module must not
    // answer for it.
    const errors = check(source);
    const outside = source
      .split('\n')
      .findIndex((line) => line.includes('persona Outside'));
    expect(errors.map((error) => [error.code, error.span?.start.line])).toEqual(
      [['E_SEMANTIC_066', outside + 3]]
    );
    expect(errors[0]!.message).toMatch(/"Outside" .* governs nothing/);
  });
});
