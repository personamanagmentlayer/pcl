/**
 * ADR-043 D11 — the five targets of a persona with parameters.
 *
 * - prompt: one section per variant, titled by its instance key — the prompt
 *   the runtime applies to that instance, never one representative;
 * - TypeScript: an `Args` type, one configuration per variant and a selector
 *   that refuses a member outside the declared set, executed here;
 * - Markdown: the parameter table and the variants;
 * - JSON and YAML: `params:`, the bound argument and the step arguments
 *   (their round trip: tests/loader/persona-params-documents.test.ts).
 */

import ts from 'typescript';
import { parse } from '../../src/parser';
import type * as AST from '../../src/ast';
import {
  collectGenerationContext,
  generate,
  generatePrompt,
  generateTypeScript,
} from '../../src/codegen';
import { programAsLoaded } from '../../src/compose/loaded-program';
import * as runtimeModule from '../../src/runtime';
import { ScriptedProvider } from '../../src/eval/scripted-provider';

const SOURCE = `
enum Language { TypeScript = "TypeScript", Python = "Python" }
enum Rigor { Quick = "a quick pass", Audit = "a line-by-line audit" }
enum Region { Eu = "eu", Us = "us" }
persona Reviewer {
  param language: Language = Language.TypeScript
  param rigor: Rigor
  param region: Region = Region.Eu
  intent: \`Review \${language} code with \${rigor}\`
  fn search(query: String, region: Region = region) -> { hits: Array<String> }
}
`;

function program(source = SOURCE): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  return parsed.value.program;
}

describe('the prompt target writes one prompt per variant', () => {
  const text = (): string => {
    const loaded = programAsLoaded(program());
    const reviewer = loaded.statements.find(
      (statement): statement is AST.PersonaDeclaration =>
        statement.kind === 'PersonaDeclaration'
    )!;
    return generatePrompt(reviewer, {}, collectGenerationContext(program()));
  };

  it('titles each by its instance key, with the text its members fold to', () => {
    const prompt = text();
    const titles = prompt.match(/^# Variant .* #$/gm);
    expect(titles).toEqual([
      '# Variant Reviewer[language=TypeScript,rigor=Quick] #',
      '# Variant Reviewer[language=TypeScript,rigor=Audit] #',
      '# Variant Reviewer[language=Python,rigor=Quick] #',
      '# Variant Reviewer[language=Python,rigor=Audit] #',
    ]);
    const sections = prompt.split(/^#+\n# Variant /m).slice(1);
    expect(sections[3]).toContain(
      'Review Python code with a line-by-line audit'
    );
    expect(sections[3]).not.toContain('TypeScript code');
  });

  it('is the prompt generate() writes for the program', () => {
    expect(generate(program(), { target: 'prompt' })).toBe(text());
  });

  it('carries, per variant, the identity text the runtime sends that instance — and no other variant’s', async () => {
    const source = `
enum Language { TypeScript = "TypeScript", Python = "Python" }
enum Rigor { Quick = "a quick pass", Audit = "a line-by-line audit" }
persona Reviewer {
  param language: Language = Language.TypeScript
  param rigor: Rigor = Rigor.Quick
  intent: \`Review \${language} code with \${rigor}\`
}
`;
    const compiled = generate(program(source), { target: 'prompt' });
    const sections = new Map(
      compiled
        .split(/^#+\n# Variant /m)
        .slice(1)
        .map((section) => {
          const key = section.slice(0, section.indexOf(' #'));
          return [key, section] as const;
        })
    );
    const intents = new Map([
      ['TypeScript,Quick', 'Review TypeScript code with a quick pass'],
      ['TypeScript,Audit', 'Review TypeScript code with a line-by-line audit'],
      ['Python,Quick', 'Review Python code with a quick pass'],
      ['Python,Audit', 'Review Python code with a line-by-line audit'],
    ]);
    for (const [members, intent] of intents) {
      const [language, rigor] = members.split(',') as [string, string];
      const key = `Reviewer[language=${language},rigor=${rigor}]`;
      const provider = new ScriptedProvider({
        script: { '*': [{ content: 'ok' }] },
      });
      const runtime = runtimeModule.createRuntime();
      runtime.setDefaultProvider(provider);
      runtime.load(program(source));
      expect(runtime.activate('Reviewer').ok).toBe(true);
      const sent = await runtime.send(
        'Reviewer',
        'review this',
        {},
        { args: { language, rigor } }
      );
      expect(sent.ok).toBe(true);
      const executed = provider.requests[0]!.systemPrompt ?? '';
      expect(executed).toContain(intent);
      expect(sections.get(key)).toContain(intent);
      for (const [other, text] of intents) {
        if (other === members) continue;
        expect(executed).not.toContain(text);
        expect(sections.get(key)).not.toContain(text);
      }
    }
  });

  it('writes one prompt, untitled, for a persona with function parameters only', () => {
    const prompt = generate(
      program(`enum Region { Eu = "eu", Us = "us" }
persona Analyst { param region: Region = Region.Eu
  intent: "Analyze"
  fn search(query: String, region: Region = region) -> { hits: Array<String> } }`),
      { target: 'prompt' }
    );
    expect(prompt).not.toContain('# Variant');
    expect(prompt).toContain('Analyze');
  });
});

/** Transpiles the TypeScript target and evaluates it against the real runtime. */
function loadGenerated(source: AST.Program): Record<string, unknown> {
  const { outputText, diagnostics } = ts.transpileModule(
    generateTypeScript(source),
    {
      reportDiagnostics: true,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }
  );
  expect(diagnostics ?? []).toEqual([]);
  const exports: Record<string, unknown> = {};
  const require = (specifier: string) => {
    expect(specifier).toBe('@pcl/sdk/runtime');
    return runtimeModule;
  };
  // A test-only evaluation of code this repository generated, so that what is
  // asserted is the artefact's behaviour and not its text.
  new Function('exports', 'require', outputText)(exports, require);
  return exports;
}

describe('the TypeScript target writes the variants and a closed selector', () => {
  const generated = loadGenerated(program());

  it('writes an Args type of member names, a function parameter noted, not bound', () => {
    const text = generateTypeScript(program());
    expect(text).toContain(
      "export type ReviewerArgs = {\n  readonly language?: 'TypeScript' | 'Python';\n  readonly rigor: 'Quick' | 'Audit';\n};"
    );
    expect(text).toContain(
      "// Bound per call by the runtime, never by this class: region: 'Eu' | 'Us'"
    );
  });

  it('writes one configuration per variant, each with its own intent', () => {
    const variants = generated.ReviewerVariants as Record<
      string,
      { intent: string }
    >;
    expect(Object.keys(variants)).toHaveLength(4);
    expect(variants['Reviewer[language=Python,rigor=Audit]']!.intent).toBe(
      'Review Python code with a line-by-line audit'
    );
  });

  it('selects a variant, and refuses a member outside the set, an unknown key, a missing one', () => {
    const select = generated.reviewerVariant as (args: unknown) => string;
    expect(select({ rigor: 'Audit' })).toBe(
      'Reviewer[language=TypeScript,rigor=Audit]'
    );
    expect(() => select({ language: 'python', rigor: 'Audit' })).toThrow(
      /not given the exact name of a member/
    );
    expect(() => select({ rigor: 'Audit', nope: 'x' })).toThrow(
      /names no parameter/
    );
    expect(() => select({ language: 'Python' })).toThrow(/"rigor"/);
  });

  it('builds the class from the arguments, as the variant it chose', () => {
    const Reviewer = generated.ReviewerPersona as new (args: unknown) => {
      readonly variant: string;
      getState(): { config: { intent: string } };
    };
    const instance = new Reviewer({ language: 'Python', rigor: 'Quick' });
    expect(instance.variant).toBe('Reviewer[language=Python,rigor=Quick]');
    expect(instance.getState().config.intent).toBe(
      'Review Python code with a quick pass'
    );
  });
});

describe('the Markdown target documents parameters and variants', () => {
  const text = generate(
    program(`${SOURCE}
persona PyReviewer extends Reviewer { const language = Language.Python }`),
    { target: 'markdown' }
  );

  it('writes the intent as written, per variant', () => {
    expect(text).toContain(
      '**Purpose:** `Review ${language} code with ${rigor}` _(per variant)_'
    );
  });

  it('tabulates each parameter with its class and the site that decided it', () => {
    expect(text).toContain(
      '| `language` | Language | TypeScript | identity | intent |'
    );
    expect(text).toContain(
      '| `rigor` | Rigor | — (required) | identity | intent |'
    );
    expect(text).toContain(
      '| `region` | Region | Eu | function | search(region) |'
    );
    expect(text).toContain(
      '| `language` _(from Reviewer)_ | Language | TypeScript | fixed to Python | — |'
    );
  });

  it('lists the variants', () => {
    expect(text).toContain(
      '**Variants:** 4 — `Reviewer[language=TypeScript,rigor=Quick]`'
    );
    expect(text).toContain(
      '**Variants:** 2 — `PyReviewer[rigor=Quick]`, `PyReviewer[rigor=Audit]`'
    );
  });
});

describe('the JSON and YAML targets write the parameters as declared', () => {
  it('JSON: params, the bound argument, the written intent', () => {
    const document = JSON.parse(generate(program(), { target: 'json' })) as {
      personas: Record<string, Record<string, unknown>>;
      capabilities: Record<string, { input: Record<string, string> }>;
    };
    expect(document.personas.Reviewer!.params).toEqual({
      language: { type: 'Language', default: 'Language.TypeScript' },
      rigor: { type: 'Rigor' },
      region: { type: 'Region', default: 'Region.Eu' },
    });
    expect(document.capabilities.search!.input.region).toBe(
      '"eu" | "us" = region'
    );
  });

  it('YAML: the same keys', () => {
    const text = generate(program(), { target: 'yaml' });
    expect(text).toContain(
      '    params:\n      language:\n        type: Language\n        default: Language.TypeScript'
    );
    expect(text).toContain(`region: '"eu" | "us" = region'`);
  });
});
