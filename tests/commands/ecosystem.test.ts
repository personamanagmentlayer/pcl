/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The registry, module and test command families (ADR-007, ROADMAP 7.9)
 *
 * The three families that reach outside the runtime, and therefore the three
 * where the boundary matters most: a path must stay inside the working
 * directory, a file must check before it loads, and a sub-command that needs a
 * subsystem PCL does not have must say which one.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseCommand } from '../../src/commands';
import { createRuntime } from '../../src/runtime';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { RegistryManager } from '../../src/registry/manager';
import { MemoryBackend } from '../../src/registry/backends/memory';
import { ArtifactType } from '../../src/registry/interfaces';
import { diagnosticsOf } from '../helpers/diagnostics';
import { BY_HOST, parseAnalysed } from '../helpers/analysed';

const PROGRAM = `
persona Auditor { intent: "review a diff" skills { "review" } }
persona Critic { intent: "argue the other side" }

team Review {
  members: [Auditor, Critic]
  merge: consensus
}

workflow Pipeline { steps: Auditor -> Critic }
`;

const WORK = 'pcl-test-eco';

async function build(source = PROGRAM, withRegistry = false) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parse');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);

  let registry: RegistryManager | undefined;
  if (withRegistry) {
    const backend = new MemoryBackend();
    await backend.connect();
    registry = new RegistryManager({
      principal: { id: 'test:operator', admin: true },
      backend,
    });
  }

  const runtime = createRuntime(registry ? { registry } : {});
  runtime.setDefaultProvider(
    new ScriptedProvider({
      script: { '*': Array.from({ length: 30 }, () => ({ content: 'ok' })) },
    })
  );
  runtime.load(parsed.value.program);
  return { runtime, registry };
}

async function run(
  runtime: Awaited<ReturnType<typeof build>>['runtime'],
  line: string
) {
  const command = parseCommand(line);
  if (!command.ok) {
    throw new Error(
      `${line} did not parse: ${command.error.map((e) => e.message).join('; ')}`
    );
  }
  return runtime.execute(command.value);
}

beforeEach(() => {
  mkdirSync(join(process.cwd(), WORK), { recursive: true });
});

afterEach(() => {
  rmSync(join(process.cwd(), WORK), { recursive: true, force: true });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              REGISTRY
// ═══════════════════════════════════════════════════════════════════════════════

describe('registry', () => {
  it('says plainly when no registry is configured', async () => {
    const { runtime } = await build();
    const result = await run(runtime, '/persona registry list');

    expect(result.ok).toBe(false);
    expect(result.suggestion).toContain('RuntimeConfig.registry');
  });

  it('adds a file, lists it, and installs it back into the runtime', async () => {
    const { runtime } = await build(PROGRAM, true);
    const file = `${WORK}/extra.pcl`;
    writeFileSync(
      join(process.cwd(), file),
      'persona Extra { intent: "a third opinion" }\n',
      'utf8'
    );

    const added = await run(runtime, `/persona registry add "${file}"`);
    expect(added.ok).toBe(true);
    expect(added.data?.artifact).toBe('Extra');

    const listed = await run(runtime, '/persona registry list');
    expect(listed.summary).toContain('Extra@1.0.0');

    const installed = await run(runtime, '/persona registry install Extra');
    expect(installed.ok).toBe(true);
    expect(runtime.getPersona('Extra')).toBeDefined();
  });

  it('refuses to add a file that does not check', async () => {
    const { runtime, registry } = await build(PROGRAM, true);
    const file = `${WORK}/broken.pcl`;
    writeFileSync(
      join(process.cwd(), file),
      'workflow Broken { steps: Nobody }\n',
      'utf8'
    );

    const result = await run(runtime, `/persona registry add "${file}"`);
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('does not check');

    const found = await registry!.find({});
    expect(found.ok && found.value).toHaveLength(0);
  });

  it('refuses a path outside the working directory', async () => {
    const { runtime } = await build(PROGRAM, true);
    const result = await run(
      runtime,
      '/persona registry add "../elsewhere.pcl"'
    );

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('outside the working directory');
  });

  it('searches, publishes and removes', async () => {
    const { runtime, registry } = await build(PROGRAM, true);
    const created = await registry!.create({
      type: ArtifactType.PERSONA,
      metadata: { name: 'Searchable', version: '1.0.0', tags: ['audit'] },
      source: 'persona Searchable { intent: "x" }',
      stats: { downloads: 0, stars: 0, forks: 0, views: 0 },
      published: false,
      deleted: false,
    } as never);
    expect(created.ok).toBe(true);

    const found = await run(runtime, '/persona registry search "Searchable"');
    expect(found.ok).toBe(true);

    const published = await run(
      runtime,
      '/persona registry publish Searchable'
    );
    expect(published.ok).toBe(true);

    const removed = await run(runtime, '/persona registry remove Searchable');
    expect(removed.changed).toBe(true);
  });

  it('sync says what it actually does', async () => {
    const { runtime } = await build(PROGRAM, true);
    const result = await run(runtime, '/persona registry sync');

    // There is no remote to reconcile with, and implying a fetch would be the
    // command describing a subsystem that does not exist.
    expect(result.ok).toBe(true);
    expect(result.summary).toContain('Cleared the registry cache');
  });

  it('auth and remote refuse, naming the missing subsystem', async () => {
    const { runtime } = await build(PROGRAM, true);

    for (const sub of ['auth', 'remote']) {
      const result = await run(runtime, `/persona registry ${sub}`);
      expect(result.ok, sub).toBe(false);
      expect(result.suggestion).toContain('local');
      expect(result.suggestion).toContain('remote registry');
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              MODULE
// ═══════════════════════════════════════════════════════════════════════════════

describe('module', () => {
  it('lists what is loaded, by namespace', async () => {
    const { runtime } = await build();
    const result = await run(runtime, '/persona module list');

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('(root)');
    expect(result.summary).toContain('Auditor');
  });

  it('imports a file under a namespace', async () => {
    const { runtime } = await build();
    const file = `${WORK}/security.pcl`;
    writeFileSync(
      join(process.cwd(), file),
      'persona Scanner { intent: "look for secrets" }\n',
      'utf8'
    );

    const result = await run(
      runtime,
      `/persona module import "${file}" as security`
    );

    expect(result.ok).toBe(true);
    expect(runtime.getPersona('security::Scanner')).toBeDefined();
  });

  it('imports a file whose team names a member bare, all under the namespace (ADR-041 scenario 18)', async () => {
    const { runtime } = await build();
    const file = `${WORK}/crew.pcl`;
    writeFileSync(
      join(process.cwd(), file),
      'persona Lead { intent: "lead" }\nteam Crew { members: [Lead] }\n',
      'utf8'
    );

    const result = await run(
      runtime,
      `/persona module import "${file}" as ops`
    );

    expect(result.ok).toBe(true);
    // The team's bare `Lead` resolves inside the synthesised module.
    expect(
      runtime
        .getTeam('ops::Crew')!
        .getState()
        .members.map((member) => member.name)
    ).toEqual(['ops::Lead']);
  });

  it('refuses a namespace that is not one identifier (ADR-041 D7)', async () => {
    const { runtime } = await build();
    const file = `${WORK}/nested.pcl`;
    writeFileSync(
      join(process.cwd(), file),
      'persona Scanner { intent: "scan" }\n',
      'utf8'
    );

    const result = await run(
      runtime,
      `/persona module import "${file}" as security::inner`
    );

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('is not a module name');
    expect(runtime.getPersona('security::inner::Scanner')).toBeUndefined();
  });

  it('a declared module loads its contents, which used to be dropped', async () => {
    const { runtime } = await build(`
module infra {
  persona Deployer { intent: "ship it" }
}
`);

    // `Runtime.load` used to ignore a ModuleDeclaration entirely: the analyzer
    // scoped it, `pcl check` accepted it, and the runtime then had no persona
    // of any spelling.
    expect(runtime.getPersona('infra::Deployer')).toBeDefined();
  });

  it('a namespace set by command applies to later imports', async () => {
    const { runtime } = await build();
    const file = `${WORK}/ops.pcl`;
    writeFileSync(
      join(process.cwd(), file),
      'persona Operator { intent: "run it" }\n',
      'utf8'
    );

    await run(runtime, '/persona module namespace ops');
    await run(runtime, `/persona module import "${file}"`);

    expect(runtime.getPersona('ops::Operator')).toBeDefined();
  });

  it('refuses to import a file that does not check', async () => {
    const { runtime } = await build();
    const file = `${WORK}/bad.pcl`;
    writeFileSync(
      join(process.cwd(), file),
      'workflow Bad { steps: Nobody }\n',
      'utf8'
    );

    const result = await run(runtime, `/persona module import "${file}"`);
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('does not check');
  });

  it('deps reports the graph and what resolves to nothing', async () => {
    const { runtime } = await build();
    const result = await run(runtime, '/persona module deps');

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('team Review → Auditor, Critic');
    expect(result.summary).toContain('workflow Pipeline → Auditor, Critic');
    expect(result.data?.unresolved).toEqual([]);
  });

  it('deps names a reference that resolves to nothing', async () => {
    const { runtime } = await build(`
persona Auditor { intent: "x" }
workflow Broken { steps: Auditor }
`);
    runtime.getPersona('Auditor')!.deactivate();
    runtime.reset();
    runtime.load(
      (() => {
        const parsed = parseAnalysed('workflow Orphan { steps: Missing }');
        if (!parsed.ok) throw new Error('parse');
        return parsed.value.program;
      })(),
      // A reference that resolves to nothing is what this test reports, and
      // the analysis refuses it: loaded as the host's word (ADR-080 D3).
      BY_HOST
    );

    const result = await run(runtime, '/persona module deps');
    expect(result.summary).toContain('unresolved: Missing');
  });

  it('alias resolves in later commands, and may not shadow a persona', async () => {
    const { runtime } = await build();

    const aliased = await run(runtime, '/persona module alias A=Auditor');
    expect(aliased.ok).toBe(true);

    await run(runtime, '/persona +A');
    expect(runtime.getPersona('Auditor')!.getState().active).toBe(true);

    const shadow = await run(runtime, '/persona module alias Critic=Auditor');
    expect(shadow.ok).toBe(false);
    expect(shadow.summary).toContain('already a loaded persona');
  });

  it('exports a declaration', async () => {
    const { runtime } = await build();
    const result = await run(runtime, '/persona module export Auditor');

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('PersonaDeclaration');
  });

  it('create emits a module skeleton that parses', async () => {
    const { runtime } = await build();
    const result = await run(runtime, '/persona module create security');

    expect(result.ok).toBe(true);
    const parsed = parseAnalysed(String(result.data?.text));
    expect(diagnosticsOf(parsed)).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              TEST
// ═══════════════════════════════════════════════════════════════════════════════

const SUITE = {
  name: 'commands',
  cases: [
    {
      name: 'the workflow completes',
      source:
        'persona Auditor { intent: "review" }\nworkflow W { steps: Auditor }',
      workflow: 'W',
      input: 'a diff',
      script: { Auditor: [{ content: 'looks fine' }] },
      expect: { status: 'completed', output: { contains: 'fine' } },
    },
  ],
};

describe('test', () => {
  function writeSuite(body: unknown = SUITE): string {
    const file = `${WORK}/suite.json`;
    writeFileSync(join(process.cwd(), file), JSON.stringify(body), 'utf8');
    return file;
  }

  it('runs a suite and reports the totals', async () => {
    const { runtime } = await build();
    const file = writeSuite();

    const result = await run(runtime, `/persona test run "${file}"`);
    expect(result.ok).toBe(true);
    expect(result.summary).toContain('1/1 passed');
  });

  it('reports a failing case rather than a bare failure', async () => {
    const { runtime } = await build();
    const file = writeSuite({
      ...SUITE,
      cases: [
        {
          ...SUITE.cases[0],
          expect: { status: 'completed', output: { contains: 'nope' } },
        },
      ],
    });

    const result = await run(runtime, `/persona test run "${file}"`);
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('0/1 passed');
    expect(result.summary).toContain('the workflow completes');
  });

  it('report shows the last run, and says when there was none', async () => {
    const { runtime } = await build();
    expect((await run(runtime, '/persona test report')).summary).toContain(
      'No suite has been run'
    );

    const file = writeSuite();
    await run(runtime, `/persona test run "${file}"`);

    const report = await run(runtime, '/persona test report');
    expect(report.summary).toContain('1/1 passed');
  });

  it('coverage names the loaded personas no case exercised', async () => {
    const { runtime } = await build();
    const file = writeSuite();
    await run(runtime, `/persona test run "${file}"`);

    const coverage = await run(runtime, '/persona test coverage');
    expect(coverage.ok).toBe(true);
    // A persona no case ever invokes is untested, however green the suite is.
    expect(coverage.data?.untested).toContain('Critic');
  });

  it('benchmark says what it measures', async () => {
    const { runtime } = await build();
    const file = writeSuite();

    const result = await run(runtime, `/persona test benchmark "${file}"`);
    expect(result.ok).toBe(true);
    expect(result.summary).toContain('measures PCL, not a model');
    expect((result.data?.timings as number[]).length).toBe(5);
  });

  it('mock replaces the provider and says the contract still runs', async () => {
    const { runtime } = await build();
    const result = await run(runtime, '/persona test mock Auditor');

    expect(result.ok).toBe(true);
    expect(result.summary).toContain('its contract still runs');

    await run(runtime, '/persona +Auditor');
    const answer = await runtime.send('Auditor', 'hello');
    expect(answer.ok && answer.value.content).toBe('[mocked Auditor]');
  });

  it('assert reads the same expressions debug eval does', async () => {
    const { runtime } = await build();

    const holds = await run(
      runtime,
      '/persona test assert personas.count == 2'
    );
    expect(holds.ok).toBe(true);

    const fails = await run(
      runtime,
      '/persona test assert personas.count == 9'
    );
    expect(fails.ok).toBe(false);
    expect(fails.summary).toContain('does not hold');
  });

  it('create emits a suite that loads', async () => {
    const { runtime } = await build();
    const created = await run(runtime, '/persona test create smoke');

    expect(created.ok).toBe(true);
    const file = `${WORK}/created.json`;
    writeFileSync(
      join(process.cwd(), file),
      String(created.data?.text),
      'utf8'
    );

    const ran = await run(runtime, `/persona test run "${file}"`);
    expect(ran.ok).toBe(true);
  });

  it('watch starts and stops, one at a time', async () => {
    const { runtime } = await build();
    const file = writeSuite();

    const started = await run(runtime, `/persona test watch "${file}"`);
    expect(started.ok).toBe(true);

    const second = await run(runtime, `/persona test watch "${file}"`);
    expect(second.ok).toBe(false);
    expect(second.summary).toContain('Already watching');

    const stopped = await run(runtime, '/persona test watch off');
    expect(stopped.changed).toBe(true);
  });

  it('refuses a suite outside the working directory', async () => {
    const { runtime } = await build();
    const result = await run(runtime, '/persona test run "../suite.json"');

    expect(result.ok).toBe(false);
    expect(result.summary).toContain('outside the working directory');
  });
});
