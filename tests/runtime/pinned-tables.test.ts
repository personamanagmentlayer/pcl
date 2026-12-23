/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — pinned tables: learned offline, served frozen (ADR-067 D1, D4, D5)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The whole loop, measured: a run records what it verified
 * (`ObservationRecorder`), `pcl fit` turns the lines into a table, the file
 * pins it by SHA-256, and the next run routes and weighs by that table —
 * the same way on every run, because nothing the run does can change it.
 *
 * And what is refused, each with its code: a table the program cannot read
 * (191), one outside the project (192), one that is not the pinned text
 * (193), not a table (194), or fitted for another site (195) — at compile
 * time, and again at load for an AST that never went through `pcl check`.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  pinnedTableDigest,
  pinnedTableText,
  type RouteTable,
  type WeightsTable,
} from '../../src/compose/pinned-table';
import { fitRoute } from '../../src/eval/fit';
import { readObservations } from '../../src/eval/observations-reader';
import { loadProgramFile } from '../../src/loader/program-loader';
import { ObservationRecorder } from '../../src/observability/observation-recorder';
import { createRuntime, type RuntimeEvent } from '../../src/runtime';
import type {
  AIProvider,
  GenerationRequest,
} from '../../src/runtime/providers';
import { MockProvider } from '../../src/runtime/providers/mock';
import { parseAnalysed, itByHost, hostVouched } from '../helpers/analysed';

let project: string;
let outside: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'pcl-pinned-'));
  outside = mkdtempSync(join(tmpdir(), 'pcl-pinned-outside-'));
  writeFileSync(join(project, 'pcl.json'), '{"name":"p","version":"0.0.1"}');
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

function write(name: string, text: string): string {
  const path = join(project, name);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
  return path;
}

const PROVENANCE = {
  observations: `sha256:${'0'.repeat(64)}`,
  kept: 0,
  skipped: 0,
  sources: ['run'],
  fitter: 'pcl.fit.v1',
  objective: 'pass-rate',
  minSamples: 1,
} as const;

function routeTable(overrides: Partial<RouteTable> = {}): RouteTable {
  return {
    format: 'pcl.table.v1',
    kind: 'route',
    subject: 'Summarizer',
    candidates: ['anthropic', 'openai'],
    rows: [
      { key: '*', order: ['anthropic', 'openai'] },
      { key: 'billing', order: ['openai', 'anthropic'] },
    ],
    provenance: PROVENANCE,
    evidence: [],
    ...overrides,
  };
}

/** Writes `table` at `name` and returns the pin a `.pcl` writes for it. */
function pin(name: string, text: string): string {
  write(name, text);
  return `table("./${name}", sha256: "${pinnedTableDigest(text)}")`;
}

const persona = (route: string) =>
  `persona Summarizer {\n  intent: "summarize"\n  providers { anthropic, openai  route: ${route} }\n}\n`;

function load(source: string) {
  const loaded = loadProgramFile(write('main.pcl', source), source);
  return {
    program: loaded.program,
    errors: loaded.files.flatMap((file) => file.errors),
  };
}

/** A provider that answers with its own name, and records what it was asked. */
function source(
  name: string,
  fails = false
): AIProvider & {
  readonly asked: GenerationRequest[];
} {
  const asked: GenerationRequest[] = [];
  const provider = new MockProvider();
  Object.defineProperty(provider, 'name', { value: name });
  vi.spyOn(provider, 'generateResponse').mockImplementation(async (request) => {
    asked.push(request);
    if (fails) throw new Error(`${name} is down`);
    return {
      content: name,
      finishReason: 'stop',
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    };
  });
  return Object.assign(provider, { asked });
}

function runtimeFor(
  program: ReturnType<typeof load>['program'],
  providers: Record<string, AIProvider>
) {
  const runtime = createRuntime({
    providers: new Map(Object.entries(providers)),
  });
  runtime.load(program);
  return runtime;
}

const message = (content: string, topic?: string) => ({
  id: `m-${content}`,
  from: null,
  to: null,
  content,
  metadata: topic === undefined ? {} : { topic },
  timestamp: new Date(0),
});

describe('route: table(…) — the provider is chosen by the request’s topic', () => {
  it('routes each topic by its row, and any other topic — or none — by "*"', async () => {
    const { program, errors } = load(
      persona(pin('policies/summarizer.json', pinnedTableText(routeTable())))
    );
    expect(errors.map((e) => e.code)).toEqual([]);
    const runtime = runtimeFor(program, {
      anthropic: source('anthropic'),
      openai: source('openai'),
    });
    const summarizer = runtime.getPersona('Summarizer')!;

    const answers = [];
    for (const topic of ['billing', 'BILLING', 'shipping', undefined]) {
      answers.push((await summarizer.process(message('x', topic))).content);
    }

    // Topics compare case-insensitively, as a router's rule does (C11).
    expect(answers).toEqual(['openai', 'openai', 'anthropic', 'anthropic']);
  });

  it('decides the same on every run: two runtimes, a thousand requests, one sequence', async () => {
    const { program } = load(
      persona(pin('policies/summarizer.json', pinnedTableText(routeTable())))
    );
    const sequence = async () => {
      const runtime = runtimeFor(program, {
        anthropic: source('anthropic'),
        openai: source('openai'),
      });
      const out: string[] = [];
      for (let i = 0; i < 1_000; i++) {
        const topic = ['billing', 'shipping', 'Billing', 'legal'][i % 4];
        out.push(
          (
            await runtime
              .getPersona('Summarizer')!
              .process(message(`q${i}`, topic))
          ).content
        );
      }
      return out;
    };
    const [first, second] = [await sequence(), await sequence()];
    expect(second).toEqual(first);
    expect(new Set(first)).toEqual(new Set(['openai', 'anthropic']));
  });

  it('carries the choice with each answer, so two requests in flight never read each other’s (C10)', async () => {
    const { program } = load(
      persona(pin('policies/summarizer.json', pinnedTableText(routeTable())))
    );
    const runtime = runtimeFor(program, {
      anthropic: source('anthropic'),
      openai: source('openai'),
    });
    const summarizer = runtime.getPersona('Summarizer')!;

    const [billing, other] = await Promise.all([
      summarizer.process(message('a', 'billing')),
      summarizer.process(message('b', 'shipping')),
    ]);

    expect(billing.metadata.context?.route).toEqual({
      route: 'table',
      table: './policies/summarizer.json',
      subject: 'Summarizer',
      key: 'billing',
      provider: 'openai',
      order: ['openai', 'anthropic'],
    });
    expect(other.metadata.context?.route).toMatchObject({
      key: '*',
      provider: 'anthropic',
    });
  });
});

describe('the loop: a run records, pcl fit learns, the next run serves', () => {
  it('turns verified outcomes into the table the next run routes by', async () => {
    // A starting table that sends everything to anthropic, which fails.
    const start = routeTable({
      rows: [{ key: '*', order: ['anthropic', 'openai'] }],
    });
    const { program } = load(
      persona(pin('policies/summarizer.json', pinnedTableText(start)))
    );
    const lines: string[] = [];
    const recorder = new ObservationRecorder({ write: (l) => lines.push(l) });
    const runtime = runtimeFor(program, {
      anthropic: source('anthropic', true),
      openai: source('openai'),
    });
    runtime.on(recorder.record);
    for (let i = 0; i < 40; i++) {
      await runtime
        .getPersona('Summarizer')!
        .process(message(`q${i}`, 'billing'))
        .catch(() => undefined);
    }

    // Every call was recorded — the failed ones too: a table learned from
    // successes alone would read every provider as always passing.
    expect(recorder.failed()).toBeNull();
    expect(lines).toHaveLength(40);
    expect(JSON.parse(lines[0]!)).toEqual({
      candidate: 'anthropic',
      format: 'pcl.observation.v1',
      key: 'billing',
      kind: 'route',
      outcome: 'fail',
      source: 'run',
      subject: 'Summarizer',
    });
    // Content-free: neither the prompts nor the answers.
    expect(lines.join('')).not.toMatch(/q\d+|is down/);

    // Openai answers for a while, by hand, as another run would have it.
    const observed = [
      ...lines,
      ...Array.from(
        { length: 40 },
        () =>
          `${JSON.stringify({ candidate: 'openai', format: 'pcl.observation.v1', key: 'billing', kind: 'route', outcome: 'pass', source: 'run', subject: 'Summarizer' })}\n`
      ),
    ].join('');
    const fitted = fitRoute({
      read: readObservations(observed, {
        kind: 'route',
        subject: 'Summarizer',
      }),
      subject: 'Summarizer',
      candidates: ['anthropic', 'openai'],
      minSamples: 30,
    });
    expect(fitted.rows).toEqual([
      { key: '*', order: ['openai', 'anthropic'] },
      { key: 'billing', order: ['openai', 'anthropic'] },
    ]);

    // Pinned again, the next run serves the learned order.
    const next = load(
      persona(pin('policies/summarizer.json', pinnedTableText(fitted)))
    );
    expect(next.errors.map((e) => e.code)).toEqual([]);
    const served = runtimeFor(next.program, {
      anthropic: source('anthropic', true),
      openai: source('openai'),
    });
    expect(
      (await served.getPersona('Summarizer')!.process(message('x', 'billing')))
        .content
    ).toBe('openai');
  });
});

describe('weights: table(…) — a team weighed by a pinned table', () => {
  const weights = (overrides: Partial<WeightsTable> = {}): WeightsTable => ({
    format: 'pcl.table.v1',
    kind: 'weights',
    subject: 'Panel',
    members: ['Security', 'Audit'],
    floorBp: 500,
    weights: [
      { member: 'Security', bp: 7_000 },
      { member: 'Audit', bp: 3_000 },
    ],
    provenance: PROVENANCE,
    evidence: [],
    ...overrides,
  });
  const team = (pinned: string) =>
    `persona Security { intent: "s" }\npersona Audit { intent: "a" }\n` +
    `team Panel {\n  members: [Security, Audit]\n  merge: weighted\n  weights: ${pinned}\n}\n`;

  it('compiles and loads, and the team weighs as the table says', () => {
    const { program, errors } = load(
      team(pin('policies/panel.json', pinnedTableText(weights())))
    );
    expect(errors.map((e) => e.code)).toEqual([]);
    const runtime = createRuntime({});
    runtime.load(program);
    expect(runtime.getTeam('Panel')!.getState().config.weights).toEqual(
      new Map([
        ['Security', 0.7],
        ['Audit', 0.3],
      ])
    );
  });

  it('refuses weights { } and weights: table(…) together (E_SEMANTIC_001)', () => {
    const pinned = pin('policies/panel.json', pinnedTableText(weights()));
    const { errors } = load(
      team(pinned).replace(
        '  weights: ',
        '  weights { Security: 0.5  Audit: 0.5 }\n  weights: '
      )
    );
    expect(errors.map((e) => e.code)).toContain('E_SEMANTIC_001');
  });

  it('refuses a table without merge: weighted to read it', () => {
    const pinned = pin('policies/panel.json', pinnedTableText(weights()));
    const { errors } = load(team(pinned).replace('  merge: weighted\n', ''));
    expect(errors.map((e) => e.code)).toContain('E_SEMANTIC_058');
  });

  it('refuses a table fitted over other members (E_SEMANTIC_195)', () => {
    const other = weights({
      members: ['Security', 'Legal'],
      weights: [
        { member: 'Security', bp: 5_000 },
        { member: 'Legal', bp: 5_000 },
      ],
    });
    const { errors } = load(
      team(pin('policies/panel.json', pinnedTableText(other)))
    );
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_195']);
  });
});

describe('what a pinned table refuses, with its code', () => {
  it('191 — a path that is not a relative .json', () => {
    const { errors } = load(
      persona('table("policies/x.csv", sha256: "' + '0'.repeat(64) + '")')
    );
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_191']);
  });

  it('191 — a file that does not exist', () => {
    const { errors } = load(
      persona(`table("./policies/none.json", sha256: "${'0'.repeat(64)}")`)
    );
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_191']);
  });

  it('192 — a table outside the project', () => {
    writeFileSync(join(outside, 'x.json'), pinnedTableText(routeTable()));
    const name = outside.split(/[\\/]/).pop()!;
    const { errors } = load(
      persona(
        `table("../${name}/x.json", sha256: "${pinnedTableDigest(pinnedTableText(routeTable()))}")`
      )
    );
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_192']);
  });

  it('193 — a pin that is not a SHA-256, and a text that is not the pinned one', () => {
    write('policies/s.json', pinnedTableText(routeTable()));
    expect(
      load(persona('table("./policies/s.json", sha256: "abc")')).errors.map(
        (e) => e.code
      )
    ).toEqual(['E_SEMANTIC_193']);
    const changed = load(
      persona(`table("./policies/s.json", sha256: "${'f'.repeat(64)}")`)
    ).errors;
    expect(changed.map((e) => e.code)).toEqual(['E_SEMANTIC_193']);
    // Both digests named, never the table's text.
    expect(changed[0]!.message).toContain('f'.repeat(64));
    expect(changed[0]!.message).not.toContain('billing');
  });

  it.each([
    ['not canonical', (t: string) => t.replace('{', '{ ')],
    [
      'a key written twice',
      (t: string) => t.replace('{"candidates"', '{"subject":"X","candidates"'),
    ],
    [
      'a key outside the shape',
      (t: string) => t.replace('{"candidates"', '{"__proto__":{},"candidates"'),
    ],
    [
      'no "*" row',
      () =>
        pinnedTableText(
          routeTable({
            rows: [{ key: 'billing', order: ['openai', 'anthropic'] }],
          })
        ),
    ],
    // 120 000 levels made a recursive encoder throw RangeError (security
    // review S5): the closed shape refuses it top-down, before any recursion.
    [
      'nested 120 000 levels deep',
      () => `${'['.repeat(120_000)}${']'.repeat(120_000)}\n`,
    ],
    [
      'nested deep inside a known key',
      (t: string) =>
        t.replace(
          '"evidence":[]',
          `"evidence":[${'['.repeat(120_000)}${']'.repeat(120_000)}]`
        ),
    ],
  ])('194 — a table %s', (_label, mutate) => {
    const text = mutate(pinnedTableText(routeTable()));
    const { errors } = load(persona(pin('policies/s.json', text)));
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_194']);
  });

  it('195 — a table fitted for another persona, or over other providers', () => {
    expect(
      load(
        persona(
          pin(
            'policies/a.json',
            pinnedTableText(routeTable({ subject: 'Other' }))
          )
        )
      ).errors.map((e) => e.code)
    ).toEqual(['E_SEMANTIC_195']);
    expect(
      load(
        persona(
          pin(
            'policies/b.json',
            pinnedTableText(
              routeTable({
                candidates: ['anthropic', 'bedrock'],
                rows: [{ key: '*', order: ['anthropic', 'bedrock'] }],
              })
            )
          )
        )
      ).errors.map((e) => e.code)
    ).toEqual(['E_SEMANTIC_195']);
  });

  itByHost(
    'refuses at load too, for an AST that never went through pcl check',
    () => {
      const text = pinnedTableText(routeTable());
      const parsed = parseAnalysed(
        persona(
          `table("./policies/s.json", sha256: "${pinnedTableDigest(text)}")`
        )
      );
      if (!parsed.ok)
        throw new Error('parseAnalysed() is expected to return Ok');
      // No loader read the file: the program carries no text.
      const runtime = createRuntime({
        providers: new Map([
          ['anthropic', source('anthropic')],
          ['openai', source('openai')],
        ]),
      });
      expect(() => runtime.load(parsed.value.program, hostVouched())).toThrow(
        /carries no text for it/
      );
    }
  );

  itByHost('refuses at load a carried text that is not the pinned one', () => {
    const { program } = load(
      persona(pin('policies/s.json', pinnedTableText(routeTable())))
    );
    const tampered = JSON.parse(
      JSON.stringify(program).replace('\\"billing\\"', '\\"refunds\\"')
    );
    const runtime = createRuntime({
      providers: new Map([
        ['anthropic', source('anthropic')],
        ['openai', source('openai')],
      ]),
    });
    expect(() => runtime.load(tampered, hostVouched())).toThrow(
      /E_SEMANTIC_193/
    );
  });
});

describe('a pinned table in a document (ADR-006 D6)', () => {
  const SOURCE = () =>
    persona(pin('policies/s.json', pinnedTableText(routeTable()))) +
    `persona Security { intent: "s" }\npersona Audit { intent: "a" }\n` +
    `team Panel {\n  members: [Security, Audit]\n  merge: weighted\n  weights: ${pin(
      'policies/panel.json',
      pinnedTableText({
        format: 'pcl.table.v1',
        kind: 'weights',
        subject: 'Panel',
        members: ['Security', 'Audit'],
        floorBp: 500,
        weights: [
          { member: 'Security', bp: 6_000 },
          { member: 'Audit', bp: 4_000 },
        ],
        provenance: PROVENANCE,
        evidence: [],
      })
    )}\n}\n`;

  it.each([
    ['JSON', 'program.json'],
    ['YAML', 'program.yaml'],
  ])(
    'a %s program carries the reference — never the text — and reads the table again',
    async (_label, file) => {
      const { generateJSON, generateYAML } = await import('../../src/codegen');
      const { program, errors } = load(SOURCE());
      expect(errors).toEqual([]);
      const document = (file.endsWith('.json') ? generateJSON : generateYAML)(
        program
      );
      expect(document).toContain('./policies/s.json');
      expect(document).not.toContain('"rows"');

      const reread = loadProgramFile(write(file, document), document);
      expect(reread.files.flatMap((f) => f.errors)).toEqual([]);
      const runtime = runtimeFor(reread.program, {
        anthropic: source('anthropic'),
        openai: source('openai'),
      });
      expect(
        (
          await runtime
            .getPersona('Summarizer')!
            .process(message('x', 'billing'))
        ).content
      ).toBe('openai');
      expect(runtime.getTeam('Panel')!.getState().config.weights).toEqual(
        new Map([
          ['Security', 0.6],
          ['Audit', 0.4],
        ])
      );
    }
  );
});

describe('the events a recorder reads', () => {
  it('announces each verified outcome, a failed one with the provider the rule chose', async () => {
    const { program } = load(
      persona(pin('policies/s.json', pinnedTableText(routeTable())))
    );
    const runtime = runtimeFor(program, {
      anthropic: source('anthropic'),
      openai: source('openai', true),
    });
    const events: RuntimeEvent[] = [];
    runtime.on((event) => {
      if (event.type === 'persona:outcome') events.push(event);
    });
    await runtime
      .getPersona('Summarizer')!
      .process(message('x', 'billing'))
      .catch(() => undefined);
    await runtime.getPersona('Summarizer')!.process(message('y', 'other'));

    expect(events).toEqual([
      {
        type: 'persona:outcome',
        persona: 'Summarizer',
        declared: 'Summarizer',
        outcome: 'fail',
        provider: 'openai',
        route: {
          table: './policies/s.json',
          subject: 'Summarizer',
          key: 'billing',
          topic: 'billing',
        },
        confidenceBp: null,
      },
      {
        type: 'persona:outcome',
        persona: 'Summarizer',
        declared: 'Summarizer',
        outcome: 'pass',
        provider: 'anthropic',
        route: {
          table: './policies/s.json',
          subject: 'Summarizer',
          key: '*',
          topic: 'other',
        },
        confidenceBp: null,
      },
    ]);
  });
});

describe('T8 — an escalation never poisons the origin’s route table', () => {
  /** A provider measuring `value` as its confidence; `fails` throws instead. */
  function measured(name: string, value: number, fails = false): AIProvider {
    const provider = new MockProvider();
    Object.defineProperty(provider, 'name', { value: name });
    Object.defineProperty(provider, 'capabilities', {
      value: {
        ...provider.capabilities,
        confidence: { measured: 'test', estimate: null },
      },
    });
    vi.spyOn(provider, 'generateResponse').mockImplementation(async () => {
      if (fails) throw new Error(`${name} is down`);
      return {
        content: `${name} answer`,
        finishReason: 'stop',
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
        confidence: {
          value,
          source: 'measured',
          basis: 'test',
          provider: name,
        },
      };
    });
    return provider;
  }

  async function run(seniorFails: boolean) {
    const route = pin(
      'policies/summarizer.json',
      pinnedTableText(routeTable())
    );
    const { program, errors } = load(
      `persona Summarizer {\n  intent: "summarize"\n  providers { anthropic, openai  route: ${route} }\n  on_low_confidence: escalate(Senior, below: 0.60)\n}\n` +
        'persona Senior { intent: "s"  provider: seniors }\n'
    );
    expect(errors.map((e) => e.code)).toEqual([]);
    const lines: string[] = [];
    const recorder = new ObservationRecorder({ write: (l) => lines.push(l) });
    const runtime = runtimeFor(program, {
      anthropic: measured('anthropic', 0.9),
      openai: measured('openai', 0.1),
      seniors: measured('seniors', 0.9, seniorFails),
    });
    runtime.on(recorder.record);
    const settled = await runtime
      .getPersona('Summarizer')!
      .process(message('q', 'billing'))
      .then(
        (answer) => answer.content,
        () => 'failed'
      );
    return {
      settled,
      observed: lines.map(
        (line) => JSON.parse(line) as Record<string, unknown>
      ),
    };
  }

  // The draft is the only outcome of the route that chose it: one line, its
  // own (`openai`, first for `billing`), whatever the target then did.
  const draftOnly = [
    {
      candidate: 'openai',
      format: 'pcl.observation.v1',
      key: 'billing',
      kind: 'route',
      outcome: 'pass',
      source: 'run',
      subject: 'Summarizer',
    },
  ];

  // The draft's raw confidence, under the origin, by its declared source.
  const draftConfidence = {
    confidenceBp: 1000,
    format: 'pcl.observation.v1',
    kind: 'confidence',
    outcome: 'pass',
    provider: 'openai',
    source: 'run',
    subject: 'Summarizer',
  };

  it('observes the draft once when the target answers', async () => {
    const { settled, observed } = await run(false);
    expect(settled).toBe('seniors answer');
    expect(observed.filter((o) => o.subject === 'Summarizer')).toEqual([
      ...draftOnly,
      draftConfidence,
    ]);
    // The target's answer is the target's own observation.
    expect(observed.filter((o) => o.subject !== 'Summarizer')).toEqual([
      {
        confidenceBp: 9000,
        format: 'pcl.observation.v1',
        kind: 'confidence',
        outcome: 'pass',
        provider: 'seniors',
        source: 'run',
        subject: 'Senior',
      },
    ]);
  });

  it('never records the target’s failure against the origin’s route', async () => {
    const { settled, observed } = await run(true);
    expect(settled).toBe('failed');
    expect(observed).toEqual([...draftOnly, draftConfidence]);
  });
});

describe('a routed persona is calibrated by the declared source the route chose', () => {
  /** A client labelled `label`, measuring 0.70, buffered and streamed. */
  function labelled(label: string): AIProvider {
    const client = new MockProvider();
    Object.defineProperty(client, 'name', { value: label });
    Object.defineProperty(client, 'capabilities', {
      value: {
        ...client.capabilities,
        streaming: true,
        confidence: { measured: 'test', estimate: null },
      },
    });
    const confidence = {
      value: 0.7,
      source: 'measured' as const,
      basis: 'test',
      provider: label,
    };
    vi.spyOn(client, 'generateResponse').mockImplementation(async () => ({
      content: label,
      finishReason: 'stop',
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      confidence,
    }));
    vi.spyOn(client, 'streamResponse').mockImplementation(async function* () {
      yield { content: label, done: false };
      yield {
        content: '',
        done: true,
        finishReason: 'stop' as const,
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
        confidence,
      };
    });
    return client;
  }

  function routedRuntime() {
    const route = pin(
      'policies/summarizer.json',
      pinnedTableText(routeTable())
    );
    const calibrationText = pinnedTableText({
      format: 'pcl.table.v1',
      kind: 'calibration',
      subject: 'Summarizer',
      providers: [
        { provider: 'openai', steps: [{ upToBp: 10_000, valueBp: 2_000 }] },
      ],
      provenance: { ...PROVENANCE, objective: 'calibration' },
      evidence: [],
    });
    const calibration = pin('policies/calibration.json', calibrationText);
    const { program, errors } = load(
      `persona Summarizer {\n  intent: "summarize"\n  providers { anthropic, openai  route: ${route} }\n  calibration: ${calibration}\n}\n`
    );
    expect(errors.map((e) => e.code)).toEqual([]);
    // Both clients label themselves: only the declared name keys the table.
    return runtimeFor(program, {
      anthropic: labelled('vendor-a'),
      openai: labelled('vendor-b'),
    });
  }

  it('buffered', async () => {
    const answer = await routedRuntime()
      .getPersona('Summarizer')!
      .process(message('q', 'billing'));
    expect(answer.confidence).toMatchObject({
      source: 'calibrated',
      value: 0.2,
    });
  });

  it('streamed', async () => {
    let final: { confidence: unknown } | undefined;
    for await (const piece of routedRuntime()
      .getPersona('Summarizer')!
      .processStream(message('q', 'billing'))) {
      if (piece.response !== undefined) final = piece.response;
    }
    expect(final?.confidence).toMatchObject({
      source: 'calibrated',
      value: 0.2,
    });
  });
});
