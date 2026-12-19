/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a `state_machine` in the five targets, and back (ADR-054 D10)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Written **and** read (ADR-006): JSON and YAML write `state_machines`, the
 * loader reads it back — at the root and in a module — and a second write is
 * byte for byte the first. TypeScript carries the machine as data, Markdown
 * as two tables, and the prompt target says nothing of it.
 */

import type * as AST from '../../src/ast';
import {
  collectGenerationContext,
  generateJSON,
  generateMarkdown,
  generatePrompt,
  generateTypeScript,
  generateYAML,
} from '../../src/codegen';
import { parseSource } from '../../src/loader';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';

const SOURCE = `persona Author   { intent: "write" capabilities: [notify] }
persona Reviewer { intent: "review" }
capability notify {
  input  { machine: String, from: String, to: String, outcome: String }
  output { sent: Bool }
}
workflow Polish { input: String steps: Author }
state_machine Review {
  initial: Draft
  final: [Done, Rejected]
  max_transitions: 6
  states {
    Draft  { run: Author }
    Check  { run: Reviewer, outcomes: [ok, redo, no] }
    Shine  { run: Polish }
    Done
    Rejected
  }
  transitions {
    Draft -> Check
    Check -> Shine on ok
    Check -> Draft on redo
    Check -> Rejected on [no]
    Shine -> Done
  }
  on_transition {
    Draft -> Check: notify
  }
}
module Desk {
  export persona Clerk { intent: "file" }
  export state_machine Filing {
    initial: Start
    final: [Filed]
    states { Start { run: Clerk } Filed }
    transitions { Start -> Filed }
  }
}
`;

function programOf(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  const analysed = analyze(parsed.value.program);
  if (!analysed.ok) throw new Error('analyze() is expected to return Ok');
  expect(analysed.value.errors.map((e) => `${e.code} ${e.message}`)).toEqual(
    []
  );
  return parsed.value.program;
}

/** Spans are positions in two different texts; members keep their order. */
function shape(node: unknown): unknown {
  return JSON.parse(
    JSON.stringify(node, (key, value) =>
      key === 'span' || key === 'raw' || key === 'keySpan' ? undefined : value
    )
  );
}

function machines(program: AST.Program): AST.StateMachineDeclaration[] {
  const out: AST.StateMachineDeclaration[] = [];
  const visit = (statements: readonly AST.Statement[]) => {
    for (const statement of statements) {
      if (statement.kind === 'StateMachineDeclaration') {
        out.push(statement as AST.StateMachineDeclaration);
      } else if (statement.kind === 'ModuleDeclaration') {
        visit((statement as AST.ModuleDeclaration).body);
      } else if (
        statement.kind === 'ExportDeclaration' &&
        (statement as AST.ExportDeclaration).declaration?.kind ===
          'StateMachineDeclaration'
      ) {
        out.push(
          (statement as AST.ExportDeclaration)
            .declaration as AST.StateMachineDeclaration
        );
      }
    }
  };
  visit(program.statements);
  return out;
}

function reread(document: string, file: string): AST.Program {
  const result = parseSource(document, { file });
  if (!result.ok) throw new Error('parseSource() is expected to return Ok');
  expect(result.value.errors.map((e) => `${e.code}: ${e.message}`)).toEqual([]);
  return result.value.program;
}

const TARGETS = [
  ['JSON', generateJSON, 'program.json'],
  ['YAML', generateYAML, 'program.yaml'],
] as const;

describe('a state machine in a program document', () => {
  const program = programOf(SOURCE);

  it.each(TARGETS)(
    '%s re-reads to the same machines, module included',
    (_label, emit, file) => {
      // `members` spans are document key spans on one side: compared by name.
      const names = (m: AST.StateMachineDeclaration) => ({
        ...(shape(m) as object),
        members: m.members.map((member) => member.name),
        states: m.states.map((s) => ({
          ...(shape(s) as object),
          members: s.members.map((member) => member.name),
        })),
      });
      // A document reads modules before root declarations: compared by name.
      const byName = (list: AST.StateMachineDeclaration[]) =>
        [...list].sort((a, b) => a.id.name.localeCompare(b.id.name)).map(names);
      expect(byName(machines(reread(emit(program), file)))).toEqual(
        byName(machines(program))
      );
    }
  );

  it.each(TARGETS)(
    '%s writes the same bytes a second time',
    (_label, emit, file) => {
      const first = emit(program);
      expect(emit(reread(first, file))).toBe(first);
    }
  );

  it.each(TARGETS)(
    '%s re-imports a program that analyses clean',
    (_label, emit, file) => {
      const analysis = analyze(reread(emit(program), file));
      if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
      expect(analysis.value.errors).toEqual([]);
    }
  );

  it('reads the machine from Markdown frontmatter too', () => {
    const markdown = `---\n${generateYAML(program)}---\n\nNotes.\n`;
    expect(
      machines(reread(markdown, 'program.md'))
        .map((m) => m.id.name)
        .sort()
    ).toEqual(['Filing', 'Review']);
  });

  it('writes the JSON tree ADR-054 D10 names', () => {
    const json = JSON.parse(generateJSON(program));
    expect(json.state_machines.Review).toEqual({
      id: 'Review',
      initial: 'Draft',
      final: ['Done', 'Rejected'],
      max_transitions: 6,
      states: [
        { name: 'Draft', run: 'Author' },
        { name: 'Check', run: 'Reviewer', outcomes: ['ok', 'redo', 'no'] },
        { name: 'Shine', run: 'Polish' },
        { name: 'Done' },
        { name: 'Rejected' },
      ],
      transitions: [
        { from: 'Draft', to: 'Check' },
        { from: 'Check', to: 'Shine', on: ['ok'] },
        { from: 'Check', to: 'Draft', on: ['redo'] },
        { from: 'Check', to: 'Rejected', on: ['no'] },
        { from: 'Shine', to: 'Done' },
      ],
      on_transition: [{ from: 'Draft', to: 'Check', capability: 'notify' }],
    });
    // Without a declared bound, the key is absent: the bound is then the
    // longest path, computed, never a written default.
    expect(json.modules.Desk.state_machines.Filing).not.toHaveProperty(
      'max_transitions'
    );
  });

  it.each([
    ['"states": {}', 'must be a list, in the order written'],
    ['"transitions": [{"from": "A"}]', 'must name both from and to'],
    [
      '"on_transition": [{"from": "A", "to": "B", "capability": "notify()"}]',
      'capability" must be a name',
    ],
    ['"initial": 3', '"state_machines.M.initial" must be a name'],
    ['"max_transitions": "six"', 'must be a whole number'],
    ['"rules": []', 'Unknown field "rules" in a state machine document'],
    ['"id": "Other"', 'must repeat the key'],
    [
      '"states": [{"name": "A", "timeout": 3}]',
      'Unknown field "timeout" in a state',
    ],
  ])('refuses %s', (fields, message) => {
    const document = `{"personas":{"P":{"intent":"p"}},"state_machines":{"M":{${fields}}}}`;
    const result = parseSource(document, { file: 'p.json' });
    if (!result.ok) throw new Error('parseSource() is expected to return Ok');
    expect(result.value.errors.map((e) => e.message).join('\n')).toContain(
      message
    );
  });

  it('a document machine gets the analyzer diagnostics a file gets', () => {
    const document = `{"personas":{"P":{"intent":"p"}},"state_machines":{"M":{"initial":"A","final":["B"],"states":[{"name":"A","run":"P"},{"name":"B"}],"transitions":[{"from":"A","to":"Q"}]}}}`;
    const result = parseSource(document, { file: 'p.json' });
    if (!result.ok) throw new Error('parseSource() is expected to return Ok');
    expect(result.value.errors).toEqual([]);
    const analysis = analyze(result.value.program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    expect(analysis.value.errors.map((e) => e.code)).toContain(
      'E_SEMANTIC_176'
    );
  });
});

describe('the other three targets', () => {
  const program = programOf(SOURCE);

  it('TypeScript carries the machine as data, never as a function', () => {
    const ts = generateTypeScript(program);
    expect(ts).toContain('export const ReviewStateMachine = {');
    expect(ts).toContain(`  id: 'Review',`);
    expect(ts).toContain('  maxTransitions: 6,');
    expect(ts).toContain(
      '  onTransition: [{"from":"Draft","to":"Check","capability":"notify"}],'
    );
    // The module's machine under the name it runs under.
    expect(ts).toContain(`id: 'Desk::Filing',`);
    const block = ts.slice(ts.indexOf('export const ReviewStateMachine'));
    expect(block.slice(0, block.indexOf('} as const;'))).not.toMatch(
      /function|=>/
    );
  });

  it('Markdown prints the states and the transitions in the order written', () => {
    const md = generateMarkdown(program);
    expect(md).toContain('- [State machines](#state-machines)');
    expect(md).toContain('## State machines');
    expect(md).toContain('**Starts in:** `Draft`');
    expect(md).toContain('**Ends in:** `Done`, `Rejected`');
    expect(md).toContain('**At most:** 6 transitions');
    expect(md).toContain('| Check | Reviewer | `ok`, `redo`, `no` |');
    const rows = md
      .split('\n')
      .filter(
        (line) =>
          /^\| (Draft|Check|Shine) \| /.test(line) &&
          line.split('|').length === 6
      );
    expect(rows).toEqual([
      '| Draft | (always) | Check | `notify` |',
      '| Check | `ok` | Shine | — |',
      '| Check | `redo` | Draft | — |',
      '| Check | `no` | Rejected | — |',
      '| Shine | (always) | Done | — |',
    ]);
    expect(md).toContain('**At most:** its longest path (no cycle)');
  });

  it('the prompt of a persona a machine runs says nothing of the machine', () => {
    const context = collectGenerationContext(program);
    const author = program.statements.find(
      (s) =>
        s.kind === 'PersonaDeclaration' &&
        (s as AST.PersonaDeclaration).id.name === 'Reviewer'
    ) as AST.PersonaDeclaration;
    const prompt = generatePrompt(author, context);
    expect(prompt).toContain('intent: review');
    expect(prompt).not.toMatch(/OUTCOME|state machine|state_machine|outcome/i);
    expect(prompt).not.toMatch(/\b(Draft|Check|Shine|Rejected)\b/);
  });

  it('a target refuses to write the call form rather than dropping the call', () => {
    const parsed = parse(
      SOURCE.replace('Draft -> Check: notify', 'Draft -> Check: notify()')
    );
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    expect(() => generateJSON(parsed.value.program)).toThrow('E_SEMANTIC_182');
  });
});
