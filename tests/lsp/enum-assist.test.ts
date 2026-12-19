/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL LSP — an enum in the editor: colours, `Channel.` completion, hover
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Driven over the real protocol (`harness.ts`). Before this, an enum's name
 * and members had no semantic token, `Channel.` offered the whole keyword
 * catalogue, and hovering `Channel.Sms` showed nothing of the value the
 * targets and the runtime read in its place.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
} from '../../src/lsp/semantic-tokens-legend';
import { startLspSession, type LspSession } from './harness';

const URI = 'file:///enum-assist.pcl';
const DOCUMENT = [
  'enum Channel { Email, Sms = "text" }', // 0
  'persona A { intent: "a" }', // 1
  'workflow W {', // 2
  '  input: { channel: Channel }', // 3
  '  when: input.channel == Channel.Sms', // 4
  '  steps: A', // 5
  '}', // 6
  '',
].join('\n');

function prints(data: readonly number[]): string[] {
  const lines = DOCUMENT.split('\n');
  const out: string[] = [];
  let line = 0;
  let character = 0;
  for (let i = 0; i < data.length; i += 5) {
    if (data[i] === 0) character += data[i + 1]!;
    else {
      line += data[i]!;
      character = data[i + 1]!;
    }
    const modifiers = SEMANTIC_TOKEN_MODIFIERS.filter(
      (_, bit) => (data[i + 4]! & (1 << bit)) !== 0
    );
    const word = lines[line]!.slice(character, character + data[i + 2]!);
    out.push(
      `${SEMANTIC_TOKEN_TYPES[data[i + 3]!]}${modifiers.length ? `[${modifiers.join(',')}]` : ''}:${word}@${line}:${character}`
    );
  }
  return out;
}

describe('an enum in the editor', () => {
  let session: LspSession;

  beforeAll(async () => {
    session = await startLspSession();
    await session.open(URI, DOCUMENT);
  });

  afterAll(async () => {
    await session.dispose();
  });

  it('classifies the declaration, its members, a type and a member reference', async () => {
    const result = await session.semanticTokens(URI);
    const tokens = prints(result!.data);
    expect(tokens).toEqual(
      expect.arrayContaining([
        'enum[declaration]:Channel@0:5',
        'enumMember[declaration]:Email@0:15',
        'enumMember[declaration]:Sms@0:22',
        'enum:Channel@3:20',
        'enum:Channel@4:25',
        'enumMember:Sms@4:33',
      ])
    );
    // `input.channel` names no enum: left to the grammar.
    expect(tokens.some((t) => t.includes(':input@'))).toBe(false);
  });

  it('offers the members after `Channel.`, each with its value', async () => {
    const items = await session.completion(URI, 4, 33);
    expect(items.map((item) => [item.label, item.detail])).toEqual([
      ['Email', 'Channel.Email = "Email"'],
      ['Sms', 'Channel.Sms = "text"'],
    ]);
  });

  it('resolves a member item to the enum declaration, lazily', async () => {
    const items = await session.completion(URI, 4, 33);
    const smsItem = items.find((item) => item.label === 'Sms')!;

    // Not computed eagerly: the item from `textDocument/completion` itself
    // carries no documentation yet.
    expect(smsItem.documentation).toBeUndefined();

    const resolved = await session.resolveCompletionItem(smsItem);
    const value = (resolved.documentation as { value: string }).value;
    expect(value).toContain('**Channel.Sms** `(enum member)`');
    expect(value).toContain('Value: `"text"`');
  });

  it('resolves an item with no recognised data unchanged, rather than failing', async () => {
    const plain = { label: 'persona' };
    await expect(session.resolveCompletionItem(plain)).resolves.toEqual(
      plain
    );
  });

  it('offers no member after a name that is not an enum', async () => {
    const items = await session.completion(URI, 4, 14);
    expect(items.map((item) => item.label)).not.toContain('Email');
  });

  it('hovers a member as the value it denotes', async () => {
    const hover = await session.hover(URI, 4, 34);
    expect((hover?.contents as { value: string }).value).toBe(
      '**Channel.Sms** `(enum member)`\n\nValue: `"text"`'
    );
  });

  it('hovers the enum as its declaration and the values it admits', async () => {
    const hover = await session.hover(URI, 3, 22);
    const value = (hover?.contents as { value: string }).value;
    expect(value).toContain('**Channel** `(enum)`');
    expect(value).toContain('enum Channel { Email, Sms = "text" }');
    expect(value).toContain('Admits: `"Email" | "text"`');
  });
});
