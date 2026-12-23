/**
 * Workflow tracing: runtime events → OpenTelemetry spans, without content by
 * default.
 */

import {
  type Attributes,
  type Context,
  ROOT_CONTEXT,
  type Span,
  type SpanContext,
  type SpanOptions,
  type SpanStatus,
  trace,
  type Tracer,
} from '@opentelemetry/api';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { traceWorkflows } from '../../src/observability/workflow-tracing';
import { createRuntime, VerifierRegistry } from '../../src/runtime';
import { parseAnalysed } from '../helpers/analysed';

interface RecordedSpan {
  name: string;
  attributes: Attributes;
  events: { name: string; attributes?: Attributes }[];
  status?: SpanStatus;
  parent?: string;
  ended: boolean;
  id: string;
}

function recordingTracer() {
  const spans: RecordedSpan[] = [];
  let counter = 0;

  const tracer: Tracer = {
    startSpan(name: string, options: SpanOptions = {}, ctx?: Context): Span {
      const parentSpan = ctx ? trace.getSpan(ctx) : undefined;
      const record: RecordedSpan = {
        name,
        attributes: { ...(options.attributes ?? {}) },
        events: [],
        ended: false,
        id: `span-${++counter}`,
        parent: parentSpan?.spanContext().spanId,
      };
      spans.push(record);
      const spanContext: SpanContext = {
        traceId: '0'.repeat(32),
        spanId: record.id,
        traceFlags: 1,
      };
      const span: Span = {
        spanContext: () => spanContext,
        setAttribute: (key, value) => {
          record.attributes[key] = value;
          return span;
        },
        setAttributes: (attributes) => {
          Object.assign(record.attributes, attributes);
          return span;
        },
        addEvent: (eventName, attributes) => {
          record.events.push({
            name: eventName,
            attributes: attributes as Attributes,
          });
          return span;
        },
        addLink: () => span,
        addLinks: () => span,
        setStatus: (status) => {
          record.status = status;
          return span;
        },
        updateName: () => span,
        end: () => {
          record.ended = true;
        },
        isRecording: () => true,
        recordException: () => undefined,
      };
      return span;
    },
    startActiveSpan: (() => {
      throw new Error('not used');
    }) as Tracer['startActiveSpan'],
  };

  return { tracer, spans };
}

async function runTraced(captureContent = false) {
  const parsed = parseAnalysed(`
persona Developer { intent: "Write code" }
persona Reviewer { intent: "Review code" }
workflow W {
  gates { tests: "repo.test" }
  steps: Developer -> gate(tests) -> Reviewer
}`);
  if (!parsed.ok) throw new Error('parse failed');

  const verifiers = new VerifierRegistry([
    {
      id: 'repo.test',
      run: async () => ({ status: 'pass', evidence: { ok: true } }),
    },
  ]);
  const runtime = createRuntime({ verifiers });
  runtime.setDefaultProvider(
    new ScriptedProvider({
      script: {
        Developer: [
          {
            content: 'secret patch sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123',
          },
        ],
        Reviewer: [{ content: 'approved' }],
      },
    })
  );
  runtime.load(parsed.value.program);

  const { tracer, spans } = recordingTracer();
  const stop = traceWorkflows(runtime, { tracer, captureContent });
  const result = await runtime.runWorkflow(
    'W',
    'confidential input jane@example.org'
  );
  stop();
  return { result, spans };
}

describe('traceWorkflows', () => {
  it('creates a run span with one child span per step', async () => {
    const { result, spans } = await runTraced();
    expect(result.ok).toBe(true);

    const [run, ...steps] = spans;
    expect(run.name).toBe('invoke_workflow W');
    expect(steps.map((s) => s.name)).toEqual([
      'invoke_agent Developer',
      'pcl.gate tests',
      'invoke_agent Reviewer',
    ]);
    expect(steps.every((s) => s.parent === run.id)).toBe(true);
    expect(spans.every((s) => s.ended)).toBe(true);
    expect(run.status?.code).toBe(1); // OK
  });

  it('attaches model usage and gate results to the step spans', async () => {
    const { spans } = await runTraced();
    const developer = spans.find((s) => s.name === 'invoke_agent Developer')!;
    expect(developer.attributes['gen_ai.agent.name']).toBe('Developer');
    expect(developer.attributes['gen_ai.usage.input_tokens']).toBeGreaterThan(
      0
    );
    expect(developer.attributes['gen_ai.usage.output_tokens']).toBeGreaterThan(
      0
    );
    expect(developer.attributes['gen_ai.provider.name']).toBe('scripted');

    const gate = spans.find((s) => s.name === 'pcl.gate tests')!;
    expect(gate.events).toEqual([
      expect.objectContaining({
        name: 'pcl.gate.result',
        attributes: expect.objectContaining({
          'pcl.gate.status': 'pass',
          'pcl.gate.evidence_sha256': expect.stringMatching(/^[a-f0-9]{64}$/),
        }),
      }),
    ]);
  });

  it('captures no content by default', async () => {
    const { spans } = await runTraced(false);
    const serialized = JSON.stringify(spans);
    expect(serialized).not.toContain('confidential');
    expect(serialized).not.toContain('secret patch');
    expect(serialized).not.toContain('approved');
  });

  it('redacts captured content when enabled', async () => {
    const { spans } = await runTraced(true);
    const serialized = JSON.stringify(spans);
    expect(serialized).toContain('confidential input');
    expect(serialized).toContain('[REDACTED:email]');
    expect(serialized).toContain('[REDACTED:api-key]');
    expect(serialized).not.toContain('jane@example.org');
    expect(serialized).not.toContain('sk-ant-api03');
  });

  it('marks failed runs with the error type only', async () => {
    const parsed = parseAnalysed(
      `persona Developer { intent: "x" }\nworkflow W {\n  steps: Developer\n}`
    );
    if (!parsed.ok) throw new Error('parse failed');
    const runtime = createRuntime();
    runtime.setDefaultProvider(
      new ScriptedProvider({
        script: { Developer: [{ error: 'boom with private details' }] },
      })
    );
    runtime.load(parsed.value.program);

    const { tracer, spans } = recordingTracer();
    traceWorkflows(runtime, { tracer });
    await runtime.runWorkflow('W', 'x');

    const run = spans[0];
    expect(run.status).toEqual({ code: 2, message: 'PROVIDER_INVOCATION' });
    expect(run.attributes['error.type']).toBe('PROVIDER_INVOCATION');
    expect(JSON.stringify(spans)).not.toContain('private details');
  });

  describe('calls that are not a persona step of their own', () => {
    const load = (source: string, script: Record<string, unknown[]>) => {
      const parsed = parseAnalysed(source);
      if (!parsed.ok || parsed.value.errors.length > 0) {
        throw new Error('parse failed');
      }
      const runtime = createRuntime();
      runtime.setDefaultProvider(
        new ScriptedProvider({ script: script as never })
      );
      runtime.load(parsed.value.program);
      const { tracer, spans } = recordingTracer();
      const stop = traceWorkflows(runtime, { tracer });
      return { runtime, spans, stop };
    };

    const TEAM = `
persona A { intent: "a" }
persona B { intent: "b" }
team Panel {
  members: [A, B]
  merge: append
}`;

    it('gives each team member of a team step its own span under the step', async () => {
      const { runtime, spans, stop } = load(
        `${TEAM}\nworkflow W {\n  steps: Panel\n}`,
        { A: [{ content: 'one' }], B: [{ content: 'two' }] }
      );
      const result = await runtime.runWorkflow('W', 'q');
      stop();
      expect(result.ok).toBe(true);

      const step = spans.find((s) => s.name === 'pcl.team Panel')!;
      const members = spans.filter((s) => s.parent === step.id);
      expect(members.map((s) => s.name).sort()).toEqual([
        'invoke_agent A',
        'invoke_agent B',
      ]);
      for (const member of members) {
        expect(member.ended).toBe(true);
        expect(member.attributes['gen_ai.provider.name']).toBe('scripted');
        expect(member.attributes['gen_ai.usage.input_tokens']).toBeGreaterThan(
          0
        );
      }
      // The step totals the usage; who answered is on each member's span.
      const total = members.reduce(
        (sum, s) => sum + Number(s.attributes['gen_ai.usage.input_tokens']),
        0
      );
      expect(step.attributes['gen_ai.usage.input_tokens']).toBe(total);
      expect(step.attributes['gen_ai.provider.name']).toBeUndefined();
      // Exactly one span for the team: the step's.
      expect(spans.filter((s) => s.name === 'pcl.team Panel')).toHaveLength(1);
    });

    it('traces a persona sent to outside any workflow', async () => {
      const { runtime, spans, stop } = load('persona Solo { intent: "s" }', {
        Solo: [{ content: 'answer' }],
      });
      runtime.activate('Solo');
      expect((await runtime.send('Solo', 'question')).ok).toBe(true);
      stop();

      expect(spans.map((s) => s.name)).toEqual(['invoke_agent Solo']);
      const [agent] = spans;
      expect(agent!.parent).toBeUndefined();
      expect(agent!.ended).toBe(true);
      expect(agent!.status?.code).toBe(1);
      expect(agent!.attributes['gen_ai.agent.name']).toBe('Solo');
      expect(JSON.stringify(spans)).not.toContain('answer');
    });

    it('traces a team called outside any workflow, and each member', async () => {
      const { runtime, spans, stop } = load(TEAM, {
        A: [{ content: 'one' }],
        B: [{ content: 'two' }],
      });
      runtime.activate('A');
      runtime.activate('B');
      expect((await runtime.sendToTeam('Panel', 'q')).ok).toBe(true);
      stop();

      const team = spans.find((s) => s.name === 'pcl.team Panel')!;
      expect(team.attributes).toMatchObject({
        'pcl.team.name': 'Panel',
        'pcl.team.merge_mode': 'append',
        'pcl.team.responses': 2,
      });
      expect(team.ended).toBe(true);
      expect(
        spans
          .filter((s) => s.name.startsWith('invoke_agent'))
          .map((s) => s.name)
          .sort()
      ).toEqual(['invoke_agent A', 'invoke_agent B']);
    });
  });

  it('ends open spans when tracing stops', () => {
    const { tracer, spans } = recordingTracer();
    let handler: ((event: never) => void) | undefined;
    const stop = traceWorkflows(
      { on: (h) => ((handler = h as never), () => undefined) },
      { tracer }
    );
    handler!({
      type: 'workflow:started',
      workflow: {
        id: 'run-1',
        name: 'W',
        startTime: new Date(),
        status: 'running',
      },
    } as never);
    stop();
    expect(spans[0].ended).toBe(true);
    expect(spans[0].status?.code).toBe(2);
    void ROOT_CONTEXT;
  });
});
