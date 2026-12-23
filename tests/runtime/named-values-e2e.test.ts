/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a template's text, end to end (ADR-042)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The defect that opened ADR-042: `intent: \`Review ${language} code\`` compiled
 * with no diagnostic, and the property vanished from the prompt the runtime
 * sent and from every export. These cases follow one family of personas —
 * `Reviewer`, and two descendants that redefine its `language` — from the
 * `.pcl` to the **system prompt a provider receives** (recorded by the
 * scripted provider), to the prompt target, the TypeScript and Markdown
 * targets, and `pcl explain`: the compiled prompt and the executed prompt
 * carry the same substituted text.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { unfoldedNamedValue } from '../../src/ast';
import {
  collectGenerationContext,
  generate,
  generatePrompt,
} from '../../src/codegen';
import { parseCommand } from '../../src/commands';
import { programAsLoaded } from '../../src/compose/loaded-program';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import {
  createRuntime,
  VerifierRegistry,
  type Message,
} from '../../src/runtime';
import {
  constraintsFromBlock,
  fragmentFromDeclaration,
} from '../../src/runtime/persona-config';
import { ExpressionEvaluator } from '../../src/runtime/workflow/expression-evaluator';
import { analyze } from '../../src/semantic';
import { parseAnalysed } from '../helpers/analysed';

const SOURCE = `const Company = "Acme Corp"

skill StyleGuide {
  description: "The house style"
  instructions: \`Follow the \${Company} style guide\`
}

persona Reviewer requires(StyleGuide) {
  const language = "TypeScript"
  intent: \`Review \${language} code for \${Company}\`
  tone: formal
  verify { secrets: "output.no-secrets" }
  constraints {
    \`Never paste a \${Company} secret\` -> secrets
  }
}

persona PythonReviewer extends Reviewer {
  const language = "Python"
  verify { secrets: "output.no-secrets" }
}

persona JavaReviewer extends Reviewer {
  override const language = "Java"
  verify { secrets: "output.no-secrets" }
}
`;

const message = (content: string): Message => ({
  id: 'm1',
  from: null,
  to: null,
  content,
  metadata: {},
  timestamp: new Date(),
});

function program(): AST.Program {
  const parsed = parseAnalysed(SOURCE);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  expect(analysis.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

const EXPECTED = {
  Reviewer: 'Review TypeScript code for Acme Corp',
  PythonReviewer: 'Review Python code for Acme Corp',
  JavaReviewer: 'Review Java code for Acme Corp',
} as const;

const NAMES = Object.keys(EXPECTED) as (keyof typeof EXPECTED)[];

/** The verifier the family binds: passes, so every turn reaches the provider. */
const verifiers = (): VerifierRegistry =>
  new VerifierRegistry([
    {
      id: 'output.no-secrets',
      timeoutMs: 50,
      run: async () => ({ status: 'pass' }),
    },
  ]);

async function executedPrompts(): Promise<Map<string, string>> {
  const provider = new ScriptedProvider({
    script: Object.fromEntries(
      NAMES.map((name) => [name, [{ content: 'ok' }]])
    ),
  });
  const runtime = createRuntime({ verifiers: verifiers() });
  runtime.setDefaultProvider(provider);
  runtime.load(program());
  for (const name of NAMES) {
    await runtime.getPersona(name)!.process(message('review this'));
  }
  return new Map(
    provider.requests.map((request) => [
      request.persona ?? '',
      request.systemPrompt ?? '',
    ])
  );
}

describe('the executed prompt carries the substituted text', () => {
  it.each(NAMES)('%s: the system prompt a provider receives', async (name) => {
    const prompts = await executedPrompts();
    const prompt = prompts.get(name)!;
    expect(prompt).toContain(EXPECTED[name]);
    // No interpolation mark reaches the model.
    expect(prompt).not.toContain('${');
    // The constraint and the composed instructions, folded from the file's
    // constants, reach it too.
    expect(prompt).toContain('Never paste a Acme Corp secret');
    expect(prompt).toContain('Follow the Acme Corp style guide');
  });

  it('a descendant never sees its parent’s value', async () => {
    const prompts = await executedPrompts();
    expect(prompts.get('PythonReviewer')).not.toContain('TypeScript code');
    expect(prompts.get('JavaReviewer')).not.toContain('Python');
  });
});

describe('every target carries the same text', () => {
  it.each(NAMES)('the prompt target: %s', (name) => {
    const source = program();
    const loaded = programAsLoaded(source);
    const persona = loaded.statements.find(
      (s): s is AST.PersonaDeclaration =>
        s.kind === 'PersonaDeclaration' && s.id.name === name
    )!;
    const prompt = generatePrompt(persona, collectGenerationContext(source));
    expect(prompt).toContain(EXPECTED[name]);
    expect(prompt).not.toContain('${');
  });

  it('the TypeScript target writes the configurations the runtime builds', () => {
    const emitted = generate(program(), { target: 'typescript' });
    for (const name of NAMES) expect(emitted).toContain(EXPECTED[name]);
    expect(emitted).not.toMatch(/\$\{(language|Company)\}"/);
  });

  it('the Markdown target documents the constants and each persona’s value', () => {
    const emitted = generate(program(), { target: 'markdown' });
    expect(emitted).toContain('## Constants');
    expect(emitted).toContain('`Company`');
    expect(emitted).toContain('`language` = `"Python"`');
    for (const name of NAMES) expect(emitted).toContain(EXPECTED[name]);
  });
});

describe('explain states the bindings (ADR-042 D9)', () => {
  it('names each constant the persona sees and what a folded property read', async () => {
    const runtime = createRuntime({ verifiers: verifiers() });
    runtime.setDefaultProvider(new ScriptedProvider({ script: {} }));
    runtime.load(program());
    const command = parseCommand('/persona explain PythonReviewer');
    if (!command.ok) throw new Error('command');
    const result = await runtime.execute(command.value);
    expect(result.ok).toBe(true);
    expect(result.summary).toContain('language = "Python"');
    expect(result.summary).toContain('applied');
    expect(result.summary).toContain(
      '`Review ${language} code for ${Company}` ← language = "Python" (PythonReviewer), Company = "Acme Corp" (file)'
    );
  });
});

describe('a consumer that meets an unfolded value refuses it (D5)', () => {
  const parsed = parseAnalysed(SOURCE);
  if (!parsed.ok) throw new Error('parse');
  const raw = parsed.value.program;
  const reviewer = raw.statements.find(
    (s): s is AST.PersonaDeclaration =>
      s.kind === 'PersonaDeclaration' && s.id.name === 'Reviewer'
  )!;
  const skill = raw.statements.find(
    (s): s is AST.SkillDeclaration => s.kind === 'SkillDeclaration'
  )!;
  const unfolded = unfoldedNamedValue('x').message.split(' (')[0]!;

  it('a template constraint is thrown on, never skipped', () => {
    const block = reviewer.body.members.find(
      (m): m is AST.ConstraintBlock => m.kind === 'ConstraintBlock'
    )!;
    expect(() => constraintsFromBlock(block, null)).toThrow(unfolded);
  });

  it('a skill’s template instructions are thrown on', () => {
    expect(() => fragmentFromDeclaration(skill, 'StyleGuide')).toThrow(
      unfolded
    );
  });

  it('the condition evaluator refuses a template and a constant path', () => {
    const evaluator = new ExpressionEvaluator();
    const template = reviewer.body.members.find(
      (m): m is AST.PropertyDeclaration =>
        m.kind === 'PropertyDeclaration' && m.name.name === 'intent'
    )!.initializer!;
    expect(() => evaluator.evaluate(template, {}, 'when')).toThrow(unfolded);
    const path = parseAnalysed('persona P { intent: Brand::Tagline }');
    if (!path.ok) throw new Error('parse');
    const value = (path.value.program.statements[0] as AST.PersonaDeclaration)
      .body.members[0] as AST.PropertyDeclaration;
    expect(value.initializer!.kind).toBe('PathExpression');
    expect(() => evaluator.evaluate(value.initializer!, {}, 'when')).toThrow(
      unfolded
    );
  });
});
