/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Semantic Tests: a diagnostic is data, not rendered text
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The semantic analyzer carried a second diagnostic renderer. Given an
 * `AnalyzerOptions.sourceCode`, it built a source excerpt — location line,
 * gutter, caret — *into the diagnostic's `message`*, duplicating
 * `formatDiagnostic` in `src/cli/utils/diagnostics.ts`.
 *
 * The two composed instead of replacing each other, and which one you got was
 * decided by an option unrelated to presentation: `pcl run` passed
 * `sourceCode` and printed every diagnostic twice in two different layouts,
 * `pcl check` did not pass it and printed each once. It also put terminal
 * layout inside a data field — `compile()` in `src/index.ts` returns
 * `PCLError[]` to an SDK consumer, who received a pre-rendered excerpt in
 * `.message` and no way to lay it out themselves; the LSP, the one consumer
 * that never passed `sourceCode`, was the only one getting clean messages.
 *
 * So the phase boundary is the invariant, and these tests hold it: the
 * semantic phase emits a message, a code, a span and an origin. Turning that
 * into something a human reads belongs to whoever is displaying it.
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import type { PCLError } from '../../src/types';

/** `model:` is read by nobody, so it yields an E_SEMANTIC_021 warning. */
const UNREAD_PROPERTY = `persona Writer {
  intent: "Write"
  model: "x"
}
`;

const diagnosticsOf = (source: string, file?: string): PCLError[] => {
  const parsed = parse(source);
  if (!parsed.ok) {
    throw new Error('parse() is expected to return Ok');
  }
  expect(parsed.value.errors).toEqual([]);

  const analysis = analyze(parsed.value.program, file ? { source: file } : {});
  if (!analysis.ok) {
    throw new Error('analyze() is expected to return Ok');
  }

  // Narrowing on `ok` is for the type system; it proves nothing about the
  // program. Both phases return Ok while carrying diagnostics, so the arrays
  // are what has to be read.
  return [...analysis.value.errors, ...analysis.value.warnings];
};

describe('a semantic diagnostic is data', () => {
  it('carries a single-line message with no excerpt, gutter or caret', () => {
    const diagnostics = diagnosticsOf(UNREAD_PROPERTY, 'writer.pcl');
    expect(diagnostics.length).toBeGreaterThan(0);

    for (const diagnostic of diagnostics) {
      // The help line is still folded in behind `\n\nSuggestion: `, which is
      // the separator `formatDiagnostic` splits on to recover it. Everything
      // before that separator is the message, and it must be one line.
      const [headline] = diagnostic.message.split('\n\nSuggestion: ');

      expect(headline).not.toContain('\n');
      expect(headline).not.toMatch(/\|/);
      expect(headline).not.toMatch(/\^/);
      expect(headline).not.toMatch(/writer\.pcl:\d+:\d+/);
    }
  });

  it('reports the span as a span rather than as text', () => {
    const [diagnostic] = diagnosticsOf(UNREAD_PROPERTY, 'writer.pcl');

    expect(diagnostic.span).toBeDefined();
    expect(diagnostic.span!.start.line).toBe(3);
    expect(diagnostic.span!.start.column).toBe(3);
  });

  /**
   * `options.source` was read only by the deleted renderer. Rather than drop
   * it — leaving callers passing an option nothing consumed — the file name
   * travels on every diagnostic, which is what lets a consumer of `compile()`
   * or a multi-case `pcl eval` report say which file a finding is in.
   */
  it('attributes every diagnostic to its source file', () => {
    for (const diagnostic of diagnosticsOf(UNREAD_PROPERTY, 'writer.pcl')) {
      expect(diagnostic.details).toMatchObject({ file: 'writer.pcl' });
    }
  });

  it('names an anonymous program rather than reporting no origin', () => {
    for (const diagnostic of diagnosticsOf(UNREAD_PROPERTY)) {
      expect(diagnostic.details).toMatchObject({ file: '<anonymous>' });
    }
  });
});
