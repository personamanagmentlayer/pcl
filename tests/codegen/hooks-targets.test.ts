/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — lifecycle hooks in the five targets and back (ADR-027 D8)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The persona and workflow exports used to report every hook as lost. A hook
 * now has a document spelling — `hooks: { onActivate: seen }` on the persona,
 * the team or the workflow — that the three readers read back, as a fixed
 * point. TypeScript carries it as values, Markdown for a reader, and the
 * prompt not at all: a hook is not an instruction to a model.
 */

import { parse as parseYAML } from 'yaml';

import type * as AST from '../../src/ast';
import {
  collectGenerationContext,
  generateJSON,
  generateMarkdown,
  generatePrompt,
  generateTypeScript,
  generateYAML,
} from '../../src/codegen';
import {
  parseSource,
  unwritableMembers,
  unwritableWorkflowMembers,
} from '../../src/loader';
import { parse } from '../../src/parser';

const SOURCE = `capability seen { input { persona: String } output { ok: Bool } }
capability merging { input { team: String, responses: Int } output { ok: Bool } }
capability stepped { input { workflow: String, step: String, status: String } output { ok: Bool } }
persona P {
  intent: "p"
  capabilities: [seen, merging, stepped]
  @onActivate(seen)
}
persona Q { intent: "q" capabilities: [seen, merging, stepped] }
team T {
  members: [P, Q]
  merge: consensus
  @beforeMerge(merging)
}
workflow W {
  @onStep(stepped)
  steps: P
}
`;

function program(): AST.Program {
  const parsed = parse(SOURCE);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  return parsed.value.program;
}

describe.each([
  ['json', generateJSON, (text: string) => JSON.parse(text)],
  ['yaml', generateYAML, (text: string) => parseYAML(text)],
] as const)('%s', (format, write, read) => {
  const first = write(program());

  it('writes the hooks on the persona, the team and the workflow', () => {
    const document = read(first) as {
      personas: Record<string, { hooks?: unknown }>;
      teams: Record<string, { hooks?: unknown }>;
      workflows: Record<string, { hooks?: unknown }>;
    };
    expect(document.personas.P!.hooks).toEqual({ onActivate: 'seen' });
    expect(document.teams.T!.hooks).toEqual({ beforeMerge: 'merging' });
    expect(document.workflows.W!.hooks).toEqual({ onStep: 'stepped' });
  });

  it('reads them back as a fixed point', () => {
    const reread = parseSource(first, { format });
    if (!reread.ok) throw new Error('parseSource() is expected to return Ok');
    expect(reread.value.errors.map((e) => e.message)).toEqual([]);
    expect(write(reread.value.program)).toBe(first);
  });
});

describe('the export no longer reports hooks as lost', () => {
  it('names only a refused body form', () => {
    const statements = program().statements;
    const persona = statements.find(
      (s): s is AST.PersonaDeclaration => s.kind === 'PersonaDeclaration'
    )!;
    const workflow = statements.find(
      (s): s is AST.WorkflowDeclaration => s.kind === 'WorkflowDeclaration'
    )!;
    expect(unwritableMembers(persona)).toEqual([]);
    expect(unwritableWorkflowMembers(workflow)).toEqual([]);
  });
});

describe('the one-way targets', () => {
  it('TypeScript carries the hooks as values', () => {
    const code = generateTypeScript(program());
    expect(code).toContain('hooks: {"onActivate":"seen"},');
    expect(code).toContain('hooks: {"beforeMerge":"merging"},');
    expect(code).toContain('hooks: {"onStep":"stepped"},');
  });

  it('Markdown lists them for a reader', () => {
    const markdown = generateMarkdown(program());
    expect(markdown).toContain('**Hooks:** `onActivate` → `seen`');
    expect(markdown).toContain('**Hooks:** `beforeMerge` → `merging`');
    expect(markdown).toContain('**Hooks:** `onStep` → `stepped`');
  });

  it('the prompt says nothing of them: a hook is not an instruction', () => {
    const ast = program();
    const persona = ast.statements.find(
      (s): s is AST.PersonaDeclaration =>
        s.kind === 'PersonaDeclaration' && s.id.name === 'P'
    )!;
    const prompt = generatePrompt(persona, {}, collectGenerationContext(ast));
    expect(prompt).not.toContain('onActivate');
    expect(prompt).not.toContain('hook');
  });
});
