/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Observability Tests: tracing against the real OpenTelemetry SDK
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `workflow-tracing.test.ts` drives the adapter with a recording tracer written
 * to the API surface, which proves the adapter calls the API correctly but not
 * that the SDK accepts what it produces. This suite runs the same adapter
 * against `BasicTracerProvider` with an in-memory exporter and reads the spans
 * back as an exporter would receive them: parent/child links resolved through
 * real span contexts, timestamps, status codes and attribute values as
 * serialized.
 *
 * Closes the verification gap recorded as roadmap item 2.2.
 */

import { trace } from '@opentelemetry/api';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
  type ReadableSpan,
} from '@opentelemetry/sdk-trace-base';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { traceWorkflows } from '../../src/observability/workflow-tracing';
import { createRuntime, VerifierRegistry } from '../../src/runtime';
import { parseAnalysed } from '../helpers/analysed';

const SOURCE = `
persona Developer { intent: "Write code" }
persona Reviewer { intent: "Review code" }
workflow W {
  gates { tests: "repo.test" }
  steps: Developer -> gate(tests) -> Reviewer
}`;

const SECRET = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123';
const INPUT = 'confidential input jane@example.org';

async function runExported(options: { captureContent?: boolean } = {}) {
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({
    spanProcessors: [new SimpleSpanProcessor(exporter)],
  });
  const tracer = provider.getTracer('pcl-runtime-test');

  const parsed = parseAnalysed(SOURCE);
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
        Developer: [{ content: `secret patch ${SECRET}` }],
        Reviewer: [{ content: 'approved' }],
      },
    })
  );
  runtime.load(parsed.value.program);

  const stop = traceWorkflows(runtime, { tracer, ...options });
  const result = await runtime.runWorkflow('W', INPUT);
  stop();

  await provider.forceFlush();
  const spans = exporter.getFinishedSpans();
  await provider.shutdown();

  return { result, spans };
}

const byName = (spans: readonly ReadableSpan[], name: string) => {
  const found = spans.find((s) => s.name === name);
  if (!found)
    throw new Error(
      `no span named "${name}" in ${spans.map((s) => s.name).join(', ')}`
    );
  return found;
};

describe('traceWorkflows against the OpenTelemetry SDK', () => {
  it('exports every span the run produced', async () => {
    const { result, spans } = await runExported();

    expect(result.ok).toBe(true);
    expect(spans.map((s) => s.name).sort()).toEqual(
      [
        'invoke_agent Developer',
        'invoke_agent Reviewer',
        'invoke_workflow W',
        'pcl.gate tests',
      ].sort()
    );
  });

  it('links each step to the run through a real span context', async () => {
    const { spans } = await runExported();
    const run = byName(spans, 'invoke_workflow W');
    const runId = run.spanContext().spanId;

    for (const name of [
      'invoke_agent Developer',
      'pcl.gate tests',
      'invoke_agent Reviewer',
    ]) {
      const step = byName(spans, name);
      expect(step.parentSpanContext?.spanId).toBe(runId);
      expect(step.spanContext().traceId).toBe(run.spanContext().traceId);
    }
  });

  it('ends every span, the run last', async () => {
    const { spans } = await runExported();
    const run = byName(spans, 'invoke_workflow W');

    for (const span of spans) {
      expect(span.ended).toBe(true);
      expect(span.duration[0]).toBeGreaterThanOrEqual(0);
    }
    // The exporter receives spans in the order they end.
    expect(spans.at(-1)!.name).toBe('invoke_workflow W');
    expect(run.status.code).toBe(1); // OK
  });

  it('carries the gen_ai attributes the SDK will serialize', async () => {
    const { spans } = await runExported();
    const developer = byName(spans, 'invoke_agent Developer');

    expect(developer.attributes['gen_ai.operation.name']).toBe('invoke_agent');
    expect(developer.attributes['gen_ai.agent.name']).toBe('Developer');
    expect(developer.attributes['pcl.step.type']).toBe('persona');
    expect(typeof developer.attributes['gen_ai.usage.input_tokens']).toBe(
      'number'
    );
    expect(
      typeof developer.attributes['gen_ai.usage.cache_read.input_tokens']
    ).toBe('number');
  });

  it('records the gate outcome as a span event', async () => {
    const { spans } = await runExported();
    const gate = byName(spans, 'pcl.gate tests');

    expect(gate.events.length).toBeGreaterThan(0);
    expect(gate.events.some((e) => e.name.includes('gate'))).toBe(true);
  });

  it('exports no prompt, response or input by default', async () => {
    const { spans } = await runExported();

    const serialized = JSON.stringify(
      spans.map((s) => ({ attributes: s.attributes, events: s.events }))
    );
    expect(serialized).not.toContain(SECRET);
    expect(serialized).not.toContain('jane@example.org');
    expect(serialized).not.toContain('confidential input');
    expect(serialized).not.toContain('approved');
  });

  it('redacts the content it does capture when asked for it', async () => {
    const { spans } = await runExported({ captureContent: true });

    const serialized = JSON.stringify(spans.map((s) => s.attributes));
    expect(serialized).toContain('pcl.workflow.input');
    expect(serialized).not.toContain(SECRET);
    expect(serialized).not.toContain('jane@example.org');
  });

  it('does not touch the global tracer provider', async () => {
    const before = trace.getTracerProvider();
    await runExported();
    expect(trace.getTracerProvider()).toBe(before);
  });
});
