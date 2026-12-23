/**
 * ═══════════════════════════════════════════════════════════════════════════
 * Quick fixes: a real diagnostic in, an edit out, a document that compiles
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * This file used to hold 889 lines about a provider whose quick fixes matched
 * the text "Undefined persona" — a sentence no component emits (the analyzer
 * says "Unknown persona", `E_TYPE_002`) — and whose refactorings parsed an
 * empty string. Every case fed it a hand-written diagnostic, so every case
 * passed while no real diagnostic ever produced an action.
 *
 * The rule here is the opposite one. A case starts from PCL source, takes the
 * diagnostics the **real analyzer** produces for it, asks the provider for
 * actions, applies the edits it returns, and then checks the edited document
 * with the real parser and analyzer: the fix must make the diagnostic go away
 * and introduce no other error.
 */

import { TextDocument } from 'vscode-languageserver-textdocument';
import {
  DiagnosticSeverity,
  type CodeAction,
  type Diagnostic,
  type Range,
  type TextEdit,
} from 'vscode-languageserver/node.js';

import { getServerCapabilities } from '../../src/lsp/capabilities';
import { CodeActionProvider } from '../../src/lsp/code-actions';
import { convertErrorsToDiagnostics } from '../../src/lsp/error-converter';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';

import { startLspSession } from './harness';

const URI = 'file:///fixture.pcl';

/** The diagnostics a document really has: parse errors, then analysis. */
function diagnosticsOf(source: string): Diagnostic[] {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  if (parsed.value.errors.length > 0) {
    return convertErrorsToDiagnostics(parsed.value.errors);
  }
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return [
    ...convertErrorsToDiagnostics(analysis.value.errors),
    ...convertErrorsToDiagnostics(
      analysis.value.warnings,
      DiagnosticSeverity.Warning
    ),
  ];
}

/** Error codes of a document, parse and analysis together. */
function errorCodes(source: string): string[] {
  return diagnosticsOf(source)
    .filter((diagnostic) => diagnostic.severity === DiagnosticSeverity.Error)
    .map((diagnostic) => String(diagnostic.code));
}

/** Apply LSP edits with the library's own implementation. */
function apply(source: string, edits: TextEdit[]): string {
  return TextDocument.applyEdits(
    TextDocument.create(URI, 'pcl', 1, source),
    edits
  );
}

function editsOf(action: CodeAction): TextEdit[] {
  return action.edit?.changes?.[URI] ?? [];
}

async function quickFixes(
  source: string,
  only?: string[]
): Promise<{ diagnostics: Diagnostic[]; actions: CodeAction[] }> {
  const diagnostics = diagnosticsOf(source);
  const range: Range = diagnostics[0]?.range ?? {
    start: { line: 0, character: 0 },
    end: { line: 0, character: 0 },
  };
  const actions = await new CodeActionProvider((uri) =>
    uri === URI ? source : undefined
  ).provideCodeActions({
    textDocument: { uri: URI },
    range,
    context: { diagnostics, only },
  });
  return { diagnostics, actions };
}

describe('E_TYPE_002: an unknown persona', () => {
  const WITH_NEWLINE = `persona Alice { description: "A" }
team T {
  members: [Alice, Ghost]
  quorum: 1/2
}
`;

  it('starts from a diagnostic the analyzer really emits', () => {
    expect(
      diagnosticsOf(WITH_NEWLINE).map((d) => [d.code, d.message.split('\n')[0]])
    ).toEqual([['E_TYPE_002', 'Unknown persona: Ghost']]);
  });

  it('offers to create it, and the document compiles after the edit', async () => {
    const { actions } = await quickFixes(WITH_NEWLINE);

    expect(actions.map((action) => [action.kind, action.title])).toEqual([
      ['quickfix', "Create persona 'Ghost'"],
    ]);

    const fixed = apply(WITH_NEWLINE, editsOf(actions[0]!));
    expect(fixed).toContain('persona Ghost {');
    expect(errorCodes(fixed)).toEqual([]);
  });

  it('attaches the fix to the diagnostic it answers', async () => {
    const { actions, diagnostics } = await quickFixes(WITH_NEWLINE);
    expect(actions[0]!.diagnostics).toEqual(diagnostics);
  });

  // The declaration is appended after one blank line, in the document's own
  // line endings, whatever the document ends with.
  it.each([
    ['no trailing newline', WITH_NEWLINE.trimEnd(), '\n'],
    ['a trailing newline', WITH_NEWLINE, '\n'],
    ['a trailing blank line', `${WITH_NEWLINE}\n`, '\n'],
    ['CRLF line endings', WITH_NEWLINE.replace(/\n/g, '\r\n'), '\r\n'],
    [
      'CRLF without a trailing newline',
      WITH_NEWLINE.trimEnd().replace(/\n/g, '\r\n'),
      '\r\n',
    ],
  ])('appends cleanly to a document with %s', async (_name, source, eol) => {
    const { actions } = await quickFixes(source);
    expect(actions).toHaveLength(1);

    const fixed = apply(source, editsOf(actions[0]!));
    expect(errorCodes(fixed)).toEqual([]);
    expect(fixed).toBe(
      `${source.trimEnd()}${eol}${eol}persona Ghost {${eol}  intent: "Describe Ghost"${eol}}${eol}`
    );
  });

  it('offers nothing for an unknown type, which shares the code', async () => {
    const source = [
      'type X = Missing',
      'persona P {',
      '  intent: "x"',
      '}',
      '',
    ].join('\n');
    const diagnostics = diagnosticsOf(source);
    expect(diagnostics.map((d) => d.code)).toEqual(['E_TYPE_002']);
    expect(diagnostics[0]!.message).toMatch(/^Unknown type: Missing/);

    const { actions } = await quickFixes(source);
    expect(actions).toEqual([]);
  });
});

describe('E_SEMANTIC_031: an unknown parent persona', () => {
  const EXTENDS_UNKNOWN = `persona Alice extends Ghost {\n  intent: "x"\n}\n`;

  it('starts from a diagnostic the analyzer really emits', () => {
    expect(
      diagnosticsOf(EXTENDS_UNKNOWN).map((d) => [
        d.code,
        d.message.split('\n')[0],
      ])
    ).toEqual([['E_SEMANTIC_031', 'Unknown parent persona: Ghost']]);
  });

  it('offers to create it, the same fix as an unknown persona reference', async () => {
    const { actions } = await quickFixes(EXTENDS_UNKNOWN);

    expect(actions.map((action) => [action.kind, action.title])).toEqual([
      ['quickfix', "Create persona 'Ghost'"],
    ]);

    const fixed = apply(EXTENDS_UNKNOWN, editsOf(actions[0]!));
    expect(fixed).toContain('persona Ghost {');
    expect(errorCodes(fixed)).toEqual([]);
  });
});

describe('E_SEMANTIC_011: an unbounded iteration', () => {
  const PERSONAS = `persona A { description: "A" }
persona B { description: "B" }
`;

  it('bounds a feedback loop on the operator', async () => {
    const source = `${PERSONAS}workflow W {
  steps: A <-> B
}
`;
    const { diagnostics, actions } = await quickFixes(source);
    expect(diagnostics.map((d) => d.code)).toEqual(['E_SEMANTIC_011']);
    expect(actions.map((a) => a.title)).toEqual([
      'Bound the feedback loop to 3 rounds',
    ]);

    const fixed = apply(source, editsOf(actions[0]!));
    expect(fixed).toContain('A <->(3) B');
    expect(errorCodes(fixed)).toEqual([]);
  });

  it('gives a loop its count', async () => {
    const source = `${PERSONAS}workflow W {
  steps: loop A
}
`;
    const { diagnostics, actions } = await quickFixes(source);
    expect(diagnostics.map((d) => d.code)).toEqual(['E_SEMANTIC_011']);
    expect(actions.map((a) => a.title)).toEqual(['Run the loop 3 times']);

    const fixed = apply(source, editsOf(actions[0]!));
    expect(fixed).toContain('loop A times 3');
    expect(errorCodes(fixed)).toEqual([]);
  });

  it('gives an escalation its rounds', async () => {
    const source = `${PERSONAS}persona Debugger { description: "D" }
workflow W {
  on_failure: escalate(Debugger)
  steps: A -> B
}
`;
    const { diagnostics, actions } = await quickFixes(source);
    expect(diagnostics.map((d) => d.code)).toEqual(['E_SEMANTIC_011']);
    expect(actions.map((a) => a.title)).toEqual([
      'Limit escalation to 2 rounds',
    ]);

    const fixed = apply(source, editsOf(actions[0]!));
    expect(fixed).toContain('escalate(Debugger, 2)');
    expect(errorCodes(fixed)).toEqual([]);
  });

  it('works on CRLF documents', async () => {
    const source = `${PERSONAS}workflow W {
  steps: A <-> B
}
`.replace(/\n/g, '\r\n');
    const { actions } = await quickFixes(source);
    expect(errorCodes(apply(source, editsOf(actions[0]!)))).toEqual([]);
  });

  it('offers nothing when the range is not a form it knows', async () => {
    const source = `${PERSONAS}workflow W {\n  steps: A -> B\n}\n`;
    const provider = new CodeActionProvider(() => source);
    const actions = await provider.provideCodeActions({
      textDocument: { uri: URI },
      range: {
        start: { line: 3, character: 2 },
        end: { line: 3, character: 8 },
      },
      context: {
        diagnostics: [
          {
            code: 'E_SEMANTIC_011',
            message: 'Unbounded something',
            range: {
              start: { line: 3, character: 9 },
              end: { line: 3, character: 15 },
            },
          },
        ],
      },
    });
    expect(actions).toEqual([]);
  });
});

describe('what a quick fix refuses to do', () => {
  const SOURCE = `persona A { description: "A" }
team T {
  members: [A, Ghost]
  quorum: 1/2
}
`;

  it('offers nothing for a document the server does not have', async () => {
    // The old provider parsed `source = ''` and edited a file nobody opened.
    const provider = new CodeActionProvider(() => undefined);
    const actions = await provider.provideCodeActions({
      textDocument: { uri: URI },
      range: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 0 },
      },
      context: { diagnostics: diagnosticsOf(SOURCE) },
    });
    expect(actions).toEqual([]);
  });

  it('offers nothing when the client asked for another kind', async () => {
    const { actions } = await quickFixes(SOURCE, ['refactor', 'source']);
    expect(actions).toEqual([]);
  });

  it('offers a quick fix when the client asked for quickfix', async () => {
    const { actions } = await quickFixes(SOURCE, ['quickfix']);
    expect(actions).toHaveLength(1);
  });

  /** A hand-made diagnostic: only for what the analyzer cannot be made to say. */
  async function actionsFor(diagnostic: Partial<Diagnostic>) {
    const provider = new CodeActionProvider(() => SOURCE);
    return provider.provideCodeActions({
      textDocument: { uri: URI },
      range: {
        start: { line: 2, character: 0 },
        end: { line: 2, character: 5 },
      },
      context: {
        diagnostics: [
          {
            message: 'whatever the analyzer chooses to say',
            range: {
              start: { line: 2, character: 20 },
              end: { line: 2, character: 25 },
            },
            ...diagnostic,
          },
        ],
      },
    });
  }

  it('matches on the diagnostic code: the same data under another code does nothing', async () => {
    const actions = await actionsFor({
      code: 'E_SEMANTIC_001',
      data: { kind: 'unknown-persona', name: 'Ghost' },
    });
    expect(actions).toEqual([]);
  });

  it('reads no message text: any wording with the right code and kind gets the fix', async () => {
    const actions = await actionsFor({
      code: 'E_TYPE_002',
      message: 'Ghost n’existe pas',
      data: { kind: 'unknown-persona', name: 'Ghost' },
    });
    expect(actions.map((action) => action.title)).toEqual([
      "Create persona 'Ghost'",
    ]);
  });

  it('reads no message text: "Unknown persona" without the kind gets nothing', async () => {
    const actions = await actionsFor({
      code: 'E_TYPE_002',
      message: 'Unknown persona: Ghost',
    });
    expect(actions).toEqual([]);
  });

  it('does not invent a persona from a name that is not an identifier', async () => {
    const actions = await actionsFor({
      code: 'E_TYPE_002',
      data: { kind: 'unknown-persona', name: 'bad name { }' },
    });
    expect(actions).toEqual([]);
  });
});

describe('E_TYPE_002 carries what it is about, as data', () => {
  // The analyzer tags every site that reports E_TYPE_002 with a `kind` and the
  // `name` it could not resolve; the LSP diagnostic carries them as `data`.
  const SITES: [string, string, string, string, boolean][] = [
    [
      'a team member',
      'persona A { intent: "a" }\nteam T {\n  members: [A, Ghost]\n  quorum: 1/2\n}\n',
      'unknown-persona',
      'Ghost',
      true,
    ],
    [
      'a team primary',
      'persona A { intent: "a" }\nteam T {\n  members: [A]\n  primary: Ghost\n}\n',
      'unknown-persona',
      'Ghost',
      true,
    ],
    [
      'a workflow step',
      'persona A { intent: "a" }\nworkflow W {\n  steps: A -> Ghost\n}\n',
      'unknown-persona',
      'Ghost',
      true,
    ],
    ['a type', 'type X = Missing\n', 'unknown-type', 'Missing', false],
    [
      'an identifier in an expression',
      'persona P {\n  when_x: ghost + 1\n}\n',
      'unknown-identifier',
      'ghost',
      false,
    ],
    ['an export', 'export { Nope }\n', 'unknown-export', 'Nope', false],
  ];

  it.each(SITES)('%s', async (_name, source, kind, name, hasFix) => {
    const unknown = diagnosticsOf(source).filter(
      (d) => d.code === 'E_TYPE_002'
    );
    expect(unknown).toHaveLength(1);
    expect(unknown[0]!.data).toMatchObject({ kind, name });

    const { actions } = await quickFixes(source);
    expect(actions.map((action) => action.title)).toEqual(
      hasFix ? [`Create persona '${name}'`] : []
    );
  });
});

describe('the server', () => {
  it('advertises quick fixes and nothing it does not do', () => {
    expect(getServerCapabilities().codeActionProvider).toEqual({
      codeActionKinds: ['quickfix'],
    });
  });

  it('answers a code-action request for an open document with the fix', async () => {
    const session = await startLspSession();
    try {
      const source = `persona Alice { description: "A" }
team T {
  members: [Alice, Ghost]
  quorum: 1/2
}
`;
      const uri = 'file:///fixtures/quickfix.pcl';
      const diagnostics = await session.open(uri, source);
      expect(diagnostics.map((d) => d.code)).toEqual(['E_TYPE_002']);

      const actions = await session.codeActions(
        uri,
        diagnostics[0]!.range,
        diagnostics
      );

      // Wired to the DocumentManager: the fix exists because the server knows
      // the document, not because the test handed it a string.
      expect(actions).toHaveLength(1);
      const action = actions![0] as CodeAction;
      expect(action.title).toBe("Create persona 'Ghost'");
      const edits = action.edit!.changes![uri]!;
      expect(errorCodes(apply(source, edits))).toEqual([]);

      await session.close(uri);
      await expect(
        session.codeActions(uri, diagnostics[0]!.range, diagnostics)
      ).resolves.toEqual([]);
    } finally {
      await session.dispose();
    }
  });
});
