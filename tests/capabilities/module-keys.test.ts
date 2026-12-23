/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a capability declared in a module runs under its module's path (ADR-041 D3 over ADR-040)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The key a handler is registered under, and the file `capabilities/` holds,
 * is the run key: the path of the modules a capability is declared in, then
 * its implementation key. `lookup` granted inside `module Tools` runs
 * `Tools::lookup`; `module A`'s and `module B`'s `lookup` are two handlers and
 * two files; an interface's `fn` in `module M` is `M::Searchable::search`, an
 * override there `M::P::search`.
 *
 * Before, the grant kept the spelling it was written under: both modules'
 * personas ran the one handler registered as `lookup`, and an interface in a
 * module was implemented in the top-level `Searchable/` folder.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type * as AST from '../../src/ast';
import {
  CapabilityImplementationError,
  declaredCapabilityNames,
  loadProjectCapabilities,
  ProjectCapabilityResolver,
} from '../../src/capabilities';
import { generateMarkdown, generateTypeScript } from '../../src/codegen';
import {
  ScriptedProvider,
  type Script,
} from '../../src/eval/scripted-provider';
import { createRuntime, type Message } from '../../src/runtime';
import type { CapabilityHandler } from '../../src/runtime/capabilities';
import { analyze } from '../../src/semantic';
import {
  ErrorCode,
  type CapabilityImplementationResolver,
} from '../../src/types';
import {
  CAN_SYMLINK,
  makeProject,
  removeTemporaryDirectories,
  temporaryDirectory,
  type Project,
} from './project-fixture';
import { parseAnalysed } from '../helpers/analysed';

afterEach(removeTemporaryDirectories);

const LOOKUP = 'capability lookup { input { q: String } output { r: String } }';

function programOf(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

function errorsOf(
  source: string,
  capabilityImplementations?: CapabilityImplementationResolver
): string[] {
  const analysis = analyze(programOf(source), { capabilityImplementations });
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value.errors.map((error) => `${error.code} ${error.message}`);
}

/** A project resolver that implements every key, once. */
const EVERYTHING: CapabilityImplementationResolver = {
  resolve: (key) => [`/impl/${key.split('::').join('/')}.ts`],
  candidates: (key) => [`/impl/${key.split('::').join('/')}.ts`],
};

function message(content: string): Message {
  return {
    id: 'm1',
    from: null,
    to: null,
    content,
    metadata: {},
    timestamp: new Date(),
  };
}

/** A tagged handler: what it returns says which key ran. */
function tagged(key: string, ran: string[]): CapabilityHandler {
  return async () => {
    ran.push(key);
    return { r: key, hits: [key] };
  };
}

function harness(
  source: string,
  script: Script,
  keys: readonly string[]
): {
  readonly runtime: ReturnType<typeof createRuntime>;
  readonly ran: string[];
  readonly asked: string[];
} {
  const ran: string[] = [];
  const asked: string[] = [];
  const registered = new Map(keys.map((key) => [key, tagged(key, ran)]));
  // Records every key the runtime fetches a handler by.
  const handlers = new Map(registered);
  const get = handlers.get.bind(handlers);
  handlers.get = (key: string) => {
    asked.push(key);
    return get(key);
  };
  const runtime = createRuntime({ capabilities: handlers });
  runtime.setDefaultProvider(new ScriptedProvider({ script }));
  runtime.load(programOf(source));
  return { runtime, ran, asked };
}

const CALL = (tool: string, args: Record<string, unknown>) => [
  { toolCalls: [{ name: tool, arguments: args }] },
  { content: 'done' },
];

describe('a module capability granted by its bare name runs under its module path', () => {
  const SOURCE = `
${LOOKUP}
module Tools {
  ${LOOKUP}
  export persona Worker { intent: "w" capabilities: [lookup] }
}`;

  it('fetches and runs the handler Tools::lookup, never the top-level lookup', async () => {
    const { runtime, ran, asked } = harness(
      SOURCE,
      { 'Tools::Worker': CALL('lookup', { q: 'x' }) },
      ['lookup', 'Tools::lookup']
    );

    await runtime.getPersona('Tools::Worker')!.process(message('go'));

    // Asked once to judge the persona before anything installs, once to
    // build it (ADR-046 D7): by this key only, never the top-level one.
    expect(new Set(asked)).toEqual(new Set(['Tools::lookup']));
    expect(ran).toEqual(['Tools::lookup']);
  });

  it('offers the model the tool by its last segment', () => {
    const { runtime } = harness(SOURCE, {}, ['Tools::lookup']);
    const offered = runtime.getPersona('Tools::Worker')!.describeCapabilities();
    expect(offered.implementations).toEqual([
      expect.objectContaining({ tool: 'lookup', key: 'Tools::lookup' }),
    ]);
  });

  it('refuses the load when only the bare key is registered, naming the module key and its file', () => {
    const source = `
module Tools {
  fn lookup(q: String) -> { r: String }
  persona Worker { intent: "w" capabilities: [lookup] }
}`;
    const runtime = createRuntime({
      capabilities: new Map([['lookup', tagged('lookup', [])]]),
    });
    expect(() => runtime.load(programOf(source))).toThrow(
      /declares capability "Tools::lookup", for which the host has registered no handler/
    );

    const empty = createRuntime({ capabilities: new Map() });
    expect(() => empty.load(programOf(source))).toThrow(
      /capabilities\/Tools\/lookup\.ts/
    );
  });

  it('runs Tools::lookup when another persona grants it by path from outside', async () => {
    const { runtime, ran } = harness(
      `
module Tools { export ${LOOKUP} }
persona Outside { intent: "o" capabilities: [Tools::lookup] }`,
      { Outside: CALL('lookup', { q: 'x' }) },
      ['lookup', 'Tools::lookup']
    );

    await runtime.getPersona('Outside')!.process(message('go'));

    expect(ran).toEqual(['Tools::lookup']);
  });
});

describe('the bare key outside any module is unchanged', () => {
  it('fetches and runs the handler lookup', async () => {
    const { runtime, ran, asked } = harness(
      `${LOOKUP}
persona Worker { intent: "w" capabilities: [lookup] }`,
      { Worker: CALL('lookup', { q: 'x' }) },
      ['lookup']
    );

    await runtime.getPersona('Worker')!.process(message('go'));

    expect(new Set(asked)).toEqual(new Set(['lookup']));
    expect(ran).toEqual(['lookup']);
  });

  it('keeps a top-level fn in capabilities/lookup.ts', () => {
    expect(
      declaredCapabilityNames(
        programOf('fn lookup(q: String) -> { r: String }')
      )
    ).toEqual(['lookup']);
  });
});

describe('two modules declaring one name are two capabilities', () => {
  const SOURCE = `
module A {
  fn lookup(q: String) -> { r: String }
  export persona W { intent: "a" capabilities: [lookup] }
}
module B {
  fn lookup(q: String) -> { r: String }
  export persona W { intent: "b" capabilities: [lookup] }
}`;

  it('runs each module’s own handler', async () => {
    const { runtime, ran } = harness(
      SOURCE,
      {
        'A::W': CALL('lookup', { q: 'x' }),
        'B::W': CALL('lookup', { q: 'x' }),
      },
      ['A::lookup', 'B::lookup']
    );

    await runtime.getPersona('A::W')!.process(message('go'));
    await runtime.getPersona('B::W')!.process(message('go'));

    expect(ran).toEqual(['A::lookup', 'B::lookup']);
  });

  it('is no collision for the analyzer, and asks for two files', () => {
    expect(errorsOf(SOURCE, EVERYTHING)).toEqual([]);
    const errors = errorsOf(SOURCE);
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain(
      `${ErrorCode.SEMANTIC_FN_WITHOUT_IMPLEMENTATION} "A::lookup"`
    );
    expect(errors[1]).toContain(
      `${ErrorCode.SEMANTIC_FN_WITHOUT_IMPLEMENTATION} "B::lookup"`
    );
  });

  it('still collides inside one module', () => {
    const errors = errorsOf(
      `module A {
  ${LOOKUP}
  fn lookup(q: String) -> { r: String }
}`,
      EVERYTHING
    );
    expect(errors).toEqual([
      expect.stringContaining(
        `${ErrorCode.SEMANTIC_FN_CAPABILITY_COLLISION} "A::lookup" is declared twice`
      ),
    ]);
  });
});

describe('a module and an ADR-040 owner compose as Module::Owner::name', () => {
  const INTERFACE =
    'interface Searchable { fn search(q: String) -> { hits: Array<String> } }';

  it('an interface fn in module M runs M::Searchable::search, for an implementer inside M', async () => {
    const { runtime, ran } = harness(
      `
module M {
  ${INTERFACE}
  export persona P implements Searchable { intent: "p" }
}`,
      { 'M::P': CALL('search', { q: 'x' }) },
      ['Searchable::search', 'M::Searchable::search']
    );

    await runtime.getPersona('M::P')!.process(message('go'));

    expect(ran).toEqual(['M::Searchable::search']);
  });

  it('and for an implementer outside M that names the interface by path', async () => {
    const { runtime, ran } = harness(
      `
module M { export ${INTERFACE} }
persona Q implements M::Searchable { intent: "q" }`,
      { Q: CALL('search', { q: 'x' }) },
      ['Searchable::search', 'M::Searchable::search']
    );

    await runtime.getPersona('Q')!.process(message('go'));

    expect(ran).toEqual(['M::Searchable::search']);
  });

  it('an override in module M runs M::P::search and replaces M::Searchable::search', async () => {
    const { runtime, ran } = harness(
      `
module M {
  ${INTERFACE}
  export persona P implements Searchable {
    intent: "p"
    fn search(q: String) -> { hits: Array<String> }
  }
}`,
      { 'M::P': CALL('search', { q: 'x' }) },
      ['M::Searchable::search', 'M::P::search', 'P::search']
    );

    await runtime.getPersona('M::P')!.process(message('go'));

    expect(ran).toEqual(['M::P::search']);
    expect(
      runtime.getPersona('M::P')!.describeCapabilities().implementations
    ).toEqual([
      expect.objectContaining({
        tool: 'search',
        key: 'M::P::search',
        replaces: ['M::Searchable::search'],
      }),
    ]);
  });

  it('names the module-qualified file in the analyzer’s refusal', () => {
    const errors = errorsOf(`
module M {
  ${INTERFACE}
  persona P implements Searchable {
    intent: "p"
    fn search(q: String) -> { hits: Array<String> }
  }
}`);
    expect(errors).toEqual([
      expect.stringContaining('capabilities/M/Searchable/search.ts'),
      expect.stringContaining('capabilities/M/P/search.ts'),
    ]);
  });
});

describe('the targets print the run key', () => {
  const SOURCE = `
module M {
  interface Searchable { fn search(q: String) -> { hits: Array<String> } }
  fn lookup(q: String) -> { r: String }
}`;

  it('TypeScript maps the tool to the key a host registers', () => {
    expect(generateTypeScript(programOf(SOURCE))).toContain(
      '{"search":"M::Searchable::search"}'
    );
  });

  it('Markdown names the module-qualified implementation file', () => {
    const markdown = generateMarkdown(programOf(SOURCE));
    expect(markdown).toContain('capabilities/M/Searchable/search.ts');
    expect(markdown).toContain('capabilities/M/lookup.ts');
    expect(markdown).not.toContain('capabilities/Searchable/search.ts');
  });
});

describe('the project resolver finds a module-scoped capability in its module folder', () => {
  function resolverFor(project: Project): ProjectCapabilityResolver {
    return new ProjectCapabilityResolver(project.root, project.dir);
  }

  function write(project: Project, segments: readonly string[]): string {
    const folder = join(project.dir, ...segments.slice(0, -1));
    mkdirSync(folder, { recursive: true });
    const path = join(folder, segments.at(-1)!);
    writeFileSync(path, 'export default async () => ({ r: "module" });');
    return path;
  }

  it('resolves Tools::lookup to capabilities/Tools/lookup.*, and not the bare file', () => {
    const project = makeProject();
    project.write('lookup.mjs', '');
    const file = write(project, ['Tools', 'lookup.mjs']);
    const resolver = resolverFor(project);

    expect(resolver.resolve('Tools::lookup')).toEqual([realpathSync(file)]);
    expect(resolver.candidates('Tools::lookup')).toContain(
      join(project.dir, 'Tools', 'lookup.ts')
    );
  });

  it('resolves M::Searchable::search two folders down', () => {
    const project = makeProject();
    const file = write(project, ['M', 'Searchable', 'search.ts']);
    expect(resolverFor(project).resolve('M::Searchable::search')).toEqual([
      realpathSync(file),
    ]);
    expect(resolverFor(project).resolve('Searchable::search')).toEqual([]);
  });

  it('matches each folder exactly', () => {
    const project = makeProject();
    write(project, ['m', 'Searchable', 'search.ts']);
    expect(resolverFor(project).resolve('M::Searchable::search')).toEqual([]);
  });

  it('refuses a device name in a module segment before any disk access', () => {
    const project = makeProject();
    let error: unknown = null;
    try {
      resolverFor(project).resolve('con::Searchable::search');
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(CapabilityImplementationError);
    expect((error as CapabilityImplementationError).reason).toBe(
      'invalid-name'
    );
  });

  it.skipIf(!CAN_SYMLINK)(
    'refuses an owner folder inside a module folder that links out of the implementation folder',
    () => {
      const project = makeProject();
      const elsewhere = temporaryDirectory('pcl-module-owner-elsewhere-');
      writeFileSync(join(elsewhere, 'search.ts'), '');
      mkdirSync(join(project.dir, 'M'));
      symlinkSync(elsewhere, join(project.dir, 'M', 'Searchable'), 'junction');

      let error: unknown = null;
      try {
        resolverFor(project).resolve('M::Searchable::search');
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(CapabilityImplementationError);
      expect((error as CapabilityImplementationError).reason).toBe(
        'outside-folder'
      );
    }
  );

  it('lets the analyzer accept, and the loader serve, a module fn implemented in its folder', async () => {
    const project = makeProject();
    write(project, ['Tools', 'lookup.mjs']);
    const source = `
module Tools {
  fn lookup(q: String) -> { r: String }
  persona Worker { intent: "w" capabilities: [lookup] }
}`;
    expect(errorsOf(source, resolverFor(project))).toEqual([]);

    const load = await loadProjectCapabilities({
      resolver: resolverFor(project),
      names: declaredCapabilityNames(programOf(source)),
      onStderr: () => {},
    });
    expect(load.failures).toEqual([]);
    expect([...load.handlers.keys()]).toEqual(['Tools::lookup']);
    expect(
      await load.handlers.get('Tools::lookup')!({ q: 'x' }, { persona: 'W' })
    ).toEqual({ r: 'module' });
  });

  it('refuses a module fn whose only file is the bare one, naming its folder', () => {
    const project = makeProject();
    project.write('lookup.mjs', '');
    const errors = errorsOf(
      `
module Tools {
  fn lookup(q: String) -> { r: String }
  persona Worker { intent: "w" capabilities: [lookup] }
}`,
      resolverFor(project)
    );
    expect(errors).toEqual([
      expect.stringContaining(
        `${ErrorCode.SEMANTIC_FN_WITHOUT_IMPLEMENTATION} "Tools::lookup"`
      ),
    ]);
    expect(errors[0]).toContain(join('capabilities', 'Tools', 'lookup.ts'));
  });
});
