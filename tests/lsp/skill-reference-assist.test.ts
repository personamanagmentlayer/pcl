/**
 * ADR-081 D11 — `skills: [ … ]` in the editor: offline completion, a hover
 * naming what a reference composed, and the quick fix that moves a
 * description out of the reference list. The LSP never fetches: it has no
 * path to the fetch step (tests/security/skill-remote-import-graph.test.ts).
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TextDocument } from 'vscode-languageserver-textdocument';
import {
  DiagnosticSeverity,
  type Diagnostic,
  type TextEdit,
} from 'vscode-languageserver/node.js';

import { CodeActionProvider } from '../../src/lsp/code-actions';
import { convertErrorsToDiagnostics } from '../../src/lsp/error-converter';
import {
  skillReferenceCompletions,
  skillReferenceHover,
} from '../../src/lsp/skill-source-assist';
import { loadProgramFile } from '../../src/loader/program-loader';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';

const URI = 'file:///fixture.pcl';

function diagnosticsOf(source: string): Diagnostic[] {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse');
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze');
  return [
    ...convertErrorsToDiagnostics(parsed.value.errors),
    ...convertErrorsToDiagnostics(analysis.value.errors),
    ...convertErrorsToDiagnostics(
      analysis.value.warnings,
      DiagnosticSeverity.Warning
    ),
  ];
}

async function moveFix(source: string): Promise<string> {
  const diagnostics = diagnosticsOf(source).filter(
    (d) => d.code === 'E_SEMANTIC_222'
  );
  expect(diagnostics).toHaveLength(1);
  const actions = await new CodeActionProvider((uri) =>
    uri === URI ? source : undefined
  ).provideCodeActions({
    textDocument: { uri: URI },
    range: diagnostics[0]!.range,
    context: { diagnostics },
  });
  expect(actions.map((a) => a.title)).toEqual([
    'Move "Python expertise" into a skills { } description',
  ]);
  const edits = (actions[0]!.edit?.changes?.[URI] ?? []) as TextEdit[];
  return TextDocument.applyEdits(
    TextDocument.create(URI, 'pcl', 1, source),
    edits
  );
}

describe('quick fix on E_SEMANTIC_222', () => {
  it('moves the description into skills { }, leaving the references', async () => {
    const source =
      'persona P {\n  intent: "x"\n  skills: ["Python expertise", python-basics]\n}\n';
    const fixed = await moveFix(source);
    expect(fixed).toBe(
      'persona P {\n  intent: "x"\n  skills: [python-basics]\n  skills { "Python expertise" }\n}\n'
    );
    expect(
      diagnosticsOf(fixed).filter((d) => d.code === 'E_SEMANTIC_222')
    ).toEqual([]);
  });

  it('handles the last item, and a list left empty', async () => {
    expect(
      await moveFix(
        'persona P {\n  intent: "x"\n  skills: [a, "Python expertise"]\n}\n'
      )
    ).toBe(
      'persona P {\n  intent: "x"\n  skills: [a]\n  skills { "Python expertise" }\n}\n'
    );
    expect(
      await moveFix(
        'persona P {\n  intent: "x"\n  skills: ["Python expertise"]\n}\n'
      )
    ).toBe(
      'persona P {\n  intent: "x"\n  skills: []\n  skills { "Python expertise" }\n}\n'
    );
  });

  it('keeps the document’s CRLF line endings', async () => {
    const fixed = await moveFix(
      'persona P {\r\n  intent: "x"\r\n  skills: ["Python expertise"]\r\n}\r\n'
    );
    expect(fixed).toBe(
      'persona P {\r\n  intent: "x"\r\n  skills: []\r\n  skills { "Python expertise" }\r\n}\r\n'
    );
  });
});

describe('completion in skills: [▮ and hover on a reference', () => {
  let project: string;
  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), 'pcl-adr081-lsp-'));
    writeFileSync(join(project, 'pcl.json'), '{"name":"p","version":"0.0.1"}');
    mkdirSync(join(project, '.claude', 'skills', 'python-basics'), {
      recursive: true,
    });
    writeFileSync(
      join(project, '.claude', 'skills', 'python-basics', 'SKILL.md'),
      '---\nname: python-basics\ndescription: Idiomatic Python.\n---\n\nWrite idiomatic Python.\n'
    );
  });
  afterEach(() => rmSync(project, { recursive: true, force: true }));

  it('offers installed and standard library names, offline', () => {
    const items = skillReferenceCompletions(
      'persona P {\n  skills: [python-b',
      project
    );
    expect(items).not.toBeNull();
    const labels = items!.map((item) => item.label);
    expect(labels).toContain('python-basics');
    expect(labels).toContain('go-expert');
    expect(items!.find((i) => i.label === 'python-basics')!.detail).toBe(
      '.claude/skills/python-basics/SKILL.md'
    );
    expect(items!.find((i) => i.label === 'go-expert')!.detail).toBe(
      'stdlib/languages/go-expert'
    );
  });

  it('offers nothing outside a reference list, or inside a quoted item', () => {
    expect(
      skillReferenceCompletions('persona P {\n  skills { pyth', project)
    ).toBeNull();
    expect(
      skillReferenceCompletions(
        'persona P {\n  skills: [a, b]\n  tags: [x',
        project
      )
    ).toBeNull();
    expect(
      skillReferenceCompletions('persona P {\n  skills: ["./sk', project)
    ).toBeNull();
  });

  it('hovers a reference with what it composed: provenance, description, digest', () => {
    const source = 'persona P {\n  intent: "x"\n  skills: [python-basics]\n}\n';
    writeFileSync(join(project, 'p.pcl'), source);
    const loaded = loadProgramFile(join(project, 'p.pcl'), source);
    expect(loaded.ok).toBe(true);
    const hover = skillReferenceHover(loaded.program, source.indexOf('basics'));
    expect(hover).not.toBeNull();
    expect(hover!.markdown).toContain(
      '**python-basics** `(skill reference)` — composed from `.claude/skills/python-basics/SKILL.md`'
    );
    expect(hover!.markdown).toContain('Idiomatic Python.');
    expect(hover!.markdown).toMatch(/sha256 `[0-9a-f]{16}…`/);
    expect([hover!.span.start.offset, hover!.span.end.offset]).toEqual([
      source.indexOf('python-basics'),
      source.indexOf('python-basics') + 'python-basics'.length,
    ]);
    expect(
      skillReferenceHover(loaded.program, source.indexOf('intent'))
    ).toBeNull();
  });
});
