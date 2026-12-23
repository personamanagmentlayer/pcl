/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Every command the AST declares is reachable and handled
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-007 D3 is the rule this file enforces mechanically: **a family that parses
 * has an executor**, and nothing is declared-but-inert. A hand audit can say
 * that today; only a guard keeps saying it.
 *
 * It reads the `subKind` unions out of `src/ast/index.ts` and requires a written
 * command line for each one. Add a sub-command to the AST without a line here
 * and this suite fails — which is exactly what happened to the fifteen families
 * for a year, when the AST declared ~100 sub-commands and the parser returned a
 * `HelpCommand` for every single one.
 *
 * Each entry says whether the sub-command **works** or **deliberately refuses**
 * (ADR-007 D6, A10, A11). A refusal must name its blocker; a working
 * sub-command must never answer with a generic "not implemented".
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { parseCommand } from '../../src/commands';
import { createRuntime, type Runtime } from '../../src/runtime';
import { VerifierRegistry } from '../../src/runtime/gates';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { RegistryManager } from '../../src/registry/manager';
import { MemoryBackend } from '../../src/registry/backends/memory';
import { ArtifactType } from '../../src/registry/interfaces';
import { parseAnalysed } from '../helpers/analysed';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const WORK = 'pcl-test-coverage';

// ═══════════════════════════════════════════════════════════════════════════════
//                     WHAT THE AST DECLARES
// ═══════════════════════════════════════════════════════════════════════════════

/** The `subKind` union members of one command interface, read from the AST. */
function declaredSubKinds(family: string): string[] {
  const source = readFileSync(join(ROOT, 'src/ast/index.ts'), 'utf8');
  const block = new RegExp(
    `export interface ${family} extends ASTNode \\{([\\s\\S]*?)\\n\\}`
  ).exec(source);
  if (!block) throw new Error(`${family} is not declared in the AST`);

  const union = /readonly subKind:([\s\S]*?);/.exec(block[1]);
  if (!union) return [];
  return [...union[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
}

// ═══════════════════════════════════════════════════════════════════════════════
//                     ONE COMMAND LINE PER SUB-COMMAND
// ═══════════════════════════════════════════════════════════════════════════════

/** `works`: it does its job. `refuses`: it refuses on purpose, naming why. */
type Expectation = 'works' | 'refuses';

interface Entry {
  readonly line: string;
  readonly expect: Expectation;
  /**
   * Commands that must run first for this one to have a subject — a saved
   * query, for instance. Kept explicit so the table stays a coverage check
   * rather than turning into one long scenario.
   */
  readonly before?: readonly string[];
}

const SUITE = `${WORK}/suite.json`;
const PROGRAM_FILE = `${WORK}/extra.pcl`;

const COMMANDS: Readonly<Record<string, Readonly<Record<string, Entry>>>> = {
  ActivationCommand: {
    activate: { line: '/persona +Auditor', expect: 'works' },
    deactivate: { line: '/persona -Auditor', expect: 'works' },
    clear: { line: '/persona clear', expect: 'works' },
    reset: { line: '/persona reset', expect: 'works' },
    spawn: { line: '/persona spawn 2xAuditor', expect: 'works' },
    isolate: { line: '/persona isolate Auditor', expect: 'works' },
    handover: { line: '/persona handover Auditor -> Writer', expect: 'works' },
  },

  CognitiveCommand: {
    depth: { line: '/persona depth=4', expect: 'works' },
    verbosity: { line: '/persona verbosity=2', expect: 'works' },
    tone: { line: '/persona tone=formal', expect: 'works' },
    output: { line: '/persona output=markdown', expect: 'works' },
    context: { line: '/persona context=compact', expect: 'works' },
    lang: { line: '/persona lang=fr', expect: 'works' },
  },

  ConfigurationCommand: {
    primary: { line: '/persona primary=Auditor', expect: 'works' },
    merge: { line: '/persona merge=debate', expect: 'works' },
    weights: { line: '/persona weights Auditor=2,Critic=1', expect: 'works' },
    quorum: { line: '/persona quorum=1/2', expect: 'works' },
    conflict: { line: '/persona conflict=Auditor>Critic', expect: 'works' },
    topic: { line: '/persona topic=release', expect: 'works' },
    delegate: { line: '/persona delegate security=Auditor', expect: 'works' },
    compose: { line: '/persona compose Auditor,Critic', expect: 'works' },
    chain: { line: '/persona chain Auditor>Critic', expect: 'works' },
    parallel: { line: '/persona parallel Auditor,Critic', expect: 'works' },
  },

  TeamCommand: {
    list: { line: '/persona team list', expect: 'works' },
    show: { line: '/persona team show Review', expect: 'works' },
    load: { line: '/persona team load Review', expect: 'works' },
    unload: { line: '/persona team unload Review', expect: 'works' },
    delete: { line: '/persona team delete Review', expect: 'works' },
    create: {
      line: '/persona team create Pair [Auditor, Writer] merge=append',
      expect: 'works',
    },
    edit: { line: '/persona team edit Review merge=vote', expect: 'works' },
    handover: {
      line: '/persona team handover Review -> Pair',
      expect: 'works',
      before: ['/persona team create Pair [Auditor, Writer] merge=append'],
    },
  },

  WorkflowCommand: {
    list: { line: '/persona workflow list', expect: 'works' },
    graph: { line: '/persona workflow graph Pipeline', expect: 'works' },
    run: { line: '/persona workflow run Pipeline with "x"', expect: 'works' },
    save: { line: '/persona workflow save Copy = Auditor', expect: 'works' },
    delete: { line: '/persona workflow delete Pipeline', expect: 'works' },
    export: { line: '/persona workflow export Pipeline', expect: 'works' },
    import: {
      line: `/persona workflow import "${PROGRAM_FILE}"`,
      expect: 'works',
    },
    inline: { line: '/persona workflow Auditor -> Critic', expect: 'works' },
    // These three need a run in progress; with none, they report that rather
    // than pretending. Held to "reachable and handled", not to "succeeds".
    pause: { line: '/persona workflow pause', expect: 'refuses' },
    resume: { line: '/persona workflow resume', expect: 'refuses' },
    cancel: { line: '/persona workflow cancel', expect: 'refuses' },
    status: { line: '/persona workflow status', expect: 'works' },
  },

  StateCommand: {
    status: { line: '/persona status', expect: 'works' },
    snapshot: { line: '/persona snapshot save mark', expect: 'works' },
    session: { line: '/persona session save monday', expect: 'works' },
    export: { line: `/persona export "${WORK}/out.json"`, expect: 'works' },
    import: { line: `/persona import "${WORK}/out.json"`, expect: 'works' },
    convert: { line: '/persona convert Auditor to yaml', expect: 'works' },
    pack: { line: '/persona pack', expect: 'works' },
    template: { line: '/persona template persona', expect: 'works' },
  },

  EventCommand: {
    emit: { line: '/persona event emit checkpoint', expect: 'works' },
    on: { line: '/persona event on workflow:completed', expect: 'works' },
    off: { line: '/persona event off workflow:completed', expect: 'works' },
    list: { line: '/persona event list', expect: 'works' },
    watch: { line: '/persona event watch persona:activated', expect: 'works' },
    unwatch: {
      line: '/persona event unwatch persona:activated',
      expect: 'works',
    },
  },

  ObservabilityCommand: {
    trace: { line: '/persona trace on', expect: 'works' },
    audit: { line: '/persona audit on', expect: 'works' },
    history: { line: '/persona history 5', expect: 'works' },
    metrics: { line: '/persona metrics', expect: 'works' },
    profile: { line: '/persona profile', expect: 'works' },
    explain: { line: '/persona explain Auditor', expect: 'works' },
    diff: { line: '/persona diff Auditor Critic', expect: 'works' },
  },

  RegistryCommand: {
    list: { line: '/persona registry list', expect: 'works' },
    show: { line: '/persona registry show Stored', expect: 'works' },
    search: { line: '/persona registry search "Stored"', expect: 'works' },
    add: { line: `/persona registry add "${PROGRAM_FILE}"`, expect: 'works' },
    remove: { line: '/persona registry remove Stored', expect: 'works' },
    sync: { line: '/persona registry sync', expect: 'works' },
    publish: { line: '/persona registry publish Stored', expect: 'works' },
    install: { line: '/persona registry install Stored', expect: 'works' },
    update: { line: '/persona registry update Stored', expect: 'works' },
    // ADR-007 A5/A11: every backend PCL ships is local, and a remote registry
    // must not ship before artefacts are signed (OWASP A03).
    auth: { line: '/persona registry auth', expect: 'refuses' },
    remote: { line: '/persona registry remote', expect: 'refuses' },
  },

  ModuleCommand: {
    list: { line: '/persona module list', expect: 'works' },
    create: { line: '/persona module create security', expect: 'works' },
    import: {
      line: `/persona module import "${PROGRAM_FILE}"`,
      expect: 'works',
    },
    export: { line: '/persona module export Auditor', expect: 'works' },
    deps: { line: '/persona module deps', expect: 'works' },
    namespace: { line: '/persona module namespace ops', expect: 'works' },
    alias: { line: '/persona module alias A=Auditor', expect: 'works' },
  },

  TestCommand: {
    run: { line: `/persona test run "${SUITE}"`, expect: 'works' },
    report: { line: '/persona test report', expect: 'works' },
    coverage: { line: '/persona test coverage', expect: 'works' },
    benchmark: { line: `/persona test benchmark "${SUITE}"`, expect: 'works' },
    create: { line: '/persona test create smoke', expect: 'works' },
    mock: { line: '/persona test mock Auditor', expect: 'works' },
    assert: {
      line: '/persona test assert personas.count > 0',
      expect: 'works',
    },
    watch: { line: '/persona test watch off', expect: 'works' },
  },

  QueryCommand: {
    select: { line: '/persona select * from personas', expect: 'works' },
    save: {
      line: '/persona query save idle select name from personas',
      expect: 'works',
    },
    run: {
      line: '/persona query run idle',
      expect: 'works',
      before: ['/persona query save idle select name from personas'],
    },
    list: { line: '/persona query list', expect: 'works' },
    explain: {
      line: '/persona query explain select * from personas',
      expect: 'works',
    },
  },

  DebugCommand: {
    enable: { line: '/persona debug enable', expect: 'works' },
    disable: { line: '/persona debug disable', expect: 'works' },
    inspect: { line: '/persona debug inspect Auditor', expect: 'works' },
    stack: { line: '/persona debug stack', expect: 'works' },
    watch: { line: '/persona debug watch personas.count', expect: 'works' },
    unwatch: { line: '/persona debug unwatch personas.count', expect: 'works' },
    eval: { line: '/persona debug eval personas.count', expect: 'works' },
    breakpoint: { line: '/persona debug breakpoint Auditor', expect: 'works' },
    // Reachable and handled; refuses because no run is held (ADR-007 A9).
    step: { line: '/persona debug step', expect: 'refuses' },
  },

  SecurityCommand: {
    audit: { line: '/persona security audit', expect: 'works' },
    scan: { line: '/persona security scan', expect: 'works' },
    allowlist: { line: '/persona security allowlist', expect: 'works' },
    // ADR-007 A11: persona identity is its own phase.
    sign: { line: '/persona security sign Auditor', expect: 'refuses' },
    verify: { line: '/persona security verify Auditor', expect: 'refuses' },
  },
};

/** Sub-commands that must **not** exist: removed rather than left refusing. */
const REMOVED: readonly string[] = [
  '/persona security encrypt Auditor',
  '/persona security decrypt Auditor',
];

/** Summaries that mean "nothing happened", which no sub-command may produce. */
const INERT = [/has no executor/i, /is not a configuration command/i];

// ═══════════════════════════════════════════════════════════════════════════════
//                     FIXTURE
// ═══════════════════════════════════════════════════════════════════════════════

const PROGRAM = `
persona Auditor { intent: "review a diff" skills { "review" } }
persona Critic { intent: "argue the other side" }
persona Writer { intent: "draft the summary" }

team Review {
  members: [Auditor, Critic]
  merge: consensus
}

workflow Pipeline { steps: Auditor -> Critic }
`;

async function build(): Promise<Runtime> {
  const parsed = parseAnalysed(PROGRAM);
  if (!parsed.ok) throw new Error('parse');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);

  const backend = new MemoryBackend();
  await backend.connect();
  const registry = new RegistryManager({
    principal: { id: 'test:operator', admin: true },
    backend,
  });
  const created = await registry.create({
    type: ArtifactType.PERSONA,
    metadata: { name: 'Stored', version: '1.0.0', tags: [] },
    source: 'persona Stored { intent: "already in the registry" }',
    stats: { downloads: 0, stars: 0, forks: 0, views: 0 },
    published: false,
    deleted: false,
  } as never);
  expect(created.ok).toBe(true);

  const runtime = createRuntime({
    registry,
    verifiers: new VerifierRegistry([
      {
        id: 'output.no-secrets',
        run: async () => ({ status: 'pass' as const, summary: 'ok' }),
      },
    ]),
  });
  runtime.setDefaultProvider(
    new ScriptedProvider({
      script: { '*': Array.from({ length: 60 }, () => ({ content: 'ok' })) },
    })
  );
  runtime.load(parsed.value.program);
  return runtime;
}

beforeAll(() => {
  mkdirSync(join(process.cwd(), WORK), { recursive: true });
  writeFileSync(
    join(process.cwd(), PROGRAM_FILE),
    'persona Extra { intent: "a third opinion" }\n',
    'utf8'
  );
  writeFileSync(
    join(process.cwd(), SUITE),
    JSON.stringify({
      name: 'coverage',
      cases: [
        {
          name: 'it completes',
          source:
            'persona Auditor { intent: "review" }\nworkflow W { steps: Auditor }',
          workflow: 'W',
          input: 'a diff',
          script: { Auditor: [{ content: 'fine' }] },
          expect: { status: 'completed' },
        },
      ],
    }),
    'utf8'
  );
});

afterAll(() => {
  rmSync(join(process.cwd(), WORK), { recursive: true, force: true });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     THE GUARD
// ═══════════════════════════════════════════════════════════════════════════════

describe('every sub-command the AST declares', () => {
  it('has a command line in this table', () => {
    const gaps: string[] = [];
    const extra: string[] = [];

    for (const family of Object.keys(COMMANDS)) {
      const declared = new Set(declaredSubKinds(family));
      const covered = new Set(Object.keys(COMMANDS[family]));

      for (const name of declared) {
        if (!covered.has(name)) gaps.push(`${family}.${name}`);
      }
      for (const name of covered) {
        if (!declared.has(name)) extra.push(`${family}.${name}`);
      }
    }

    // A sub-command the AST declares and this table does not name is one nobody
    // has decided about — the defect ADR-007 D3 exists to prevent.
    expect(gaps).toEqual([]);
    // A line for something the AST no longer declares means the table is stale.
    expect(extra).toEqual([]);
  });

  it('counts what it covers, so a silent shrink is visible', () => {
    const total = Object.values(COMMANDS).reduce(
      (sum, family) => sum + Object.keys(family).length,
      0
    );
    const refusing = Object.values(COMMANDS).reduce(
      (sum, family) =>
        sum +
        Object.values(family).filter((entry) => entry.expect === 'refuses')
          .length,
      0
    );

    expect(total).toBe(109);
    // Five deliberate refusals (ADR-007 A11) and three that need a run in
    // progress. Any other number means a refusal was added or removed without
    // a decision.
    expect(refusing).toBe(8);
  });

  it('parses into the family and sub-command it claims', () => {
    for (const [family, entries] of Object.entries(COMMANDS)) {
      for (const [subKind, entry] of Object.entries(entries)) {
        const parsed = parseCommand(entry.line);
        expect(parsed.ok, `${family}.${subKind}: ${entry.line}`).toBe(true);
        if (!parsed.ok) continue;

        const body = parsed.value.command as {
          kind: string;
          subKind?: string;
        };
        expect(body.kind, entry.line).toBe(family);
        expect(body.subKind, entry.line).toBe(subKind);
      }
    }
  });

  it('reaches an executor — none answers with a generic no-op', async () => {
    for (const [family, entries] of Object.entries(COMMANDS)) {
      for (const [subKind, entry] of Object.entries(entries)) {
        // A fresh runtime per command: the table is a coverage check, not a
        // scenario, and one command must not depend on another having run.
        const runtime = await build();
        for (const line of entry.before ?? []) {
          const setup = parseCommand(line);
          expect(setup.ok, `setup: ${line}`).toBe(true);
          if (setup.ok) {
            const outcome = await runtime.execute(setup.value);
            expect(outcome.ok, `setup: ${line}`).toBe(true);
          }
        }

        const parsed = parseCommand(entry.line);
        if (!parsed.ok) continue;

        const result = await runtime.execute(parsed.value);
        const where = `${family}.${subKind}: ${entry.line} → ${result.summary}`;

        for (const shape of INERT) {
          expect(shape.test(result.summary), where).toBe(false);
        }

        if (entry.expect === 'refuses') {
          expect(result.ok, where).toBe(false);
          // A refusal names what is missing and what to do instead; that is
          // what separates it from a silent no-op (ADR-007 D6).
          expect(
            (result.suggestion ?? '').length + result.summary.length,
            where
          ).toBeGreaterThan(20);
        } else {
          expect(result.ok, where).toBe(true);
        }
      }
    }
  }, 120_000);
});

describe('what was removed stays removed', () => {
  it('does not parse encrypt or decrypt', () => {
    // ADR-007 A10: a persona carries no secret material, so these had no
    // subject. Deleted rather than left refusing for ever.
    for (const line of REMOVED) {
      expect(parseCommand(line).ok, line).toBe(false);
    }
  });

  it('no longer declares them in the AST', () => {
    const security = declaredSubKinds('SecurityCommand');
    expect(security).not.toContain('encrypt');
    expect(security).not.toContain('decrypt');
  });
});
