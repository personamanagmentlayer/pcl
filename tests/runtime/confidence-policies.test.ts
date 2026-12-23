/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — on_low_confidence and calibration (ADR-067 D10, D11)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `on_low_confidence: escalate(Senior, below: 0.60)`: an answer whose
 * measured — or calibrated — confidence is below the threshold is replaced by
 * the target's answer to the original request. The draft is never returned,
 * never shown to the target, never recorded; it is observed, as an outcome of
 * its own. A confidence that is not a measurement decides nothing, and says so.
 *
 * `calibration: table(…)`: a measurement read through a pinned table becomes
 * `source: calibrated` — and nothing else is ever calibrated.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  pinnedTableDigest,
  pinnedTableText,
  type CalibrationTable,
} from '../../src/compose/pinned-table';
import { fitCalibration } from '../../src/eval/fit';
import { readObservations } from '../../src/eval/observations-reader';
import { loadProgramFile } from '../../src/loader/program-loader';
import { ObservationRecorder } from '../../src/observability/observation-recorder';
import { analyze } from '../../src/semantic';
import { createRuntime, type RuntimeEvent } from '../../src/runtime';
import type {
  AIProvider,
  GenerationRequest,
} from '../../src/runtime/providers';
import { MockProvider } from '../../src/runtime/providers/mock';
import { parseAnalysed } from '../helpers/analysed';

let project: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'pcl-confidence-'));
  writeFileSync(join(project, 'pcl.json'), '{"name":"p","version":"0.0.1"}');
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

function write(name: string, text: string): string {
  const path = join(project, name);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
  return path;
}

function load(source: string) {
  const loaded = loadProgramFile(write('main.pcl', source), source);
  return {
    program: loaded.program,
    errors: loaded.files.flatMap((file) => file.errors),
  };
}

/**
 * A provider that measures (or estimates) its confidence, answering with its
 * own name; `measured: false` is a provider that never measures.
 */
function provider(
  name: string,
  confidence: { value: number; source: 'measured' | 'estimate' },
  options: { measures?: boolean; streaming?: boolean } = {}
): AIProvider & { readonly asked: GenerationRequest[] } {
  const asked: GenerationRequest[] = [];
  const mock = new MockProvider();
  Object.defineProperty(mock, 'name', { value: name });
  Object.defineProperty(mock, 'capabilities', {
    value: {
      ...mock.capabilities,
      streaming: options.streaming ?? true,
      confidence: {
        measured: options.measures === false ? null : 'mean token probability',
        estimate: null,
      },
    },
  });
  vi.spyOn(mock, 'generateResponse').mockImplementation(async (request) => {
    asked.push(request);
    return {
      content: `${name} answer`,
      finishReason: 'stop',
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      confidence: { ...confidence, basis: 'test', provider: name },
    };
  });
  return Object.assign(mock, { asked });
}

const PROGRAM = (below = '0.60', extra = '') => `
persona Drafter {
  intent: "draft"
  provider: drafts
  on_low_confidence: escalate(Senior, below: ${below})
${extra}
}
persona Senior {
  intent: "answer carefully"
  provider: seniors
}
`;

function runtimeFor(
  program: ReturnType<typeof load>['program'],
  providers: Record<string, AIProvider>
) {
  const runtime = createRuntime({
    providers: new Map(Object.entries(providers)),
  });
  runtime.load(program);
  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  return { runtime, events };
}

const message = (content: string) => ({
  id: `m-${content}`,
  from: null,
  to: null,
  content,
  metadata: {},
  timestamp: new Date(0),
});

describe('on_low_confidence: escalate(…)', () => {
  it('replaces a draft below the threshold by the target’s answer to the original request', async () => {
    const { program, errors } = load(PROGRAM());
    expect(errors.map((e) => e.code)).toEqual([]);
    const drafts = provider('drafts', { value: 0.42, source: 'measured' });
    const seniors = provider('seniors', { value: 0.9, source: 'measured' });
    const { runtime, events } = runtimeFor(program, { drafts, seniors });

    const answer = await runtime
      .getPersona('Drafter')!
      .process(message('what is the policy?'));

    expect(answer.content).toBe('seniors answer');
    expect(answer.metadata.escalation).toEqual({
      from: 'Drafter',
      to: 'Senior',
      valueBp: 4_200,
      thresholdBp: 6_000,
    });
    // The target was asked the original request, and never shown the draft.
    expect(seniors.asked).toHaveLength(1);
    expect(seniors.asked[0]!.prompt).toBe('what is the policy?');
    expect(JSON.stringify(seniors.asked[0])).not.toContain('drafts answer');
    // The draft is not in the conversation: the target's answer is.
    const remembered = runtime
      .getPersona('Drafter')!
      .getState()
      .memory.shortTerm.map((m) => m.content);
    expect(remembered).toEqual([
      'what is the policy?',
      'seners answer'.replace('seners', 'seniors'),
    ]);
    expect(events.filter((e) => e.type === 'persona:escalation')).toEqual([
      {
        type: 'persona:escalation',
        persona: 'Drafter',
        target: 'Senior',
        outcome: 'escalated',
        source: 'measured',
        valueBp: 4_200,
        thresholdBp: 6_000,
      },
    ]);
    // The draft is an outcome of its own (it passed its contract), observed
    // so a calibration sees the answers below the threshold too.
    expect(
      events
        .filter((e) => e.type === 'persona:outcome')
        .map((e) => [
          (e as { persona: string }).persona,
          (e as { confidenceBp: number }).confidenceBp,
        ])
    ).toEqual([
      ['Drafter', 4_200],
      ['Senior', 9_000],
    ]);
  });

  it('keeps an answer at or above the threshold', async () => {
    const { program } = load(PROGRAM());
    const seniors = provider('seniors', { value: 0.9, source: 'measured' });
    const { runtime, events } = runtimeFor(program, {
      drafts: provider('drafts', { value: 0.6, source: 'measured' }),
      seniors,
    });
    const answer = await runtime.getPersona('Drafter')!.process(message('q'));
    expect(answer.content).toBe('drafts answer');
    expect(answer.metadata.escalation).toBeUndefined();
    expect(seniors.asked).toHaveLength(0);
    expect(events.some((e) => e.type === 'persona:escalation')).toBe(false);
  });

  it('decides nothing on a confidence that is not a measurement, and says so', async () => {
    const { program } = load(PROGRAM());
    const seniors = provider('seniors', { value: 0.9, source: 'measured' });
    const { runtime, events } = runtimeFor(program, {
      drafts: provider('drafts', { value: 0.1, source: 'estimate' }),
      seniors,
    });
    const answer = await runtime.getPersona('Drafter')!.process(message('q'));
    expect(answer.content).toBe('drafts answer');
    expect(seniors.asked).toHaveLength(0);
    expect(events.filter((e) => e.type === 'persona:escalation')).toEqual([
      {
        type: 'persona:escalation',
        persona: 'Drafter',
        target: 'Senior',
        outcome: 'not-measured',
        source: 'estimate',
        valueBp: null,
        thresholdBp: 6_000,
      },
    ]);
  });

  it('refuses, before any call, a persona whose provider never measures', async () => {
    const { program } = load(PROGRAM());
    const drafts = provider(
      'drafts',
      { value: 0.1, source: 'estimate' },
      { measures: false }
    );
    const { runtime } = runtimeFor(program, {
      drafts,
      seniors: provider('seniors', { value: 0.9, source: 'measured' }),
    });
    await expect(
      runtime.getPersona('Drafter')!.process(message('q'))
    ).rejects.toThrow(/never measures one/);
    expect(drafts.asked).toHaveLength(0);
  });

  it('answers a stream buffered, as one piece, so the whole answer is measured', async () => {
    const { program } = load(PROGRAM());
    const { runtime } = runtimeFor(program, {
      drafts: provider('drafts', { value: 0.3, source: 'measured' }),
      seniors: provider('seniors', { value: 0.9, source: 'measured' }),
    });
    const pieces = [];
    for await (const piece of runtime
      .getPersona('Drafter')!
      .processStream(message('q'))) {
      pieces.push(piece);
    }
    expect(pieces).toHaveLength(1);
    expect(pieces[0]!.response?.content).toBe('seniors answer');
  });

  it('decides the same on every run', async () => {
    const { program } = load(PROGRAM());
    const decide = async () => {
      const { runtime } = runtimeFor(program, {
        drafts: provider('drafts', { value: 0.59, source: 'measured' }),
        seniors: provider('seniors', { value: 0.9, source: 'measured' }),
      });
      const out: string[] = [];
      for (let i = 0; i < 50; i++) {
        out.push(
          (await runtime.getPersona('Drafter')!.process(message(`q${i}`)))
            .content
        );
      }
      return out;
    };
    expect(await decide()).toEqual(await decide());
  });
});

describe('calibration: table(…)', () => {
  const table: CalibrationTable = {
    format: 'pcl.table.v1',
    kind: 'calibration',
    subject: 'Drafter',
    providers: [
      {
        provider: 'drafts',
        steps: [
          { upToBp: 7_999, valueBp: 2_000 },
          { upToBp: 10_000, valueBp: 9_500 },
        ],
      },
    ],
    provenance: {
      observations: `sha256:${'0'.repeat(64)}`,
      kept: 0,
      skipped: 0,
      sources: ['run'],
      fitter: 'pcl.fit.v1',
      objective: 'calibration',
      minSamples: 1,
    },
    evidence: [],
  };
  const pinned = () => {
    const text = pinnedTableText(table);
    write('policies/drafter.json', text);
    return `  calibration: table("./policies/drafter.json", sha256: "${pinnedTableDigest(text)}")`;
  };

  it('reads a measurement through the table, as calibrated — and escalates on the calibrated value', async () => {
    const { program, errors } = load(PROGRAM('0.60', pinned()));
    expect(errors.map((e) => e.code)).toEqual([]);
    const { runtime, events } = runtimeFor(program, {
      // Measured 0.70: above 0.60 raw, 0.20 once calibrated.
      drafts: provider('drafts', { value: 0.7, source: 'measured' }),
      seniors: provider('seniors', { value: 0.9, source: 'measured' }),
    });
    const answer = await runtime.getPersona('Drafter')!.process(message('q'));
    expect(answer.content).toBe('seniors answer');
    expect(events.find((e) => e.type === 'persona:escalation')).toMatchObject({
      source: 'calibrated',
      valueBp: 2_000,
    });
  });

  it('never calibrates an estimate', async () => {
    const { program } = load(`
persona Drafter {
  intent: "draft"
  provider: drafts
${pinned()}
}
`);
    const { runtime } = runtimeFor(program, {
      drafts: provider('drafts', { value: 0.7, source: 'estimate' }),
    });
    const answer = await runtime.getPersona('Drafter')!.process(message('q'));
    expect(answer.confidence).toMatchObject({ source: 'estimate', value: 0.7 });
  });

  it('refuses a table calibrating a provider the persona does not run on (E_SEMANTIC_195)', () => {
    const text = pinnedTableText({
      ...table,
      providers: [{ ...table.providers[0]!, provider: 'other' }],
    });
    write('policies/x.json', text);
    const { errors } = load(`
persona Drafter {
  intent: "draft"
  provider: drafts
  calibration: table("./policies/x.json", sha256: "${pinnedTableDigest(text)}")
}
`);
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_195']);
  });
});

describe('in a document (ADR-006 D6)', () => {
  it.each([
    ['JSON', 'program.json'],
    ['YAML', 'program.yaml'],
  ])(
    'a %s program keeps the escalation, its threshold as written, and the pinned calibration',
    async (_label, file) => {
      const { generateJSON, generateYAML } = await import('../../src/codegen');
      const text = pinnedTableText({
        format: 'pcl.table.v1',
        kind: 'calibration',
        subject: 'Drafter',
        providers: [
          { provider: 'drafts', steps: [{ upToBp: 10_000, valueBp: 5_000 }] },
        ],
        provenance: {
          observations: `sha256:${'0'.repeat(64)}`,
          kept: 0,
          skipped: 0,
          sources: ['run'],
          fitter: 'pcl.fit.v1',
          objective: 'calibration',
          minSamples: 1,
        },
        evidence: [],
      });
      write('policies/d.json', text);
      const { program, errors } = load(
        PROGRAM(
          '0.60',
          `  calibration: table("./policies/d.json", sha256: "${pinnedTableDigest(text)}")`
        )
      );
      expect(errors).toEqual([]);
      const document = (file.endsWith('.json') ? generateJSON : generateYAML)(
        program
      );
      expect(document).toContain('0.60');
      const reread = loadProgramFile(write(file, document), document);
      expect(reread.files.flatMap((f) => f.errors)).toEqual([]);
      const { runtime } = runtimeFor(reread.program, {
        drafts: provider('drafts', { value: 0.9, source: 'measured' }),
        seniors: provider('seniors', { value: 0.9, source: 'measured' }),
      });
      // Measured 0.90, calibrated to 0.50: below 0.60, so it escalates.
      expect(
        (await runtime.getPersona('Drafter')!.process(message('q'))).content
      ).toBe('seniors answer');
    }
  );
});

describe('E_SEMANTIC_199 — what an escalation refuses', () => {
  const codes = (source: string) => {
    const parsed = parseAnalysed(source);
    if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
    expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
    const analysis = analyze(parsed.value.program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    return analysis.value.errors.map((e) => e.code);
  };
  const SENIOR = 'persona Senior { intent: "s" }\n';

  it('accepts the well-formed escalation', () => {
    expect(
      codes(
        `persona D { intent: "d"  on_low_confidence: escalate(Senior, below: 0.60) }\n${SENIOR}`
      )
    ).toEqual([]);
  });

  it.each([
    ['an action other than escalate', 'retry(Senior, below: 0.60)'],
    ['a threshold of 0', 'escalate(Senior, below: 0.0)'],
    ['a threshold of 1', 'escalate(Senior, below: 1.0)'],
    ['a threshold with three decimals', 'escalate(Senior, below: 0.600)'],
    ['a threshold without its leading zero', 'escalate(Senior, below: .6)'],
    ['an escalation to itself', 'escalate(D, below: 0.60)'],
    ['an escalation to no persona', 'escalate(Nobody, below: 0.60)'],
  ])('refuses %s', (_label, policy) => {
    const parsed = parseAnalysed(
      `persona D { intent: "d"  on_low_confidence: ${policy} }\n${SENIOR}`
    );
    if (!parsed.ok) throw new Error('parse');
    const errs = [
      ...parsed.value.errors,
      ...(analyze(parsed.value.program).ok
        ? (
            analyze(parsed.value.program) as {
              value: { errors: { code: string }[] };
            }
          ).value.errors
        : []),
    ].map((e) => e.code);
    expect(errs.length).toBeGreaterThan(0);
    expect(
      errs.every((c) => c === 'E_SEMANTIC_199' || c.startsWith('E_PARSE'))
    ).toBe(true);
  });

  it('refuses a target that escalates in turn: one step, never a chain', () => {
    expect(
      codes(
        'persona D { intent: "d"  on_low_confidence: escalate(Senior, below: 0.60) }\n' +
          'persona Senior { intent: "s"  on_low_confidence: escalate(D, below: 0.50) }\n'
      )
    ).toContain('E_SEMANTIC_199');
  });

  it('refuses a target that drops the origin’s contract', () => {
    expect(
      codes(
        'persona D { intent: "d"  verify { safe: "output.no-secrets" }  on_low_confidence: escalate(Senior, below: 0.60) }\n' +
          SENIOR
      )
    ).toContain('E_SEMANTIC_199');
  });

  it('refuses an origin that holds capabilities, and a target with rights the origin lacks', () => {
    const cap =
      'capability Deploy { input { a: String } output { b: String } }\n';
    expect(
      codes(
        `${cap}persona D { intent: "d"  capabilities: [Deploy]  on_low_confidence: escalate(Senior, below: 0.60) }\n${SENIOR}`
      )
    ).toContain('E_SEMANTIC_199');
    expect(
      codes(
        `${cap}persona D { intent: "d"  on_low_confidence: escalate(Senior, below: 0.60) }\npersona Senior { intent: "s"  capabilities: [Deploy] }\n`
      )
    ).toContain('E_SEMANTIC_199');
  });
});

describe('the calibration loop under a client that names itself', () => {
  // A host registers a client under the name its `.pcl` writes; the client
  // stamps its own label. The table is keyed by the declared name, so the
  // loop — observe, `pcl fit`, pin, serve — must never see the label.
  const labelled = (label: string, value: number) => {
    const client = provider(label, { value, source: 'measured' });
    return client;
  };

  it('observes under the declared name, fits a table the load accepts, and serves it', async () => {
    const DRAFTER = (calibration = '') =>
      `persona Drafter {\n  intent: "draft"\n  provider: drafts\n${calibration}\n}\n`;

    // 1. A run records raw measurements, under the declared name.
    const first = load(DRAFTER());
    expect(first.errors.map((e) => e.code)).toEqual([]);
    const lines: string[] = [];
    const recorder = new ObservationRecorder({ write: (l) => lines.push(l) });
    const { runtime } = runtimeFor(first.program, {
      drafts: labelled('vendor-client', 0.7),
    });
    runtime.on(recorder.record);
    for (let i = 0; i < 5; i++) {
      await runtime.getPersona('Drafter')!.process(message(`q${i}`));
    }
    expect(new Set(lines.map((l) => JSON.parse(l).provider))).toEqual(
      new Set(['drafts'])
    );

    // 2. `pcl fit` turns them into a table.
    const fitted = fitCalibration({
      read: readObservations(lines.join(''), {
        kind: 'confidence',
        subject: 'Drafter',
      }),
      subject: 'Drafter',
      minSamples: 5,
    });
    expect(fitted.table.providers.map((p) => p.provider)).toEqual(['drafts']);

    // 3. The pinned table loads, and the next run serves through it.
    const text = pinnedTableText(fitted.table);
    write('policies/fitted.json', text);
    const second = load(
      DRAFTER(
        `  calibration: table("./policies/fitted.json", sha256: "${pinnedTableDigest(text)}")`
      )
    );
    expect(second.errors.map((e) => e.code)).toEqual([]);
    const served = runtimeFor(second.program, {
      drafts: labelled('vendor-client', 0.7),
    });
    const servedLines: string[] = [];
    served.runtime.on(
      new ObservationRecorder({ write: (l) => servedLines.push(l) }).record
    );
    const answer = await served.runtime
      .getPersona('Drafter')!
      .process(message('q'));
    expect(answer.confidence?.source).toBe('calibrated');
    // Still the raw measurement, never the calibrated value.
    expect(JSON.parse(servedLines[0]!)).toMatchObject({
      provider: 'drafts',
      confidenceBp: 7_000,
    });
  });
});

describe('the calibration key on every path an answer takes', () => {
  /** A client labelled `label`, measuring 0.70, buffered and streamed. */
  function streamingClient(label: string): AIProvider {
    const client = new MockProvider();
    Object.defineProperty(client, 'name', { value: label });
    Object.defineProperty(client, 'capabilities', {
      value: {
        ...client.capabilities,
        streaming: true,
        confidence: { measured: 'mean token probability', estimate: null },
      },
    });
    const confidence = {
      value: 0.7,
      source: 'measured' as const,
      basis: 'test',
      provider: label,
    };
    vi.spyOn(client, 'streamResponse').mockImplementation(async function* () {
      yield { content: 'streamed', done: false };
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

  it('calibrates a streamed answer by the declared name, not the client’s label', async () => {
    const table: CalibrationTable = {
      format: 'pcl.table.v1',
      kind: 'calibration',
      subject: 'Drafter',
      providers: [
        { provider: 'drafts', steps: [{ upToBp: 10_000, valueBp: 2_000 }] },
      ],
      provenance: {
        observations: `sha256:${'0'.repeat(64)}`,
        kept: 0,
        skipped: 0,
        sources: ['run'],
        fitter: 'pcl.fit.v1',
        objective: 'calibration',
        minSamples: 1,
      },
      evidence: [],
    };
    const text = pinnedTableText(table);
    write('policies/streamed.json', text);
    const { program, errors } = load(
      `persona Drafter {\n  intent: "draft"\n  provider: drafts\n  calibration: table("./policies/streamed.json", sha256: "${pinnedTableDigest(text)}")\n}\n`
    );
    expect(errors.map((e) => e.code)).toEqual([]);
    const { runtime } = runtimeFor(program, {
      drafts: streamingClient('vendor-client'),
    });
    const lines: string[] = [];
    runtime.on(new ObservationRecorder({ write: (l) => lines.push(l) }).record);
    let final: { confidence: unknown } | undefined;
    for await (const piece of runtime
      .getPersona('Drafter')!
      .processStream(message('q'))) {
      if (piece.response !== undefined) final = piece.response;
    }
    expect(final?.confidence).toMatchObject({
      source: 'calibrated',
      value: 0.2,
      measured: 0.7,
    });
    // A streamed call is observed as a buffered one: declared name, raw value.
    expect(lines.map((l) => JSON.parse(l))).toEqual([
      expect.objectContaining({
        kind: 'confidence',
        provider: 'drafts',
        confidenceBp: 7_000,
      }),
    ]);
  });
});
