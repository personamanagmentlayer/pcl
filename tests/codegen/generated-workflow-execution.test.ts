/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a generated workflow runs its steps, through the runtime
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Until 2026-12-17 the `execute()` of a workflow emitted by the TypeScript and
 * JavaScript targets was a `// TODO` that returned its input unchanged: no
 * step ran, no provider was called, and the workflow reported `completed`.
 *
 * It now loads the program the module embeds into the runtime its host hands
 * over, and delegates to `Runtime.runWorkflow` — the executor `pcl run` uses.
 * These tests hold it to that, in both dialects:
 *
 * - the declared steps run, in order, each reading the previous output, and
 *   the last step's answer is the result;
 * - what the runtime refuses — an input `input:` does not declare, a failed
 *   step, a cancelled run — throws and marks the workflow failed, with no
 *   step run when the refusal comes before step 1;
 * - a workflow is not built without a runtime, and one instance does not run
 *   twice at once;
 * - the program is loaded once per runtime, and carries no file path.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import ts from 'typescript';

import type * as AST from '../../src/ast';
import { generateJavaScript, generateTypeScript } from '../../src/codegen';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import * as runtimeModule from '../../src/runtime';
import { analyze } from '../../src/semantic';
import { parseAnalysed } from '../helpers/analysed';

const SOURCE = `
persona Drafter { intent: "Draft an answer" }
persona Editor { intent: "Edit the draft" }
persona Closer { intent: "Close it" }
workflow Pipeline {
  input: String
  output: String
  steps: Drafter -> Editor -> Closer
}
module Desk {
  persona Clerk { intent: "File it" }
  workflow Filing {
    input: String
    steps: Clerk
  }
}
`;

/** Parsed with a file path, so its spans carry one. */
const SECRET_PATH = 'C:/Users/someone/private/pipeline.pcl';

function programOf(source: string): AST.Program {
  const parsed = parseAnalysed(source, { source: SECRET_PATH });
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  const analysed = analyze(parsed.value.program);
  if (!analysed.ok) throw new Error('analyze() is expected to return Ok');
  expect(analysed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

const RUNTIME_URL = pathToFileURL(
  resolve(__dirname, '..', '..', 'src', 'runtime', 'index.ts')
).href;

let scratch = '';
beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'pcl-generated-workflow-'));
});
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

type Module = Record<string, unknown>;

interface GeneratedWorkflow {
  execute(input: unknown, options?: unknown): Promise<unknown>;
  getStatus(): {
    status: string;
    currentStep: number;
    totalSteps: number;
    result: unknown;
    error?: string;
  };
  isCompleted(): boolean;
  isFailed(): boolean;
}

type WorkflowFactory = (runtime?: unknown) => GeneratedWorkflow;

let modules = 0;
/** The JavaScript module, imported as an ES module against the real runtime. */
async function importJavaScript(source: string): Promise<Module> {
  const code = generateJavaScript(programOf(source));
  const path = join(scratch, `workflow-${++modules}.mjs`);
  writeFileSync(
    path,
    code.replace(" from '@pcl/sdk/runtime';", ` from '${RUNTIME_URL}';`)
  );
  return (await import(pathToFileURL(path).href)) as Module;
}

/** The TypeScript module, transpiled to CommonJS and evaluated. */
function loadTypeScript(source: string): Module {
  const { outputText, diagnostics } = ts.transpileModule(
    generateTypeScript(programOf(source)),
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
  // A test-only evaluation of code this repository generated.
  new Function('exports', 'require', outputText)(exports, require);
  return exports;
}

async function dialects(): Promise<readonly (readonly [string, Module])[]> {
  return [
    ['javascript', await importJavaScript(SOURCE)],
    ['typescript', loadTypeScript(SOURCE)],
  ];
}

function scripted(): ScriptedProvider {
  return new ScriptedProvider({
    script: {
      Drafter: [{ content: 'a draft' }],
      Editor: [{ content: 'an edited draft' }],
      Closer: [{ content: 'the final answer' }],
      'Desk::Clerk': [{ content: 'filed' }],
    },
  });
}

function runtimeWith(provider: ScriptedProvider): runtimeModule.Runtime {
  const runtime = runtimeModule.createRuntime();
  runtime.setDefaultProvider(provider);
  return runtime;
}

function factory(module: Module, name: string): WorkflowFactory {
  expect(typeof module[name], name).toBe('function');
  return module[name] as WorkflowFactory;
}

describe('a generated workflow executes its steps through the runtime', () => {
  it('runs every declared step in order, and returns the last answer', async () => {
    for (const [dialect, module] of await dialects()) {
      const provider = scripted();
      const workflow = factory(
        module,
        'createPipelineWorkflow'
      )(runtimeWith(provider));

      const output = await workflow.execute('the question');

      expect(output, dialect).toBe('the final answer');
      expect(output, dialect).not.toBe('the question');
      expect(
        provider.requests.map((request) => request.persona),
        dialect
      ).toEqual(['Drafter', 'Editor', 'Closer']);
      // Each step reads the previous one's answer.
      expect(provider.requests[0].prompt, dialect).toContain('the question');
      expect(provider.requests[1].prompt, dialect).toContain('a draft');
      expect(provider.requests[2].prompt, dialect).toContain('an edited draft');
      expect(workflow.isCompleted(), dialect).toBe(true);
      expect(workflow.getStatus(), dialect).toEqual({
        status: 'completed',
        currentStep: 3,
        totalSteps: 3,
        result: 'the final answer',
        error: undefined,
      });
    }
  });

  it('runs a workflow declared in a module, by its canonical key', async () => {
    for (const [dialect, module] of await dialects()) {
      const provider = scripted();
      const workflow = factory(
        module,
        'createDesk$FilingWorkflow'
      )(runtimeWith(provider));
      expect(await workflow.execute('a form'), dialect).toBe('filed');
      expect(
        provider.requests.map((r) => r.persona),
        dialect
      ).toEqual(['Desk::Clerk']);
    }
  });

  it('loads the program once per runtime, and again in another one', async () => {
    for (const [dialect, module] of await dialects()) {
      const runtime = runtimeWith(
        new ScriptedProvider({
          script: { '*': [{ content: 'ok' }, { content: 'ok' }] },
        })
      );
      const load = vi.spyOn(runtime, 'load');
      const create = factory(module, 'createPipelineWorkflow');
      await create(runtime).execute('one');
      await create(runtime).execute('two');
      expect(load, dialect).toHaveBeenCalledTimes(1);

      const other = runtimeWith(
        new ScriptedProvider({
          script: { '*': [{ content: 'ok' }, { content: 'ok' }] },
        })
      );
      const otherLoad = vi.spyOn(other, 'load');
      await create(other).execute('three');
      expect(otherLoad, dialect).toHaveBeenCalledTimes(1);
      // Each runtime receives its own AST, never one another was handed.
      expect(otherLoad.mock.calls[0][0], dialect).not.toBe(
        load.mock.calls[0][0]
      );
    }
  });
});

describe('a generated workflow fails closed', () => {
  it('refuses an input its `input:` does not declare, before step 1', async () => {
    for (const [dialect, module] of await dialects()) {
      const provider = scripted();
      const workflow = factory(
        module,
        'createPipelineWorkflow'
      )(runtimeWith(provider));
      await expect(workflow.execute(42), dialect).rejects.toThrow(
        'Workflow "Pipeline" refused its input before step 1: "input" is number, expected String'
      );
      expect(provider.requests, dialect).toEqual([]);
      expect(workflow.isFailed(), dialect).toBe(true);
      expect(workflow.getStatus(), dialect).toMatchObject({
        status: 'failed',
        currentStep: 0,
        result: null,
      });
    }
  });

  it('throws a failed step, never returning a result', async () => {
    for (const [dialect, module] of await dialects()) {
      const provider = new ScriptedProvider({
        script: {
          Drafter: [{ content: 'a draft' }],
          Editor: [{ error: 'editor unavailable' }],
          Closer: [{ content: 'never reached' }],
        },
      });
      const workflow = factory(
        module,
        'createPipelineWorkflow'
      )(runtimeWith(provider));
      await expect(workflow.execute('q'), dialect).rejects.toThrow(
        'editor unavailable'
      );
      expect(workflow.isFailed(), dialect).toBe(true);
      expect(workflow.getStatus().result, dialect).toBeNull();
      expect(
        provider.requests.map((request) => request.persona),
        dialect
      ).not.toContain('Closer');
    }
  });

  it('passes the run options on: an aborted signal runs nothing', async () => {
    for (const [dialect, module] of await dialects()) {
      const provider = scripted();
      const workflow = factory(
        module,
        'createPipelineWorkflow'
      )(runtimeWith(provider));
      const controller = new AbortController();
      controller.abort();
      await expect(
        workflow.execute('q', { signal: controller.signal }),
        dialect
      ).rejects.toThrow();
      expect(provider.requests, dialect).toEqual([]);
      expect(workflow.isFailed(), dialect).toBe(true);
    }
  });

  it('is not built without a runtime', async () => {
    for (const [dialect, module] of await dialects()) {
      const create = factory(module, 'createPipelineWorkflow');
      for (const missing of [undefined, null, {}, { runWorkflow: 1 }]) {
        expect(() => create(missing), dialect).toThrow(
          new TypeError(
            'Workflow Pipeline runs in a PCL runtime: pass the Runtime your host configured — createRuntime() from @pcl/sdk/runtime, its providers registered.'
          )
        );
      }
    }
  });

  it('does not run one instance twice at once', async () => {
    for (const [dialect, module] of await dialects()) {
      const workflow = factory(
        module,
        'createPipelineWorkflow'
      )(runtimeWith(scripted()));
      const first = workflow.execute('q');
      await expect(workflow.execute('q'), dialect).rejects.toThrow(
        'Workflow Pipeline is already running: an instance runs one execution at a time'
      );
      expect(await first, dialect).toBe('the final answer');
    }
  });

  it('throws what the runtime refuses at load', async () => {
    for (const [dialect, module] of await dialects()) {
      const runtime = runtimeWith(scripted());
      vi.spyOn(runtime, 'load').mockImplementation(() => {
        throw new Error('refused at load');
      });
      const workflow = factory(module, 'createPipelineWorkflow')(runtime);
      await expect(workflow.execute('q'), dialect).rejects.toThrow(
        'refused at load'
      );
      expect(workflow.isFailed(), dialect).toBe(true);
    }
  });
});

describe('the TypeScript module, against the SDK types', () => {
  // The SDK's own `Runtime`, not a stub: `on`'s event union, the `Result` of
  // `runWorkflow` and its options are what the generated code is typed
  // against, and a change to any of them must fail here, not in a host.
  // Slow — it type-checks the whole runtime — hence its own timeout.
  it('type-checks under strict, its runtime import resolved to the runtime source', () => {
    const file = join(scratch, 'generated-workflow.ts');
    const code = generateTypeScript(programOf(SOURCE));
    writeFileSync(file, code);
    // A mutant the check must refuse, so a check that passes everything —
    // an import typed `any`, say — fails here: a step number is not a run id.
    const mutantFile = join(scratch, 'generated-workflow-mutant.ts');
    const mutant = code.replace(
      'runId = event.workflow.id;',
      'runId = event.workflow.currentStep;'
    );
    expect(mutant).not.toBe(code);
    writeFileSync(mutantFile, mutant);
    const root = resolve(__dirname, '..', '..');
    const program = ts.createProgram([file, mutantFile], {
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      baseUrl: root,
      paths: { '@pcl/sdk/runtime': ['src/runtime/index.ts'] },
    });
    // The generated file's diagnostics only: checking it resolves the types
    // it reads, without checking every function body of the runtime.
    const generated = program.getSourceFile(file);
    expect(generated, 'the generated file is in the program').toBeDefined();
    const diagnostics = [
      ...program.getSyntacticDiagnostics(generated),
      ...program.getSemanticDiagnostics(generated),
    ].map((diagnostic) =>
      ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')
    );
    expect(diagnostics).toEqual([]);
    const refused = program
      .getSemanticDiagnostics(program.getSourceFile(mutantFile))
      .map((diagnostic) =>
        ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')
      );
    expect(refused).toEqual([
      "Type 'number' is not assignable to type 'string'.",
    ]);
    // And the import did resolve to the runtime source.
    expect(
      program
        .getSourceFiles()
        .some((source) => source.fileName.endsWith('src/runtime/index.ts'))
    ).toBe(true);
  }, 120_000);
});

describe('the embedded program', () => {
  it('is emitted only when the program declares a workflow', () => {
    const personaOnly = programOf('persona Solo { intent: "alone" }');
    for (const code of [
      generateTypeScript(personaOnly),
      generateJavaScript(personaOnly),
    ]) {
      expect(code).not.toContain('$pclProgram');
      expect(code).not.toContain('$pclLoad');
    }
    for (const code of [
      generateTypeScript(programOf(SOURCE)),
      generateJavaScript(programOf(SOURCE)),
    ]) {
      expect(code).toContain('const $pclProgram = ');
      // Analysed at generation: loaded as the host's word, with the digest
      // of the embedded text, which a changed byte breaks (ADR-080 C5).
      expect(code).toContain('const $pclDigest = ');
      expect(code).toContain(
        "runtime.load(JSON.parse($pclProgram), { analysed: 'by-host', digest: $pclDigest });"
      );
      expect(code).not.toContain('TODO');
    }
  });

  it('carries no file path of the machine that compiled it', () => {
    const code = generateJavaScript(programOf(SOURCE));
    expect(code).not.toContain('someone');
    expect(code).not.toContain('pipeline.pcl');
  });

  it('refuses a value JSON would not carry, rather than embed another program', () => {
    const program = programOf(SOURCE);
    const persona = program.statements[0] as AST.PersonaDeclaration;
    (persona as unknown as { extra: number }).extra = Number.NaN;
    expect(() => generateJavaScript(program)).toThrow(
      'Cannot embed the program in the generated module: the number NaN at key "extra" does not survive JSON.'
    );
    (persona as unknown as { extra: unknown }).extra = new Map();
    expect(() => generateTypeScript(program)).toThrow(
      'an object that is not a plain record at key "extra"'
    );
  });
});
