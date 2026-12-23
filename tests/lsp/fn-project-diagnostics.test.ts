/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the editor and `pcl check` agree about a `fn` (ADR-026 D5)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The LSP analyses the open document against the project it sits in, exactly
 * as `pcl check` does. Without the resolver every `fn` would be underlined as
 * unimplemented in the editor while the command line passed — the two would
 * disagree about the same file, and the author would trust neither.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Connection } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { DocumentManager } from '../../src/lsp/document-manager';

const SOURCE = 'fn analyze(target: String) -> { score: Int }\n';

/** Every connection method is a no-op that hands back a disposable. */
const connection = new Proxy(
  {},
  {
    get: (_target, key) =>
      key === 'console'
        ? { log: () => {}, error: () => {}, warn: () => {}, info: () => {} }
        : () => ({ dispose: () => {} }),
  }
) as unknown as Connection;

describe('LSP diagnostics for a fn', () => {
  let project: string;

  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), 'pcl-lsp-fn-'));
    writeFileSync(
      join(project, 'pcl.json'),
      JSON.stringify({ name: 'p', version: '1.0.0' })
    );
  });

  afterEach(() => {
    rmSync(project, { recursive: true, force: true });
  });

  const errorsFor = async (uri: string): Promise<string[]> => {
    const manager = new DocumentManager(connection);
    const document = TextDocument.create(uri, 'pcl', 1, SOURCE);
    await (
      manager as unknown as {
        parseAndAnalyze(document: TextDocument): Promise<void>;
      }
    ).parseAndAnalyze(document);
    return (manager.getDocumentInfo(uri)?.analysis?.errors ?? []).map(
      (error) => `${error.code} ${error.message}`
    );
  };

  const fileUri = (): string => pathToFileURL(join(project, 'audit.pcl')).href;

  it('underlines a fn the project does not implement', async () => {
    const errors = await errorsFor(fileUri());
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^E_SEMANTIC_061 /);
  });

  it('accepts a fn the project implements', async () => {
    mkdirSync(join(project, 'capabilities'));
    writeFileSync(
      join(project, 'capabilities', 'analyze.mjs'),
      'export default async () => ({ score: 1 });\n'
    );
    expect(await errorsFor(fileUri())).toEqual([]);
  });

  it('reports a broken manifest as itself', async () => {
    writeFileSync(
      join(project, 'pcl.json'),
      JSON.stringify({
        name: 'p',
        version: '1.0.0',
        capabilities: { dir: '../out' },
      })
    );
    const errors = await errorsFor(fileUri());
    expect(errors[0]).toMatch(/^IO_ERROR .*points outside the project/);
  });

  it('still analyses a file URL the platform cannot turn into a path', async () => {
    // `file:///x.pcl` has no drive on Windows: `fileURLToPath` throws, and the
    // exception used to leave the document with no diagnostics at all.
    const errors = await errorsFor('file:///fixtures/x.pcl');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^E_SEMANTIC_061 /);
  });

  it('refuses a fn in an unsaved document, which has no project', async () => {
    const errors = await errorsFor('untitled:Untitled-1');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^E_SEMANTIC_061 /);
  });
});
