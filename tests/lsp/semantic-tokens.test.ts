/**
 * ═══════════════════════════════════════════════════════════════════════════
 * Semantic tokens — the LSP's own contextual classification
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `capabilities.ts` used to advertise `semanticTokensProvider` with no
 * `textDocument/semanticTokens/*` handler behind it: declared-and-inert
 * surface (`.claude/CLAUDE.md`'s zero-tolerance rule). An editor that asked
 * for tokens got nothing back, silently.
 *
 * These tests drive the real server over the real protocol (`harness.ts`)
 * and decode the wire's delta-encoded quintuples back into absolute
 * positions, the same way a real client would, so a regression here is a
 * regression a human would actually see as wrong colours in an editor.
 */

import {
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
} from '../../src/lsp/semantic-tokens-legend';
import { startLspSession, type LspSession } from './harness';

interface DecodedToken {
  readonly line: number;
  readonly character: number;
  readonly length: number;
  readonly tokenType: string;
  readonly tokenModifiers: readonly string[];
}

function decode(data: readonly number[]): DecodedToken[] {
  const tokens: DecodedToken[] = [];
  let line = 0;
  let character = 0;
  for (let i = 0; i < data.length; i += 5) {
    const deltaLine = data[i]!;
    const deltaChar = data[i + 1]!;
    if (deltaLine === 0) {
      character += deltaChar;
    } else {
      line += deltaLine;
      character = deltaChar;
    }
    const length = data[i + 2]!;
    const tokenType = SEMANTIC_TOKEN_TYPES[data[i + 3]!]!;
    const modifierBits = data[i + 4]!;
    const tokenModifiers = SEMANTIC_TOKEN_MODIFIERS.filter(
      (_, bit) => (modifierBits & (1 << bit)) !== 0
    );
    tokens.push({ line, character, length, tokenType, tokenModifiers });
  }
  return tokens;
}

/** `name@line:character` — the comparable, readable form. */
function fingerprint(tokens: readonly DecodedToken[], text: string): string[] {
  const lines = text.split('\n');
  return tokens.map((token) => {
    const word = lines[token.line]!.slice(
      token.character,
      token.character + token.length
    );
    const modifiers = token.tokenModifiers.length
      ? `[${token.tokenModifiers.join(',')}]`
      : '';
    return `${token.tokenType}${modifiers}:${word}@${token.line}:${token.character}`;
  });
}

const DOCUMENT = [
  'persona Base {',
  '  intent: "base"',
  '}',
  '',
  'interface Auditable {',
  '  intent: String',
  '}',
  '',
  'persona Reviewer extends Base implements Auditable {',
  '  intent: "Review a patch for security"',
  '  risk: critical because "writes to production"',
  '  approval {',
  '    default within 15m',
  '    role("release-manager")',
  '    capability Deploy agent(Base)',
  '    capability Search requester',
  '  }',
  '  @onActivate(notify)',
  '}',
  '',
  'team Pair {',
  '  members: [Reviewer, Base]',
  '  primary: Reviewer',
  '  merge: consensus',
  '}',
  '',
  'workflow Pipeline {',
  '  steps: Reviewer >>> Base',
  '}',
  '',
].join('\n');

const URI = 'file:///fixtures/semantic-tokens.pcl';

describe('semantic tokens', () => {
  let session: LspSession;

  beforeAll(async () => {
    session = await startLspSession();
  });

  afterAll(async () => {
    await session.dispose();
  });

  it('advertises full, delta and range — each with a real handler', () => {
    const capabilities = session.initializeResult.capabilities;
    expect(capabilities.semanticTokensProvider).toMatchObject({
      full: { delta: true },
      range: true,
    });
  });

  it('classifies every declared entity name at its declaration', async () => {
    await session.open(URI, DOCUMENT);
    const result = await session.semanticTokens(URI);
    expect(result).not.toBeNull();
    const tokens = decode(result!.data);
    const prints = fingerprint(tokens, DOCUMENT);

    expect(prints).toContain('class[declaration]:Base@0:8');
    expect(prints).toContain('class[declaration]:Auditable@4:10');
    expect(prints).toContain('class[declaration]:Reviewer@8:8');
    expect(prints).toContain('class[declaration]:Pair@20:5');
    expect(prints).toContain('class[declaration]:Pipeline@26:9');
  });

  it('classifies a reference back to a declared entity the same way', async () => {
    const result = await session.semanticTokens(URI);
    const tokens = decode(result!.data);
    const prints = fingerprint(tokens, DOCUMENT);

    // `extends Base`, `implements Auditable`
    expect(prints).toContain('class:Base@8:25');
    expect(prints).toContain('class:Auditable@8:41');
    // `agent(Base)` inside the approval block
    expect(prints).toContain('class:Base@14:28');
    // `members: [Reviewer, Base]`
    expect(prints).toContain('class:Reviewer@21:12');
    expect(prints).toContain('class:Base@21:22');
    // `steps: Reviewer >>> Base`
    expect(prints).toContain('class:Reviewer@27:9');
    expect(prints).toContain('class:Base@27:22');
  });

  it('classifies a risk level as an enum member, not a bare word', async () => {
    const result = await session.semanticTokens(URI);
    const tokens = decode(result!.data);
    const prints = fingerprint(tokens, DOCUMENT);

    expect(prints).toContain('enumMember:critical@10:8');
  });

  it('classifies each approval decider keyword distinctly', async () => {
    const result = await session.semanticTokens(URI);
    const tokens = decode(result!.data);
    const prints = fingerprint(tokens, DOCUMENT);

    expect(prints).toContain('function:role@13:4');
    expect(prints).toContain('function:agent@14:22');
    expect(prints).toContain('function:requester@15:22');
  });

  it('classifies a lifecycle hook as an event, covering its @ and name', async () => {
    const result = await session.semanticTokens(URI);
    const tokens = decode(result!.data);
    const prints = fingerprint(tokens, DOCUMENT);

    expect(prints).toContain('event:@onActivate@17:2');
  });

  it('answers an empty token list for a document that does not parse', async () => {
    const uri = 'file:///fixtures/semantic-tokens-broken.pcl';
    await session.open(uri, 'persona {{{\n');
    const result = await session.semanticTokens(uri);
    expect(result).not.toBeNull();
    expect(result!.data).toEqual([]);
    await session.close(uri);
  });

  it('answers nothing crash-worthy for a document never opened', async () => {
    const result = await session.semanticTokens('file:///never-opened.pcl');
    expect(result).not.toBeNull();
    expect(result!.data).toEqual([]);
  });

  it('is deterministic for the same document', async () => {
    const first = await session.semanticTokens(URI);
    const second = await session.semanticTokens(URI);
    expect(decode(first!.data)).toEqual(decode(second!.data));
  });

  it('answers a range request limited to the tokens inside it', async () => {
    // Just the `persona Base { }` block, lines 0-2.
    const result = await session.semanticTokensRange(URI, {
      start: { line: 0, character: 0 },
      end: { line: 2, character: 1 },
    });
    expect(result).not.toBeNull();
    const tokens = decode(result!.data);
    const prints = fingerprint(tokens, DOCUMENT);

    expect(prints).toEqual(['class[declaration]:Base@0:8']);
  });

  it('answers a delta against the previous full result', async () => {
    const full = await session.semanticTokens(URI);
    expect(full).not.toBeNull();
    const resultId = (full as { resultId?: string }).resultId;
    expect(typeof resultId).toBe('string');

    const delta = await session.semanticTokensDelta(URI, resultId!);
    expect(delta).not.toBeNull();
    // Nothing changed between the two requests: either no edits, or an
    // edits array that rewrites the data to the identical sequence.
    if ('edits' in (delta as object)) {
      const edits = (delta as { edits: unknown[] }).edits;
      expect(Array.isArray(edits)).toBe(true);
    } else {
      expect((delta as { data: number[] }).data).toEqual(full!.data);
    }
  });

  afterAll(async () => {
    await session.close(URI);
  });
});
