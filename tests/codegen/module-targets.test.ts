/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a module member in the TypeScript, Markdown and prompt targets (ADR-041 D11)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * No target emitted a module member before ADR-041. TypeScript now names one
 * by its path with `$` — `Review$CriticPersona` — a character no PCL name
 * holds, so the encoding never meets a top-level name, and erasable syntax
 * (no `namespace`, which `--erasableSyntaxOnly` and Node's type stripping
 * refuse). The configuration carries the key the runtime loads it under.
 * Markdown and the prompt title it `Review::Critic`.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import * as ts from 'typescript';
import type * as AST from '../../src/ast';
import {
  collectGenerationContext,
  generateMarkdown,
  generatePrompt,
  generateTypeScript,
} from '../../src/codegen';
import { parse } from '../../src/parser';

const SOURCE = `
persona Critic { intent: "The top-level critic" }
module Review {
  export persona Critic { intent: "Find the weak argument" }
  persona Helper { intent: "Private to Review" }
  export type Report = { verdict: String }
  team Panel { members: [Critic, Helper] }
  workflow Assess { input: Report steps: Critic }
}
team Board { members: [Critic, Review::Critic] }
workflow Outer { input: Review::Report steps: Review::Critic }
`;

function programOf(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

/** Diagnostics of the generated module under `strict` and `erasableSyntaxOnly`. */
function typeCheck(source: string): string[] {
  const fileName = 'generated.ts';
  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    erasableSyntaxOnly: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    lib: ['lib.es2022.d.ts'],
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const readFile = host.readFile.bind(host);
  const getSourceFile = host.getSourceFile.bind(host);
  host.readFile = (name) => (name === fileName ? source : readFile(name));
  host.fileExists = (name) => name === fileName || ts.sys.fileExists(name);
  host.getSourceFile = (name, version, onError, create) =>
    name === fileName
      ? ts.createSourceFile(name, source, version)
      : getSourceFile(name, version, onError, create);
  return ts
    .getPreEmitDiagnostics(ts.createProgram([fileName], options, host))
    .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
}

describe('scenario 27 — TypeScript', () => {
  const emitted = generateTypeScript(programOf(SOURCE));

  it('names a member by its path with `$`, and runs it under its key', () => {
    expect(emitted).toContain('export const Review$CriticConfig = {');
    expect(emitted).toContain('export class Review$CriticPersona {');
    expect(emitted).toContain(
      'export function createReview$Critic(provider?: NonNullable<Parameters<typeof createPersona>[3]>): Review$CriticPersona {'
    );
    expect(emitted).toContain(
      "this.instance = createPersona('Review::Critic', 'Review::Critic', Review$CriticConfig, provider);"
    );
    expect(emitted).toContain('export class Review$PanelTeam {');
    expect(emitted).toContain('export type Review$Report =');
    // Every member is emitted, exported or not: visibility is the source's.
    expect(emitted).toContain('export class Review$HelperPersona {');
  });

  it('keeps a top-level Critic and Review::Critic apart', () => {
    expect(emitted).toContain('export class CriticPersona {');
    expect(emitted).toContain(
      "createPersona('Critic', 'Critic', CriticConfig, provider);"
    );
  });

  it('writes members as the keys they resolve to where they are written', () => {
    // `Critic` inside Review is Review::Critic; at the top level, Critic.
    expect(emitted).toContain('members: ["Review::Critic","Review::Helper"],');
    expect(emitted).toContain('members: ["Critic","Review::Critic"],');
  });

  it('types a workflow input by the identifier its type is emitted under', () => {
    expect(emitted).toContain('async execute(input: Review$Report, options');
    expect(emitted).not.toContain('Review.Report');
  });

  it('compiles under strict and --erasableSyntaxOnly', () => {
    const stub =
      'declare function createRuntime(...args: any[]): any;\n' +
      'declare function createPersona(...args: any[]): any;\n' +
      'declare function createTeam(...args: any[]): any;\n' +
      // The workflows' runtime type, imported under its `$` alias: what a
      // generated workflow reads of it. The SDK's own type is held by
      // tests/codegen/generated-workflow-execution.test.ts.
      'type $PclRuntime = {\n' +
      // ADR-080: the generated module vouches for the program it embeds and
      // passes its digest, so the stub takes the same two arguments.
      '  load(program: unknown, options?: { analysed: "by-host"; digest?: string }): void;\n' +
      '  on(handler: (event: { type: string; workflow: { id: string; currentStep: number } }) => void): () => void;\n' +
      '  runWorkflow(name: string, input: unknown, options?: object): Promise<{ ok: true; value: unknown } | { ok: false; error: Error }>;\n' +
      '};\n';
    const source = emitted
      .split('\n')
      .filter((line) => !line.startsWith('import '))
      .join('\n');
    expect(typeCheck(`${stub}${source}`)).toEqual([]);
  });
});

describe('scenario 28 — Markdown and the prompt', () => {
  it('Markdown titles a member by its key, and documents the module', () => {
    const markdown = generateMarkdown(programOf(SOURCE));
    expect(markdown).toContain('### Review::Critic');
    expect(markdown).toContain('### Critic');
    expect(markdown).toContain('## Modules');
    expect(markdown).toContain(
      '**Exports:** `Review::Critic`, `Review::Report`'
    );
    expect(markdown).toContain('- `Review::Helper` — persona');
    expect(markdown).toContain('  - [Review::Critic](#reviewcritic)');
  });

  it('the prompt of a member is built from the program, its module’s fragments included', () => {
    const program = programOf(`
module Review {
  skill Careful { instructions: "State what you verified." }
  export persona Critic requires(Careful) { intent: "Find the weak argument" }
}
skill Careful { instructions: "The top-level fragment, which is not Review's." }
`);
    const context = collectGenerationContext(program);
    const critic = context.personas.get('Review::Critic')!;
    const prompt = generatePrompt(critic, context);
    expect(prompt).toContain('State what you verified.');
    expect(prompt).not.toContain('The top-level fragment');
  });
});
