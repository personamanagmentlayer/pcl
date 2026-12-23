/**
 * LSP integration: parse → analyze → diagnostics → code actions → format.
 *
 * This file used `parseProgram()`, which returns `Ok(program)` and **drops
 * the parse errors** — so every "should parse" case here passed on input the
 * parser refused (`quorum: 2` is not a quorum: the grammar is `N/M`), and the
 * "convert PCL errors" case, guarded by `if (!parseResult.ok)`, never ran.
 * Four cases logged "IMPLEMENTED / NOT YET IMPLEMENTED" and asserted nothing,
 * and the code-action cases asserted `toBeDefined()` on a Promise. Every case
 * now goes through `parse()` and asserts the exact diagnostics, and the
 * code-action cases feed the provider the diagnostic the analyzer really
 * produces.
 */

import type { CodeActionParams } from 'vscode-languageserver';
import type * as AST from '../../src/ast';
import { format } from '../../src/formatter/index';
import { CodeActionProvider } from '../../src/lsp/code-actions';
import { convertErrorsToDiagnostics } from '../../src/lsp/error-converter';
import { parse, parseProgram } from '../../src/parser/index';
import { analyze } from '../../src/semantic/index';
import {
  cleanAnalysis,
  cleanParse,
  compileReport,
  diagnosticsOf,
  type Diagnostic,
} from '../helpers/diagnostics';

const d = (code: string, at: string, message: string): Diagnostic => ({
  code,
  at,
  message,
});

/** The program of `source`, asserting the parse produced no error. */
function programOf(source: string): AST.Program {
  return cleanParse(source).program;
}

/** Statement kinds and names, the structure a formatter must preserve. */
function outline(program: AST.Program): string[] {
  return program.statements.map((statement) =>
    'id' in statement && statement.id && 'name' in statement.id
      ? `${statement.kind}:${statement.id.name}`
      : statement.kind
  );
}

describe('LSP Integration Tests', () => {
  describe('Parser Integration', () => {
    it('should parse valid PCL code with personas and teams', () => {
      const program = programOf(
        `
persona Alice {
  description: "Software architect"
}

persona Bob {
  description: "Security expert"
}

team DevTeam {
  members: [Alice, Bob]
  quorum: 2/2
}
      `.trim()
      );

      expect(outline(program)).toEqual([
        'PersonaDeclaration:Alice',
        'PersonaDeclaration:Bob',
        'TeamDeclaration:DevTeam',
      ]);
      cleanAnalysis(program);
    });

    it('refuses a bare quorum count: the grammar is N/M', () => {
      expect(
        diagnosticsOf(
          parse(
            `
persona Alice { description: "A" }
team DevTeam {
  members: [Alice]
  quorum: 2
}
      `.trim()
          )
        )
      ).toEqual([
        d(
          'E_PARSE_001',
          '5:1',
          '`quorum` is a share of the team, not a count at 5:1'
        ),
      ]);
    });

    it('should detect parse errors in invalid PCL syntax', () => {
      expect(
        diagnosticsOf(
          parse(
            `
persona Alice {
  description: "Invalid" <<<SYNTAX ERROR>>>
}
      `.trim()
          )
        )
      ).toEqual([d('E_PARSE_001', '2:28', 'Unexpected token: LT at 2:28')]);
    });

    it('parseProgram does not drop the parse errors', () => {
      // `parseProgram` is public (src/index.ts). Until 2026-10-18 it returned
      // `Ok(program)` whatever the parser reported, and `transpile()`, built
      // on it, emitted a document with the persona that failed to parse
      // silently missing. It now returns the errors.
      const result = parseProgram(
        'persona Alice {\n  intent: "a" <<<SYNTAX ERROR>>>\n}\npersona Bob { intent: "b" }'
      );

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.map((error) => error.code)).toContain('E_PARSE_001');
    });
  });

  describe('Semantic Analysis Integration', () => {
    it('should detect undefined persona references', () => {
      expect(
        compileReport(
          `
persona Alice {
  description: "Test persona"
}

team TestTeam {
  members: [Alice, UndefinedPersona]
  quorum: 2/2
}
      `.trim()
        )
      ).toEqual({
        parse: [],
        errors: [d('E_TYPE_002', '6:20', 'Unknown persona: UndefinedPersona')],
        warnings: [],
      });
    });

    it('should refuse each team member that is a team, which refuses the cycle', () => {
      expect(
        compileReport(
          `
persona Alice { description: "Test" }

team TeamA {
  members: [Alice, TeamB]
  quorum: 1/1
}

team TeamB {
  members: [Alice, TeamA]
  quorum: 1/1
}
      `.trim()
        )
      ).toEqual({
        parse: [],
        errors: [
          d(
            'E_SEMANTIC_232',
            '4:20',
            'TeamB is a team, not a persona — nested teams are not supported'
          ),
          d(
            'E_SEMANTIC_232',
            '9:20',
            'TeamA is a team, not a persona — nested teams are not supported'
          ),
        ],
        warnings: [],
      });
    });

    it('should detect invalid quorum values', () => {
      // Three diagnostics for one quorum: two errors that say the same thing
      // and a warning on the total.
      expect(
        compileReport(
          `
persona Alice { description: "A" }
persona Bob { description: "B" }

team SmallTeam {
  members: [Alice, Bob]
  quorum: 5/3
}
      `.trim()
        )
      ).toEqual({
        parse: [],
        errors: [
          d('E_SEMANTIC_003', '4:1', 'Quorum 5/3 exceeds member count 2'),
          d('E_SEMANTIC_003', '4:1', 'Quorum required 5 cannot exceed total 3'),
        ],
        warnings: [
          d('E_SEMANTIC_003', '4:1', 'Quorum total 3 exceeds member count 2'),
        ],
      });
    });

    it('should validate conflict order syntax', () => {
      const program = programOf(
        `
persona Alice { description: "A" }
persona Bob { description: "B" }
persona Carol { description: "C" }

team ConflictTeam {
  members: [Alice, Bob, Carol]
  quorum: 2/3
  conflict: Alice > Bob
}
      `.trim()
      );

      expect(diagnosticsOf(analyze(program))).toEqual([]);
    });
  });

  describe('Quick Fix Actions', () => {
    it('a quick fix is offered for the unknown-persona diagnostic the analyzer emits', async () => {
      // The provider used to match the text "Undefined persona"; the analyzer
      // says "Unknown persona: X" under E_TYPE_002. The cases that stood here
      // fed it a hand-written "Undefined persona: …" and tested a message
      // nothing produces. Behaviour of every fix: tests/lsp/code-actions.test.ts.
      const source = `persona Alice { description: "A" }
team T {
  members: [Alice, UndefinedPersona]
  quorum: 1/2
}`;
      const analysis = analyze(programOf(source));
      if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
      const diagnostics = convertErrorsToDiagnostics(analysis.value.errors);
      expect(
        diagnostics.map((diagnostic) => diagnostic.message.split('\n')[0])
      ).toEqual(['Unknown persona: UndefinedPersona']);

      const params: CodeActionParams = {
        textDocument: { uri: 'file:///test.pcl' },
        range: diagnostics[0]!.range,
        context: { diagnostics },
      };
      const actions = await new CodeActionProvider(
        () => source
      ).provideCodeActions(params);

      expect(
        actions.filter((action) => action.kind === 'quickfix')
      ).toHaveLength(1);
    });
  });

  describe('Performance Tests', () => {
    it('should handle large PCL files efficiently', () => {
      const personas = Array.from(
        { length: 100 },
        (_, i) => `
persona Person${i} {
  description: "Person ${i}"
}
      `
      ).join('\n');

      const parseStarted = Date.now();
      const program = programOf(personas);
      const parseElapsed = Date.now() - parseStarted;
      expect(program.statements).toHaveLength(100);
      expect(parseElapsed).toBeLessThan(1000);

      const analyzeStarted = Date.now();
      cleanAnalysis(program);
      expect(Date.now() - analyzeStarted).toBeLessThan(2000);
    });

    it('should refuse each level of a nested team structure once, at its member', () => {
      const program = programOf(
        `
persona Alice { description: "A" }
persona Bob { description: "B" }
persona Carol { description: "C" }

team Level1 {
  members: [Alice]
  quorum: 1/1
}

team Level2 {
  members: [Bob, Level1]
  quorum: 1/2
}

team Level3 {
  members: [Carol, Level2]
  quorum: 1/2
}
      `.trim()
      );

      expect(
        diagnosticsOf(analyze(program)).map((x) => `${x.code} ${x.at}`)
      ).toEqual(['E_SEMANTIC_232 11:18', 'E_SEMANTIC_232 16:20']);
    });
  });

  describe('Edge Cases', () => {
    it('should handle empty source code', () => {
      expect(programOf('').statements).toEqual([]);
    });

    it('should handle whitespace-only source', () => {
      expect(programOf('   \n\n\t  ').statements).toEqual([]);
    });

    it('should handle single persona declaration', () => {
      const program = programOf(
        `
persona Solo {
  description: "Alone"
}
      `.trim()
      );

      expect(outline(program)).toEqual(['PersonaDeclaration:Solo']);
      cleanAnalysis(program);
    });

    it('should handle multiple teams with same personas', () => {
      const program = programOf(
        `
persona Alice { description: "A" }
persona Bob { description: "B" }

team Team1 {
  members: [Alice, Bob]
  quorum: 2/2
}

team Team2 {
  members: [Alice, Bob]
  quorum: 1/2
}
      `.trim()
      );

      expect(diagnosticsOf(analyze(program))).toEqual([]);
    });
  });

  describe('Error Converter (Diagnostics)', () => {
    it('should convert PCL errors to LSP diagnostics, 0-based', () => {
      const result = parse(
        `
persona Alice {
  description: "Test"
  invalid_syntax <<<
}
      `.trim()
      );
      const errors = result.ok ? result.value.errors : result.error;
      expect(diagnosticsOf(result)).toEqual([
        d(
          'E_PARSE_003',
          '3:3',
          'Property "invalid_syntax" has no value at 3:3'
        ),
        d('E_PARSE_001', '3:18', 'Expected property name at 3:18'),
      ]);

      const diagnostics = convertErrorsToDiagnostics(errors);

      expect(
        diagnostics.map((diagnostic) => ({
          line: diagnostic.range.start.line,
          character: diagnostic.range.start.character,
          severity: diagnostic.severity,
        }))
      ).toEqual([
        { line: 2, character: 2, severity: 1 },
        { line: 2, character: 17, severity: 1 },
      ]);
    });

    it('should convert semantic errors to diagnostics', () => {
      const source = `
persona Alice {
  description: "Test"
}

team BadTeam {
  members: [Alice, UndefinedPerson]
  quorum: 10/2
}
      `.trim();
      const analysis = analyze(programOf(source));
      if (!analysis.ok) throw new Error('analyze() is expected to return Ok');

      const diagnostics = convertErrorsToDiagnostics(analysis.value.errors);

      // One diagnostic per error, in order, with the code, the source tag and
      // the 0-based position the compiler's 1-based span becomes.
      expect(
        diagnostics.map((diagnostic) => ({
          code: diagnostic.code,
          source: diagnostic.source,
          severity: diagnostic.severity,
          line: diagnostic.range.start.line,
          character: diagnostic.range.start.character,
          message: diagnostic.message.split('\n')[0],
        }))
      ).toEqual([
        {
          code: 'E_TYPE_002',
          source: 'pcl',
          severity: 1,
          line: 5,
          character: 19,
          message: 'Unknown persona: UndefinedPerson',
        },
        {
          code: 'E_SEMANTIC_003',
          source: 'pcl',
          severity: 1,
          line: 4,
          character: 0,
          message: 'Quorum 10/2 exceeds member count 2',
        },
        {
          code: 'E_SEMANTIC_003',
          source: 'pcl',
          severity: 1,
          line: 4,
          character: 0,
          message: 'Quorum required 10 cannot exceed total 2',
        },
      ]);
    });

    it('should handle empty error array', () => {
      expect(convertErrorsToDiagnostics([])).toEqual([]);
    });
  });

  describe('Formatting', () => {
    // The formatter indents by brace depth and puts a space before `{`; it does
    // not break lines inside a line. The cases pin what it does, and that its
    // output is the same document: it parses cleanly, to the same outline, and
    // formatting twice changes nothing.
    const cases: [string, string, string][] = [
      [
        'a compact persona',
        'persona Alice{description:"Test"}',
        'persona Alice {description: "Test"}\n',
      ],
      [
        'a persona and a team',
        'persona Alice{description:"A"}\nteam Dev{members:[Alice]quorum:1/1}',
        'persona Alice {description: "A"}\nteam Dev {members: [Alice]quorum: 1/1}\n',
      ],
      [
        'a persona with a skills list',
        'persona Alice{description:"Test"skills:["coding"]}',
        'persona Alice {description: "Test"skills: ["coding"]}\n',
      ],
    ];

    it.each(cases)('formats %s', (_name, source, expected) => {
      const formatted = format(source);

      expect(formatted).toBe(expected);
      expect(format(formatted)).toBe(formatted);
      // The same document: it parses cleanly, to the same declarations.
      expect(outline(cleanParse(formatted).program)).toEqual(
        outline(cleanParse(source).program)
      );
    });

    it('preserves the declarations of a document it reformats', () => {
      const source = `
persona Alice {
  description: "Software Engineer"
}
      `.trim();

      const formatted = format(source);

      expect(outline(cleanParse(formatted).program)).toEqual(
        outline(cleanParse(source).program)
      );
    });

    it('indents the body of a block', () => {
      const formatted = format('persona Alice {\ndescription: "Test"\n}');

      expect(formatted).toBe('persona Alice {\n  description: "Test"\n}\n');
    });

    it('turns empty input into a single newline', () => {
      expect(format('')).toBe('\n');
    });

    it('honours the indentation option', () => {
      const source = 'persona Alice {\ndescription: "Test"\n}';

      expect(format(source, { tabSize: 4, insertSpaces: true })).toBe(
        'persona Alice {\n    description: "Test"\n}\n'
      );
      expect(format(source, { tabSize: 4, insertSpaces: false })).toBe(
        'persona Alice {\n\tdescription: "Test"\n}\n'
      );
    });
  });

  describe('Integration: Full LSP Workflow', () => {
    it('should handle complete edit workflow', () => {
      const source = `
persona Alice {
  description: "Developer"
}

persona Bob {
  description: "Reviewer"
}

team DevTeam {
  members: [Alice, Bob]
  quorum: 1/2
}
      `.trim();

      // 1. Parse and 2. analyze: a clean document has no diagnostic at all.
      const analysis = cleanAnalysis(programOf(source));
      expect(convertErrorsToDiagnostics(analysis.errors)).toEqual([]);

      // 3. Format, and 4. the formatted document is still the same program.
      const formatted = format(source);
      expect(outline(cleanParse(formatted).program)).toEqual(
        outline(programOf(source))
      );
      cleanAnalysis(cleanParse(formatted).program);
    });

    it('should handle error recovery workflow', async () => {
      const source = `
persona Alice {
  description: "Test"
}

team BadTeam {
  members: [Alice, UndefinedPerson]
  quorum: 10/2
}
      `.trim();
      const analysis = analyze(programOf(source));
      if (!analysis.ok) throw new Error('analyze() is expected to return Ok');

      const diagnostics = convertErrorsToDiagnostics(analysis.value.errors);
      expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
        'E_TYPE_002',
        'E_SEMANTIC_003',
        'E_SEMANTIC_003',
      ]);

      // Every diagnostic at once, as an editor sends them: only the unknown
      // persona has a fix, and it is the one offered.
      const actions = await new CodeActionProvider(
        () => source
      ).provideCodeActions({
        textDocument: { uri: 'file:///test.pcl' },
        range: diagnostics[0]!.range,
        context: { diagnostics },
      });
      expect(actions.map((action) => action.title)).toEqual([
        "Create persona 'UndefinedPerson'",
      ]);
    });
  });
});
