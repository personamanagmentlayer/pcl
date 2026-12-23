/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a snippet the editor inserts is a program the analyzer accepts
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Measured 2026-12-08, before this test: the `persona` snippet inserted
 * `config: { model: … }` and `prompts: { … }` (E_SEMANTIC_138), the `team`
 * snippets `name:`, `version:` (E_SEMANTIC_139) and `merge: Primary` /
 * `merge: Consensus` (a capitalised mode, refused), the `workflow` snippets a
 * `name:` (E_SEMANTIC_105), and the `metadata` snippet was offered inside a
 * team. Each snippet is expanded with its default placeholders, placed where
 * the editor offers it, and analyzed: no error.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { InsertTextFormat } from 'vscode-languageserver';
import { PCL_SNIPPETS } from '../../src/lsp/snippets';
import { SKILL_PROPERTIES, TEAM_PROPERTIES } from '../../src/lsp/keywords';
import { generatePropertyCompletions } from '../../src/lsp/completion-items';
import { SKILL_MEMBERS, TEAM_CLAUSES } from '../../src/types';

/** `${1:default}` → default, `${1|a,b|}` → a, `${1}` → nothing. */
function expand(snippet: string): string {
  return snippet
    .replace(/\$\{\d+:([^}]*)\}/g, '$1')
    .replace(/\$\{\d+\|([^,|]*)[^}]*\}/g, '$1')
    .replace(/\$\{\d+\}/g, '');
}

const STUBS =
  'persona PERSONA { intent: "p" }\npersona PERSONA1 { intent: "a" }\n' +
  'persona PERSONA2 { intent: "b" }\npersona PERSONA3 { intent: "c" }\n';

const ACCESS_CAPABILITY =
  'capability readFile { input { path: Path<read> } output { text: String } }\n';

/** The snippet in the place the editor offers it. */
function placed(label: string, context: string, body: string): string {
  switch (context) {
    case 'global':
      return STUBS + body + '\n';
    case 'persona': {
      const intent = label === 'intent' ? '' : '  intent: "x"\n';
      const capabilities =
        label === 'access' ? '  capabilities: [readFile]\n' : '';
      return (
        (label === 'access' ? ACCESS_CAPABILITY : '') +
        `persona P {\n${intent}${capabilities}${body}\n}\n`
      );
    }
    case 'workflow':
      return `${STUBS}workflow W {\n${body}\n  steps: PERSONA1\n}\n`;
    default:
      throw new Error(`no placement for context ${context}`);
  }
}

const CASES = PCL_SNIPPETS.flatMap((snippet) =>
  (snippet.contexts ?? ['global'])
    // An import names a file of a project; there is none here.
    .filter(() => snippet.label !== 'import')
    .map((context) => [snippet.label, context, snippet.snippet] as const)
);

describe.each(CASES)('snippet %s in %s', (label, context, snippet) => {
  it('analyses with no error', () => {
    const source = placed(label, context, expand(snippet));
    const parsed = parse(source);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    expect(parsed.value.errors.map((e) => `${e.code} ${e.message}`)).toEqual(
      []
    );
    const analysis = analyze(parsed.value.program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    expect(analysis.value.errors.map((e) => `${e.code} ${e.message}`)).toEqual(
      []
    );
  });
});

it('covers every snippet but the import', () => {
  expect(new Set(CASES.map(([label]) => label)).size).toBe(
    PCL_SNIPPETS.length - 1
  );
});

describe('a team or skill member the editor completes is one the analyzer accepts', () => {
  it('offers the closed vocabularies, and nothing else', () => {
    expect(TEAM_PROPERTIES).toEqual([...TEAM_CLAUSES]);
    expect(SKILL_PROPERTIES).toEqual([...SKILL_MEMBERS]);
    for (const refused of ['name', 'version', 'metadata']) {
      expect(TEAM_PROPERTIES).not.toContain(refused);
    }
    for (const refused of ['name', 'version']) {
      expect(SKILL_PROPERTIES).not.toContain(refused);
    }
  });

  const blockCompletions = (kind: 'team' | 'skill') =>
    generatePropertyCompletions({
      lineText: '  ',
      declarationType: kind,
      insideBlock: true,
    }).filter((item) => item.insertTextFormat === InsertTextFormat.Snippet);

  it.each(
    blockCompletions('team').map((item) => [item.label, item.insertText!])
  )('team %s compiles as inserted', (label, insert) => {
    const body = expand(insert)
      .replace(/\bA\b/g, 'PERSONA1')
      .replace(/\bB\b/g, 'PERSONA2')
      .replace(/\bMember\b/g, 'PERSONA1');
    const members =
      label === 'members' ? '' : '  members: [PERSONA1, PERSONA2]\n';
    const merge = label === 'weights' ? '  merge: weighted\n' : '';
    const source = `${STUBS}team T {\n${members}${merge}  ${body}\n}\n`;
    const parsed = parse(source);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    expect(parsed.value.errors).toEqual([]);
    const analysis = analyze(parsed.value.program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    expect(analysis.value.errors.map((e) => e.message)).toEqual([]);
  });

  it.each(
    blockCompletions('skill').map((item) => [item.label, item.insertText!])
  )('skill %s compiles as inserted', (_label, insert) => {
    const source = `skill S {\n  instructions: "x"\n  ${expand(insert)}\n}\n`;
    const parsed = parse(source);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    expect(parsed.value.errors).toEqual([]);
    const analysis = analyze(parsed.value.program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    expect(analysis.value.errors.map((e) => e.message)).toEqual([]);
  });
});

it('offers no snippet inside a team: a team has no property to insert', () => {
  expect(
    PCL_SNIPPETS.filter((snippet) => snippet.contexts?.includes('team'))
  ).toEqual([]);
});
