/**
 * ═══════════════════════════════════════════════════════════════════════════
 * Formatting changes how a document looks, never what it means
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Two properties are asserted, and the second is the one that matters:
 *
 *   1. **Fixed point** — formatting twice equals formatting once. A formatter
 *      without this makes an editor that reformats on save oscillate.
 *   2. **Meaning preserved** — the AST before equals the AST after, span
 *      fields excluded. A field-by-field comparison, because silent loss is
 *      what a shape-only check misses.
 *
 * The provider is driven through the real protocol, so what is asserted is the
 * `TextEdit[]` an editor applies, not an internal helper.
 */

import type { TextEdit } from 'vscode-languageserver/node.js';

import { parse } from '../../src/parser';
import { startLspSession, type LspSession } from './harness';

/** The AST with every `span` removed, so only meaning is compared. */
function meaningOf(source: string): unknown {
  const parsed = parse(source, { source: 'formatting.pcl' });
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) throw new Error('unreachable');
  expect(
    parsed.value.errors.map((error) => `${error.code}: ${error.message}`),
    'the fixture must parse clean, or the comparison is between two failures'
  ).toEqual([]);

  const strip = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(strip);
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, nested] of Object.entries(
        value as Record<string, unknown>
      )) {
        // `span` is a position, which formatting is allowed to move. Every
        // other field is meaning and must survive untouched.
        if (key === 'span') continue;
        out[key] = strip(nested);
      }
      return out;
    }
    return value;
  };

  return strip(parsed.value.program);
}

const FIXTURES: Array<[string, string]> = [
  [
    'a badly indented persona',
    [
      'persona Reviewer {',
      'intent: "Review a patch"',
      '        tone: rigorous',
      '  skills {',
      '"Static analysis"',
      '  }',
      '}',
      '',
    ].join('\n'),
  ],
  [
    'a team with nested blocks',
    [
      '   team Pair {',
      'members: [A, B]',
      '      merge: consensus',
      '}',
      '',
      'persona A { intent: "a" }',
      'persona B { intent: "b" }',
      '',
    ].join('\n'),
  ],
  [
    'a document carrying comments and blank lines',
    [
      '// A reviewer.',
      'persona Reviewer {',
      '      // What it is for.',
      '  intent: "Review"',
      '',
      '      tone: direct',
      '}',
      '',
    ].join('\n'),
  ],
  [
    'a workflow whose steps carry operators',
    [
      'persona A { intent: "a" }',
      'persona B { intent: "b" }',
      'workflow Flow {',
      '      steps: A -> B',
      '  timeout: 30m',
      '}',
      '',
    ].join('\n'),
  ],
];

describe('document formatting', () => {
  let session: LspSession;

  beforeAll(async () => {
    session = await startLspSession();
  });

  afterAll(async () => {
    await session.dispose();
  });

  /** Apply the whole-document edit the provider returns. */
  function apply(original: string, edits: TextEdit[] | null): string {
    if (edits === null) return original;
    expect(edits, 'the provider returns one whole-document edit').toHaveLength(
      1
    );
    expect(edits[0].range.start).toEqual({ line: 0, character: 0 });
    return edits[0].newText;
  }

  describe.each(FIXTURES)('%s', (_label, source) => {
    const uri = `file:///fixtures/fmt-${_label.replace(/\s+/g, '-')}.pcl`;

    it('reaches a fixed point after one pass', async () => {
      await session.open(uri, source);
      const once = apply(source, await session.formatting(uri));

      await session.change(uri, once);
      const twice = apply(once, await session.formatting(uri));

      expect(twice).toBe(once);
      await session.close(uri);
    });

    it('changes nothing about what the document means', async () => {
      await session.open(uri, source);
      const formatted = apply(source, await session.formatting(uri));

      // Field by field, spans excluded. A `toMatchObject` or a node-count
      // check would pass while a property had been dropped.
      expect(meaningOf(formatted)).toEqual(meaningOf(source));
      await session.close(uri);
    });

    it('is deterministic', async () => {
      await session.open(uri, source);
      const first = apply(source, await session.formatting(uri));
      const second = apply(source, await session.formatting(uri));

      expect(second).toBe(first);
      await session.close(uri);
    });
  });

  it('answers null rather than an empty edit when nothing changes', async () => {
    const uri = 'file:///fixtures/fmt-already.pcl';
    const tidy = 'persona Reviewer {\n  intent: "Review"\n}\n';
    await session.open(uri, tidy);

    // An empty edit list makes an editor mark the file dirty for nothing.
    expect(await session.formatting(uri)).toBeNull();
    await session.close(uri);
  });

  it('honours the editor’s indentation settings', async () => {
    const uri = 'file:///fixtures/fmt-options.pcl';
    await session.open(uri, 'persona P {\nintent: "x"\n}\n');

    const spaces = apply(
      '',
      await session.formatting(uri, { tabSize: 4, insertSpaces: true })
    );
    expect(spaces.split('\n')[1]).toBe('    intent: "x"');

    const tabs = apply(
      '',
      await session.formatting(uri, { tabSize: 4, insertSpaces: false })
    );
    expect(tabs.split('\n')[1]).toBe('\tintent: "x"');
    await session.close(uri);
  });

  it('never produces a negative indentation level', async () => {
    // A document with more closing braces than opening ones is what an editor
    // sees while a block is being deleted. `Math.max(0, …)` is load-bearing:
    // without it the indent counter goes negative and `repeat` throws, which
    // reaches the user as a dead format command.
    const uri = 'file:///fixtures/fmt-unbalanced.pcl';
    await session.open(uri, '}\n}\n}\npersona P {\nintent: "x"\n}\n');

    const edits = await session.formatting(uri);
    const formatted = edits === null ? '' : edits[0].newText;
    expect(formatted.split('\n').slice(0, 3)).toEqual(['}', '}', '}']);
    await session.close(uri);
  });

  it('leaves an empty document alone', async () => {
    const uri = 'file:///fixtures/fmt-empty.pcl';
    await session.open(uri, '');
    expect(await session.formatting(uri)).toBeNull();
    await session.close(uri);
  });

  it('formats a document that does not parse without throwing', async () => {
    const uri = 'file:///fixtures/fmt-broken.pcl';
    await session.open(uri, 'persona Reviewer {\nintent: "unterminated\n');

    const edits = await session.formatting(uri);
    expect(edits === null || edits.length === 1).toBe(true);
    await session.close(uri);
  });
});
