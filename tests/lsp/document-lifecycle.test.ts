/**
 * ═══════════════════════════════════════════════════════════════════════════
 * Document lifecycle: the cache, the debounce, and the handles they hold
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * A language server is a long-running process in the user's editor. Two of its
 * failure modes are invisible until the editor has been open for hours:
 *
 *   - an LRU that evicts the wrong entry, so the cache grows past its bound or
 *     throws away the document being typed in;
 *   - a debounce timer that is never cleared, so every keystroke in a closed
 *     document leaves a handle behind.
 *
 * Neither shows up in a feature test, so both are asserted directly here.
 * `DocumentCache` and `DiagnosticsProvider` were at 0% coverage until
 * 2026-10-10.
 */

import { TextDocument } from 'vscode-languageserver-textdocument';
import { DiagnosticSeverity } from 'vscode-languageserver/node.js';

import { DocumentCache } from '../../src/lsp/document-cache';
import { DiagnosticsProvider } from '../../src/lsp/diagnostics';
import {
  convertErrorToDiagnostic,
  convertErrorsToDiagnostics,
  createGenericDiagnostic,
} from '../../src/lsp/error-converter';
import type { DocumentInfo } from '../../src/lsp/types';
import { ErrorCode, type PCLError } from '../../src/types';

function info(uri: string): DocumentInfo {
  return {
    document: TextDocument.create(uri, 'pcl', 1, 'persona P { intent: "x" }'),
    // A fixed stamp: the cache's behaviour must not depend on the clock.
    timestamp: 0,
  };
}

describe('the document cache', () => {
  it('evicts the least recently used entry, not the oldest inserted', () => {
    const cache = new DocumentCache(2);
    cache.set('a', info('a'));
    cache.set('b', info('b'));

    // Reading `a` makes `b` the least recently used.
    expect(cache.get('a')).toBeDefined();
    cache.set('c', info('c'));

    expect(cache.keys().sort()).toEqual(['a', 'c']);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.size).toBe(2);
  });

  it('never grows past its bound', () => {
    const cache = new DocumentCache(3);
    for (let i = 0; i < 50; i++) {
      cache.set(`doc-${i}`, info(`doc-${i}`));
      expect(cache.size).toBeLessThanOrEqual(3);
    }
    expect(cache.getStats()).toEqual({ size: 3, maxSize: 3 });
  });

  it('overwrites in place without evicting anything', () => {
    const cache = new DocumentCache(2);
    cache.set('a', info('a'));
    cache.set('b', info('b'));

    // Re-setting a key the cache already holds is a document change, not a new
    // document: it must not push a sibling out.
    cache.set('a', info('a'));

    expect(cache.keys().sort()).toEqual(['a', 'b']);
    expect(cache.size).toBe(2);
  });

  it('forgets a deleted entry, and its place in the access order', () => {
    const cache = new DocumentCache(2);
    cache.set('a', info('a'));
    cache.set('b', info('b'));

    expect(cache.delete('a')).toBe(true);
    expect(cache.delete('a')).toBe(false);
    expect(cache.has('a')).toBe(false);

    // If `a` were still in the access order, it would be evicted instead of
    // `b` and the cache would keep three entries.
    cache.set('c', info('c'));
    cache.set('d', info('d'));
    expect(cache.size).toBe(2);
    expect(cache.keys().sort()).toEqual(['c', 'd']);
  });

  it('clears everything', () => {
    const cache = new DocumentCache(5);
    cache.set('a', info('a'));
    cache.set('b', info('b'));
    cache.clear();

    expect(cache.size).toBe(0);
    expect(cache.keys()).toEqual([]);
    // And the access order with it: a stale order would evict a live entry.
    cache.set('c', info('c'));
    expect(cache.keys()).toEqual(['c']);
  });
});

describe('the diagnostics provider', () => {
  // The provider debounces with setTimeout. A real wait of a few milliseconds
  // is a race against the scheduler under load; fake timers make "the debounce
  // elapsed" an instruction instead of a hope. Negative cases advance past the
  // debounce and assert nothing was published, which a real sleep cannot prove.
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A connection that records what was published, with no transport. */
  function recorder() {
    const published: Array<{ uri: string; codes: unknown[] }> = [];
    const errors: string[] = [];
    return {
      published,
      errors,
      connection: {
        console: {
          log: () => undefined,
          error: (message: string) => errors.push(message),
        },
        sendDiagnostics: (params: { uri: string; diagnostics: unknown[] }) => {
          published.push({
            uri: params.uri,
            codes: params.diagnostics.map(
              (d) => (d as { code?: unknown }).code
            ),
          });
        },
      } as never,
    };
  }

  it('publishes once for a burst of changes', async () => {
    const { published, connection } = recorder();
    const manager = {
      getDocumentInfo: () => info('file:///burst.pcl'),
      getDocument: () => undefined,
      getAllDocuments: () => [],
    } as never;
    const provider = new DiagnosticsProvider(connection, manager, 5);

    // Ten keystrokes in a row must not mean ten analyses.
    for (let i = 0; i < 10; i++) {
      await provider.publishDiagnostics('file:///burst.pcl');
    }
    await vi.advanceTimersByTimeAsync(40);

    expect(published).toHaveLength(1);
    provider.dispose();
  });

  it('clears a pending timer when the document is closed', async () => {
    const { published, connection } = recorder();
    const manager = {
      getDocumentInfo: () => info('file:///closed.pcl'),
      getDocument: () => undefined,
      getAllDocuments: () => [],
    } as never;
    const provider = new DiagnosticsProvider(connection, manager, 20);

    await provider.publishDiagnostics('file:///closed.pcl');
    provider.clearDiagnostics('file:///closed.pcl');
    await vi.advanceTimersByTimeAsync(60);

    // The explicit clear is published, and the cancelled computation is not:
    // two entries here would mean the timer outlived the document.
    expect(published).toEqual([{ uri: 'file:///closed.pcl', codes: [] }]);
    provider.dispose();
  });

  it('clears diagnostics for a document the manager no longer knows', async () => {
    const { published, connection } = recorder();
    const manager = {
      getDocumentInfo: () => undefined,
      getImportedDiagnostics: () => undefined,
      getDocument: () => undefined,
      getAllDocuments: () => [],
    } as never;
    const provider = new DiagnosticsProvider(connection, manager, 1);

    await provider.publishDiagnostics('file:///gone.pcl');
    await vi.advanceTimersByTimeAsync(30);

    expect(published).toEqual([{ uri: 'file:///gone.pcl', codes: [] }]);
    provider.dispose();
  });

  it('reports an internal failure as a diagnostic rather than swallowing it', async () => {
    const { published, connection, errors } = recorder();
    const manager = {
      getDocumentInfo: () => {
        throw new Error('analysis exploded');
      },
      getDocument: () => undefined,
      getAllDocuments: () => [],
    } as never;
    const provider = new DiagnosticsProvider(connection, manager, 1);

    await provider.publishDiagnostics('file:///boom.pcl');
    await vi.advanceTimersByTimeAsync(30);

    // Fail closed and visible: the user must learn the server gave up on this
    // file, not see a silently clean document.
    expect(published).toHaveLength(1);
    expect(published[0].codes).toEqual([undefined]);
    expect(errors.join(' ')).toContain('analysis exploded');
    provider.dispose();
  });

  it('refreshes every open document', async () => {
    const { published, connection } = recorder();
    const manager = {
      getDocumentInfo: (uri: string) => info(uri),
      getDocument: () => undefined,
      getAllDocuments: () => [
        TextDocument.create('file:///one.pcl', 'pcl', 1, ''),
        TextDocument.create('file:///two.pcl', 'pcl', 1, ''),
      ],
    } as never;
    const provider = new DiagnosticsProvider(connection, manager, 1);

    await provider.refreshAll();
    await vi.advanceTimersByTimeAsync(30);

    expect(published.map((entry) => entry.uri).sort()).toEqual([
      'file:///one.pcl',
      'file:///two.pcl',
    ]);
    provider.dispose();
  });

  it('cancels every pending timer on dispose', async () => {
    const { published, connection } = recorder();
    const manager = {
      getDocumentInfo: (uri: string) => info(uri),
      getDocument: () => undefined,
      getAllDocuments: () => [],
    } as never;
    const provider = new DiagnosticsProvider(connection, manager, 25);

    await provider.publishDiagnostics('file:///a.pcl');
    await provider.publishDiagnostics('file:///b.pcl');
    provider.dispose();
    await vi.advanceTimersByTimeAsync(60);

    // A timer surviving dispose is a handle that keeps the process alive after
    // shutdown — which is how a language server becomes a zombie.
    expect(published).toEqual([]);
  });
});

describe('converting a compiler diagnostic to an LSP diagnostic', () => {
  const withSpan: PCLError = {
    code: ErrorCode.SEMANTIC_TYPE_MISMATCH,
    message: 'Invalid tone',
    span: {
      start: { line: 3, column: 9, offset: 40 },
      end: { line: 3, column: 12, offset: 43 },
      source: 'x.pcl',
    },
  };

  it('converts the 1-based compiler span to a 0-based LSP range', () => {
    expect(convertErrorToDiagnostic(withSpan)).toEqual({
      severity: DiagnosticSeverity.Error,
      range: {
        start: { line: 2, character: 8 },
        end: { line: 2, character: 11 },
      },
      message: 'Invalid tone',
      source: 'pcl',
      code: ErrorCode.SEMANTIC_TYPE_MISMATCH,
    });
  });

  it('takes its severity from the caller, because PCLError carries none', () => {
    // The previous implementation read `error.severity === 'warning'` off a
    // field `PCLError` does not declare and nothing sets, so every warning
    // reached the editor as a red error.
    expect(
      convertErrorToDiagnostic(withSpan, DiagnosticSeverity.Warning).severity
    ).toBe(DiagnosticSeverity.Warning);
    expect(
      convertErrorsToDiagnostics([withSpan], DiagnosticSeverity.Warning).map(
        (d) => d.severity
      )
    ).toEqual([DiagnosticSeverity.Warning]);
  });

  it('does not let the array index become the severity', () => {
    // `errors.map(convertErrorToDiagnostic)` would pass the index as the
    // second argument: item 1 would become DiagnosticSeverity.Warning, item 2
    // Information, item 3 Hint — a severity decided by sort order.
    const many = [withSpan, withSpan, withSpan, withSpan];
    expect(
      convertErrorsToDiagnostics(many, DiagnosticSeverity.Error).map(
        (d) => d.severity
      )
    ).toEqual([
      DiagnosticSeverity.Error,
      DiagnosticSeverity.Error,
      DiagnosticSeverity.Error,
      DiagnosticSeverity.Error,
    ]);
  });

  it('falls back to the start of the file when there is no span', () => {
    const diagnostic = convertErrorToDiagnostic({
      code: ErrorCode.PARSE_UNEXPECTED_TOKEN,
      message: 'nowhere in particular',
    });

    expect(diagnostic.range).toEqual({
      start: { line: 0, character: 0 },
      end: { line: 0, character: 0 },
    });
  });

  it('never emits a negative line or character', () => {
    // A diagnostic the compiler produced with a zeroed span (the marker for
    // "not written anywhere") would convert to line -1, which the protocol
    // rejects outright.
    const diagnostic = convertErrorToDiagnostic({
      code: ErrorCode.PARSE_UNEXPECTED_TOKEN,
      message: 'synthetic',
      span: {
        start: { line: 0, column: 0, offset: 0 },
        end: { line: 0, column: 0, offset: 0 },
        source: 'x.pcl',
      },
    });

    expect(diagnostic.range).toEqual({
      start: { line: 0, character: 0 },
      end: { line: 0, character: 0 },
    });
  });

  it('marks a generic diagnostic as coming from pcl', () => {
    expect(createGenericDiagnostic('internal')).toEqual({
      severity: DiagnosticSeverity.Error,
      range: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 0 },
      },
      message: 'internal',
      source: 'pcl',
    });
    expect(
      createGenericDiagnostic('note', DiagnosticSeverity.Information).severity
    ).toBe(DiagnosticSeverity.Information);
  });
});
