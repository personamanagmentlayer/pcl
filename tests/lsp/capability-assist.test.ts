/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL LSP — what a fn inherits, in the editor (ADR-040)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * An override carries no marker, so the editor says what it overrides where
 * the author looks, offers each inherited signature verbatim — a redefinition
 * must restate it (E_SEMANTIC_130) — and publishes E_SEMANTIC_129…131 exactly
 * as `pcl check` reports them. Driven over the real protocol (T21).
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { startLspSession, type LspSession } from './harness';
import { ErrorCode } from '../../src/types';

const SEARCHABLE =
  'interface Searchable {\n  fn search(q: String) -> { hits: Array<String> }\n}';

/** Line and character just inside `needle`'s first occurrence. */
function at(text: string, needle: string, into = 1) {
  const before = text.slice(0, text.indexOf(needle) + into).split('\n');
  return {
    line: before.length - 1,
    character: before[before.length - 1]!.length,
  };
}

describe('the language server on interface fns (T21)', () => {
  let session: LspSession;

  beforeAll(async () => {
    session = await startLspSession();
  });

  afterAll(async () => {
    await session.dispose();
  });

  it.each([
    [
      ErrorCode.SEMANTIC_INHERITED_CAPABILITY_CONFLICT,
      `${SEARCHABLE}\ninterface Indexable { fn search(q: String) -> { hits: Array<String> } }\npersona A implements Searchable, Indexable { intent: "x" }`,
    ],
    [
      ErrorCode.SEMANTIC_REDEFINITION_CHANGES_SHAPE,
      `${SEARCHABLE}\npersona A implements Searchable { intent: "x" fn search(path: String) -> { found: Bool } }`,
    ],
    [
      ErrorCode.SEMANTIC_INTERFACE_MEMBER_REFUSED,
      'interface I {\n  readonly tone: String\n}',
    ],
  ])('publishes %s', async (code, text) => {
    const diagnostics = await session.open(
      `file:///fixtures/${code}.pcl`,
      text
    );
    expect(diagnostics.map((diagnostic) => diagnostic.code)).toContain(code);
  });

  it('shows what a redefining fn overrides on hover', async () => {
    const text = `${SEARCHABLE}\npersona Archivist implements Searchable {\n  intent: "x"\n  fn search(q: String) -> { hits: Array<String> }\n}`;
    const uri = 'file:///fixtures/override-hover.pcl';
    await session.open(uri, text);
    // The persona's `fn search`, not the interface's.
    const second = text.indexOf('fn search', text.indexOf('persona'));
    const lines = text.slice(0, second + 'fn se'.length).split('\n');
    const hover = await session.hover(
      uri,
      lines.length - 1,
      lines[lines.length - 1]!.length
    );
    const value = (hover?.contents as { value: string }).value;
    expect(value).toContain('overrides `Searchable::search`');
    expect(value).toContain('capabilities/Archivist/search.ts');
  });

  it('shows what an interface fn provides on hover', async () => {
    const uri = 'file:///fixtures/interface-hover.pcl';
    await session.open(uri, SEARCHABLE);
    const { line, character } = at(SEARCHABLE, 'search', 2);
    const hover = await session.hover(uri, line, character);
    expect((hover?.contents as { value: string }).value).toContain(
      'provided by interface Searchable to every implementer, as `Searchable::search`'
    );
  });

  it('offers each inherited signature verbatim inside an implementer', async () => {
    const text = `${SEARCHABLE}\npersona Librarian implements Searchable {\n  intent: "x"\n  \n}`;
    const uri = 'file:///fixtures/override-completion.pcl';
    await session.open(uri, text);
    const lines = text.split('\n');
    const line = lines.findIndex((entry) => entry === '  ');
    const items = await session.completion(uri, line, 2);
    const offered = items.find((item) => item.label === 'fn search');
    expect(offered?.insertText).toBe(
      'fn search(q: String) -> { hits: Array<String> }'
    );
    expect(offered?.detail).toContain('redefine Searchable::search');
  });
});
