/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the JavaScript target is JavaScript, and runs as the TypeScript does
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `generate(program, { target: 'javascript' })` returned `generateTypeScript`'s
 * output byte for byte: `as const`, `private instance: ReturnType<…>`,
 * `export interface`, parameter annotations. `node --check` refused every
 * artefact (`SyntaxError: Unexpected identifier 'as'`), so the target that was
 * documented as one of the compiler's outputs produced a module no JavaScript
 * engine could load. No test caught it: the target was only checked for
 * being a non-empty string containing the persona's name.
 *
 * The target is now the same generator in its untyped dialect. Three proofs
 * pin it, each one the claim stated as executed code:
 *
 * 1. `node` itself accepts every module as written (`node --check`), and
 *    refuses the TypeScript module — so the check discriminates.
 * 2. The module is TypeScript's own erasure of the TypeScript target, token
 *    for token once comments are set aside: the same declarations, values,
 *    calls and imports. Nothing a second emitter could drift on.
 * 3. It runs: imported as an ES module against the real runtime, its
 *    personas, teams, variants, templates and workflows behave as the
 *    transpiled TypeScript target's do, value for value.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import ts from 'typescript';

import type * as AST from '../../src/ast';
import {
  generate,
  generateJavaScript,
  generateTypeScript,
} from '../../src/codegen';
import * as runtimeModule from '../../src/runtime';
import type {
  GenerationRequest,
  GenerationResponse,
} from '../../src/runtime/providers';
import { MockProvider } from '../../src/runtime/providers/mock';
import type { PersonaInstance, Response } from '../../src/runtime';
import { parseAnalysed } from '../helpers/analysed';

// ═══════════════════════════════════════════════════════════════════════════════
//                                   FIXTURES
// ═══════════════════════════════════════════════════════════════════════════════

const FIXTURES = {
  persona: `persona Assistant {
  intent: "Help the user"
  tone: friendly
}
persona Remote {
  intent: "Answer remotely"
  provider: anthropic
}
persona Cached {
  intent: "Answer with a cache"
  memory { dedupe: exact }
  cache: exact(ttl: 10m)
}
`,
  team: `
persona Analyst { intent: "analyse" }
persona Critic { intent: "criticise" }
persona Scribe { intent: "write it down" }
team Panel {
  members: [Analyst, Critic, 2x Scribe]
  primary: Critic
  merge: custom(Synthesize)
  quorum: 2/3
  conflict: Critic > Analyst
  delegate { security: Analyst  "release-notes": Critic }
}
team Weighed {
  members: [Analyst, Critic]
  primary: Critic
  merge: weighted
  weights { Analyst: 0.9  Critic: 0.2 }
}
`,
  workflow: `
enum Channel { Email = "email", Chat = "chat" }
type Ticket = { id: Int, body: String, channel: Channel }
persona Developer { intent: "Write code" }
persona Reviewer { intent: "Review code" }
workflow Release {
  input: Ticket
  output: String
  steps: (Developer <->(3) Reviewer) -> Reviewer
}
workflow Untyped {
  steps: Developer
}
`,
  // Every type-only declaration, and a description whose line break and
  // \`*/\` would end a comment early if either were written as is.
  types: `
type Box<T> = { value: T }
type Notice = { body: String, lang?: String, readonly id: Int, "x-trace": Bool }
type Weird = "a*/b" | "c"
interface Labelled { label: { text: String, lang?: String } }
capability lookup {
  description: "Look a word up\\nacross two lines */ still a comment"
  input { word: String, limit: Int? }
  output { hits: Array<String> }
}
persona Lexicographer {
  intent: "Define words"
  capabilities: [lookup]
}
`,
  template: `persona Concierge {
  slot customer: Name(max: 48)
  slot tenant: Identifier(max: 16)
  intent: \`Assist the customers of \${customer} (tenant \${tenant}) with their bookings\`
  tone: friendly
}
`,
  variants: `
enum Language { TypeScript = "TypeScript", Python = "Python" }
enum Rigor { Quick = "a quick pass", Audit = "a line-by-line audit" }
persona Reviewer {
  param language: Language = Language.TypeScript
  param rigor: Rigor
  intent: \`Review \${language} code with \${rigor}\`
}
`,
  router: `
persona BILLING { intent: "billing" }
persona GENERAL { intent: "general" }
persona Writer { intent: "write" }
router Support {
  rules: [
    { topic: "billing", route: BILLING },
    { priority: high, tags: ["eu"], route: Writer }
  ]
  fallback: GENERAL
}
workflow Triage {
  input: String
  request { topic: "404", tags: ["eu", "refund"], priority: high }
  steps: route(Support) -> Writer
}
`,
} as const;

type FixtureName = keyof typeof FIXTURES;
const NAMES = Object.keys(FIXTURES) as FixtureName[];

function programOf(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

const RUNTIME_URL = pathToFileURL(
  resolve(__dirname, '..', '..', 'src', 'runtime', 'index.ts')
).href;

let scratch = '';
beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'pcl-javascript-target-'));
});
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** `node --check` on `code` written to a file: the engine's own verdict. */
function nodeCheck(
  code: string,
  file: string
): { status: number | null; stderr: string } {
  const path = join(scratch, file);
  writeFileSync(path, code);
  const run = spawnSync(process.execPath, ['--check', path], {
    encoding: 'utf8',
  });
  return { status: run.status, stderr: run.stderr };
}

// ═══════════════════════════════════════════════════════════════════════════════
//                     1. NODE ACCEPTS THE MODULE AS WRITTEN
// ═══════════════════════════════════════════════════════════════════════════════

describe('the JavaScript target is accepted by node as written', () => {
  it.each(NAMES)('%s: node --check exits 0', (name) => {
    const code = generate(programOf(FIXTURES[name]), {
      target: 'javascript',
    });
    const { status, stderr } = nodeCheck(code, `${name}.mjs`);
    expect(stderr).toBe('');
    expect(status).toBe(0);
  });

  it('and node refuses the TypeScript module, so the check discriminates', () => {
    const code = generate(programOf(FIXTURES.persona), {
      target: 'typescript',
    });
    const { status, stderr } = nodeCheck(code, 'persona-as-typescript.mjs');
    expect(status).not.toBe(0);
    expect(stderr).toContain('SyntaxError');
  });

  it('is its own output, not the TypeScript one under another name', () => {
    for (const name of NAMES) {
      const program = programOf(FIXTURES[name]);
      expect(generate(program, { target: 'javascript' })).toBe(
        generateJavaScript(program)
      );
      expect(generateJavaScript(program)).not.toBe(generateTypeScript(program));
    }
  });

  it('keeps every declared type as a JSDoc typedef, its comment closed', () => {
    const code = generateJavaScript(programOf(FIXTURES.types));
    for (const typedef of [
      '/**\n * @template T\n * @typedef {{ value: T }} Box\n */',
      '/** @typedef {{ body: string; lang?: string; readonly id: number; "x-trace": boolean }} Notice */',
      // `*/` inside the literal type would close the comment: escaped.
      '/** @typedef {"a*\\/b" | "c"} Weird */',
      '/** @typedef {{ label: { text: string; lang?: string } }} Labelled */',
      '/** @typedef {{ readonly word: string; readonly limit?: number }} lookupInput */',
      '/** @typedef {{ readonly hits: string[] }} lookupOutput */',
    ]) {
      expect(code).toContain(typedef);
    }
    // A description's second line is a comment line, never code — in both
    // dialects: the TypeScript target wrote it bare until this pass.
    for (const target of ['javascript', 'typescript'] as const) {
      expect(generate(programOf(FIXTURES.types), { target })).toContain(
        '// Look a word up\n// across two lines */ still a comment\n'
      );
    }
  });

  it('documents a workflow input and output by their declared types', () => {
    const code = generateJavaScript(programOf(FIXTURES.workflow));
    expect(code).toContain(
      "   * @param {Ticket} input\n   * @param {NonNullable<Parameters<import('@pcl/sdk/runtime').Runtime['runWorkflow']>[2]>} [options]\n   * @returns {Promise<string>}\n"
    );
    expect(code).toContain(
      '/** @typedef {{ id: number; body: string; channel: Channel }} Ticket */'
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//            2. IT IS TYPESCRIPT'S OWN ERASURE OF THE TYPESCRIPT TARGET
// ═══════════════════════════════════════════════════════════════════════════════

/** The TypeScript target compiled to ES2022 modules by TypeScript itself. */
function erased(typescript: string): string {
  const { outputText, diagnostics } = ts.transpileModule(typescript, {
    reportDiagnostics: true,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  });
  expect(diagnostics ?? []).toEqual([]);
  return outputText;
}

/** A module re-printed without comments: layout and JSDoc set aside. */
function tokens(javascript: string): string {
  const file = ts.createSourceFile(
    'module.mjs',
    javascript,
    ts.ScriptTarget.ES2022,
    false,
    ts.ScriptKind.JS
  );
  // A syntax error would print as something; it must be none.
  expect(
    (file as unknown as { parseDiagnostics: readonly unknown[] })
      .parseDiagnostics
  ).toEqual([]);
  return ts.createPrinter({ removeComments: true }).printFile(file);
}

describe('the JavaScript target is the TypeScript target with its types erased', () => {
  it.each(NAMES)('%s: the same program, token for token', (name) => {
    const program = programOf(FIXTURES[name]);
    expect(tokens(generateJavaScript(program))).toBe(
      tokens(erased(generateTypeScript(program)))
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//               3. IT RUNS, AND RUNS AS THE TYPESCRIPT TARGET DOES
// ═══════════════════════════════════════════════════════════════════════════════

type Module = Record<string, unknown>;

/**
 * The JavaScript module, imported as an ES module. Its one import is pointed
 * at this repository's runtime source — the package `@pcl/sdk/runtime`
 * resolves to — and at nothing else.
 */
async function importJavaScript(name: FixtureName): Promise<Module> {
  const code = generateJavaScript(programOf(FIXTURES[name]));
  const imports = [...code.matchAll(/ from '([^']+)';/g)].map((m) => m[1]);
  expect(imports.every((specifier) => specifier === '@pcl/sdk/runtime')).toBe(
    true
  );
  const path = join(scratch, `${name}.run.mjs`);
  writeFileSync(
    path,
    code.replace(" from '@pcl/sdk/runtime';", ` from '${RUNTIME_URL}';`)
  );
  return (await import(pathToFileURL(path).href)) as Module;
}

/** The TypeScript module, transpiled to CommonJS and evaluated. */
function loadTypeScript(name: FixtureName): Module {
  const { outputText, diagnostics } = ts.transpileModule(
    generateTypeScript(programOf(FIXTURES[name])),
    {
      reportDiagnostics: true,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }
  );
  expect(diagnostics ?? []).toEqual([]);
  const exports: Module = {};
  const require = (specifier: string): unknown => {
    expect(specifier).toBe('@pcl/sdk/runtime');
    return runtimeModule;
  };
  // A test-only evaluation of code this repository generated, so that what is
  // compared is the two artefacts' behaviour and not their text.
  new Function('exports', 'require', outputText)(exports, require);
  return exports;
}

/** Both dialects of one fixture, loaded. */
async function both(name: FixtureName): Promise<readonly [Module, Module]> {
  return [await importJavaScript(name), loadTypeScript(name)] as const;
}

// A member answers by its own `process`; the provider it is built with is
// never called, but a team refuses a member that has none (fail closed).
function answering(name: string, confidence: number): PersonaInstance {
  const persona = runtimeModule.createPersona(
    name,
    name,
    { intent: name },
    new MockProvider()
  );
  persona.process = async (): Promise<Response> => ({
    id: name,
    personaId: name,
    content: `${name} answer`,
    confidence: { value: confidence, source: 'override', basis: 'test' },
    metadata: {},
    timestamp: new Date(),
  });
  return persona;
}

function scriptedProvider(content: string): {
  provider: MockProvider;
  sent: GenerationRequest[];
} {
  const provider = new MockProvider();
  const sent: GenerationRequest[] = [];
  vi.spyOn(provider, 'generateResponse').mockImplementation(
    async (request: GenerationRequest) => {
      sent.push(request);
      return {
        content,
        finishReason: 'stop',
        usage: { promptTokens: 3, completionTokens: 1, totalTokens: 4 },
      } satisfies GenerationResponse;
    }
  );
  return { provider, sent };
}

type Factory<T> = (...args: never[]) => T;
const fn = <T>(module: Module, key: string): Factory<T> => {
  expect(typeof module[key], key).toBe('function');
  return module[key] as Factory<T>;
};

describe('the JavaScript target, executed against the real runtime', () => {
  it.each(NAMES)(
    '%s: exports the same names and the same values as the TypeScript target',
    async (name) => {
      const [javascript, typescript] = await both(name);
      expect(Object.keys(javascript).sort()).toEqual(
        Object.keys(typescript).sort()
      );
      for (const key of Object.keys(typescript)) {
        if (typeof typescript[key] === 'function') {
          expect(typeof javascript[key], key).toBe('function');
        } else {
          expect(javascript[key], key).toEqual(typescript[key]);
        }
      }
    }
  );

  it('builds a persona the runtime runs, through its declared provider', async () => {
    for (const module of await both('persona')) {
      const { provider, sent } = scriptedProvider('remote answer');
      const remote = (
        fn<{ process(message: string): Promise<string> }>(
          module,
          'createRemote'
        ) as unknown as (provider: MockProvider) => {
          process(message: string): Promise<string>;
          getState(): { id: string; config: { intent?: string } };
        }
      )(provider);
      expect(await remote.process('hello')).toBe('remote answer');
      expect(sent).toHaveLength(1);
      expect(remote.getState().id).toBe('Remote');
      expect(remote.getState().config.intent).toBe('Answer remotely');
    }
  });

  it('keeps what a persona remembers and is told, as the runtime does', async () => {
    for (const module of await both('persona')) {
      const assistant = (
        module.createAssistant as () => {
          remember(key: string, value: unknown): void;
          recall(key: string): unknown;
          setContext(key: string, value: unknown): void;
          getContext(key: string): unknown;
          getState(): { config: { tone?: string } };
        }
      )();
      assistant.remember('city', 'Lyon');
      assistant.setContext('lang', 'fr');
      expect(assistant.recall('city')).toBe('Lyon');
      expect(assistant.getContext('lang')).toBe('fr');
      expect(assistant.getState().config.tone).toBe('friendly');
    }
  });

  // As `Runtime.load` runs it (tests/runtime/cache/response-cache-bounds):
  // the first request has no history, the second carries one exchange, and
  // from then on `dedupe: exact` repeats the request and the cache replays it.
  it('binds the declared cache: the third repeat never reaches the provider', async () => {
    const calls: number[] = [];
    for (const module of await both('persona')) {
      const { provider, sent } = scriptedProvider('cached answer');
      const PersonaClass = module.CachedPersona as new (
        provider?: MockProvider
      ) => {
        process(message: string): Promise<string>;
      };
      // Cached declares no provider: the host hands its own to the
      // constructor, through the parameter generated for that case.
      const cached = new PersonaClass(provider);
      for (let i = 0; i < 3; i++) {
        expect(await cached.process('same question')).toBe('cached answer');
      }
      calls.push(sent.length);
    }
    // JavaScript, then TypeScript: one dialect may not cache and the other not.
    expect(calls).toEqual([2, 2]);
  });

  // The runtime refuses a send on no provider (fail closed). A generated
  // class whose file declares none took no provider at all, so it could only
  // refuse: the host's provider is now an optional constructor parameter.
  it('runs a persona that declares no provider on the one the host passes, and refuses without it', async () => {
    for (const module of await both('persona')) {
      type Built = { process(message: string): Promise<string> };
      const Assistant = module.AssistantPersona as new (
        provider?: MockProvider
      ) => Built;
      const create = module.createAssistant as (
        provider?: MockProvider
      ) => Built;
      for (const bare of [new Assistant(), create()]) {
        await expect(bare.process('hello')).rejects.toMatchObject({
          name: 'WorkflowConfigurationError',
          message: expect.stringContaining(
            'Persona "Assistant" has no AI provider configured'
          ),
        });
      }
      for (const build of [
        (p: MockProvider) => new Assistant(p),
        (p: MockProvider) => create(p),
      ]) {
        const { provider, sent } = scriptedProvider('host answer');
        expect(await build(provider).process('hello')).toBe('host answer');
        expect(sent).toHaveLength(1);
      }
    }
  });

  it('runs a variant on the provider the host passes after its arguments', async () => {
    for (const module of await both('variants')) {
      const create = module.createReviewer as (
        args: unknown,
        provider?: MockProvider
      ) => { process(message: string): Promise<string> };
      await expect(
        create({ rigor: 'Quick' }).process('hello')
      ).rejects.toMatchObject({ name: 'WorkflowConfigurationError' });
      const { provider, sent } = scriptedProvider('variant answer');
      expect(await create({ rigor: 'Audit' }, provider).process('hello')).toBe(
        'variant answer'
      );
      expect(sent).toHaveLength(1);
    }
  });

  it('runs a custom-merge team with the strategy the host passes to the factory', async () => {
    for (const module of await both('team')) {
      const seen: string[][] = [];
      const panel = (
        module.createPanel as (
          personas: Map<string, PersonaInstance>,
          strategies: Map<string, unknown>
        ) => {
          process(message: string): Promise<string>;
          getPrimary(): { name: string } | undefined;
        }
      )(
        new Map([
          ['Analyst', answering('Analyst', 0.5)],
          ['Critic', answering('Critic', 0.5)],
          ['Scribe', answering('Scribe', 0.5)],
        ]),
        new Map([
          [
            'Synthesize',
            async (args: { responses: { member: string }[] }) => {
              seen.push(args.responses.map((r) => r.member));
              return { content: 'merged', attribution: ['Critic'] };
            },
          ],
        ])
      );
      expect(await panel.process('q')).toBe('merged');
      expect(seen).toEqual([['Analyst', 'Critic', 'Scribe']]);
      expect(panel.getPrimary()?.name).toBe('Critic');
    }
  });

  it('weighs a weighted team by its declared weights, and refuses a missing member', async () => {
    for (const module of await both('team')) {
      const Weighed = module.WeighedTeam as new (
        personas: Map<string, PersonaInstance>
      ) => { process(message: string): Promise<string> };
      const team = new Weighed(
        new Map([
          ['Analyst', answering('Analyst', 0.5)],
          ['Critic', answering('Critic', 0.5)],
        ])
      );
      expect(await team.process('q')).toBe('Analyst answer');
      expect(
        () => new Weighed(new Map([['Analyst', answering('Analyst', 0.5)]]))
      ).toThrow('Team Weighed: member "Critic" was not supplied');
    }
  });

  it('selects a variant by its declared members and refuses any other', async () => {
    for (const module of await both('variants')) {
      const select = module.reviewerVariant as (args: unknown) => string;
      expect(select({ rigor: 'Audit' })).toBe(
        'Reviewer[language=TypeScript,rigor=Audit]'
      );
      expect(() => select({ rigor: 'Thorough' })).toThrow(
        'Reviewer refused its arguments: parameter "rigor" is not given the exact name of a member'
      );
      expect(() => select({ rigor: 'Quick', mood: 'calm' })).toThrow(
        'Reviewer refused its arguments: an argument names no parameter of Reviewer'
      );
      // No coercion: the member's name, never its value.
      expect(() => select({ rigor: 'a quick pass' })).toThrow(
        'is not given the exact name of a member'
      );
      const reviewer = (
        module.createReviewer as (args: unknown) => {
          variant: string;
          getState(): { config: { intent?: string } };
        }
      )({ language: 'Python', rigor: 'Quick' });
      expect(reviewer.variant).toBe('Reviewer[language=Python,rigor=Quick]');
      expect(reviewer.getState().config.intent).toBe(
        'Review Python code with a quick pass'
      );
    }
  });

  it('creates a template agent only through the runtime it is given', async () => {
    for (const module of await both('template')) {
      const instantiate = module.instantiateConcierge as (
        runtime: unknown,
        agent: string,
        slots: unknown,
        options?: unknown
      ) => unknown;
      const calls: unknown[][] = [];
      const spy = {
        instantiate: (...args: unknown[]) => {
          calls.push(args);
          return 'handle';
        },
      };
      expect(
        instantiate(spy, 'acme', { customer: 'Acme', tenant: 'acme' })
      ).toBe('handle');
      expect(calls).toEqual([
        ['Concierge', 'acme', { customer: 'Acme', tenant: 'acme' }, {}],
      ]);
      // The real runtime refuses without the keyed audit log ADR-044 D9
      // requires: the generated function adds no path around that check.
      const runtime = runtimeModule.createRuntime({});
      runtime.load(programOf(FIXTURES.template));
      const result = instantiate(runtime, 'acme', {
        customer: 'Acme',
        tenant: 'acme',
      }) as { ok: boolean; error?: Error };
      expect(result.ok).toBe(false);
      expect(result.error?.message).toContain('Template "Concierge"');
    }
  });

  // The run itself — step order, refusals, load once — is held by
  // tests/codegen/generated-workflow-execution.test.ts; here, that the two
  // dialects run it alike.
  it('runs a workflow object through the runtime it is given', async () => {
    const outcomes: unknown[] = [];
    const calls: number[] = [];
    for (const module of await both('workflow')) {
      const runtime = runtimeModule.createRuntime();
      const { provider, sent } = scriptedProvider('reviewed');
      runtime.setDefaultProvider(provider);
      const workflow = (
        module.createReleaseWorkflow as (runtime: unknown) => {
          execute(input: unknown): Promise<unknown>;
          getStatus(): { status: string; totalSteps: number };
          isCompleted(): boolean;
          isRunning(): boolean;
        }
      )(runtime);
      expect(workflow.getStatus()).toMatchObject({
        status: 'pending',
        totalSteps: 2,
      });
      // An enum crosses the wire as its member's name (ADR-043 D7, F-U4).
      const input = { id: 1, body: 'b', channel: 'Email' };
      outcomes.push(await workflow.execute(input));
      calls.push(sent.length);
      expect(workflow.isCompleted()).toBe(true);
      expect(workflow.isRunning()).toBe(false);
    }
    // The steps ran: the provider answered, and its answer is the output —
    // not the input handed back, which is what execute() returned until
    // 2026-12-17.
    expect(outcomes).toEqual(['reviewed', 'reviewed']);
    expect(calls[0]).toBeGreaterThan(0);
    expect(calls[0]).toBe(calls[1]);
  });
});
