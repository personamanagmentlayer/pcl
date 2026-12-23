/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `pcl run` records the runtime's metrics and traces
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Only `pcl serve http` subscribed `recordRuntimeMetrics` and `traceWorkflows`
 * to its runtime; a `pcl run` produced no span and moved no `pcl_*`
 * instrument whatever the registered providers. These run the command
 * in-process against the real OpenTelemetry SDKs registered globally — what
 * `initTelemetry` does — and read back what an exporter would receive.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { metrics, trace } from '@opentelemetry/api';
import {
  MeterProvider,
  MetricReader,
  type ResourceMetrics,
} from '@opentelemetry/sdk-metrics';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { RUN_EXIT, runCommand } from '../../../src/cli/commands/run';
import { isColorEnabled, setColorEnabled } from '../../../src/cli/utils/colors';
import { ScriptedProvider } from '../../../src/eval/scripted-provider';

const SOURCE = `persona A { intent: "Answer first" }
persona B { intent: "Answer second" }
persona Writer { intent: "Write it up" }
team Panel {
  members: [A, B]
  merge: append
}
workflow Report {
  input: String
  steps: Panel -> Writer
}
`;

class TestReader extends MetricReader {
  protected override onShutdown(): Promise<void> {
    return Promise.resolve();
  }
  protected override onForceFlush(): Promise<void> {
    return Promise.resolve();
  }
}

/** Every data point of `name`, keyed by its attributes. */
function pointsOf(
  resourceMetrics: ResourceMetrics,
  name: string
): Record<string, number> {
  const points: Record<string, number> = {};
  for (const scope of resourceMetrics.scopeMetrics) {
    for (const metric of scope.metrics) {
      if (metric.descriptor.name !== name) continue;
      for (const point of metric.dataPoints) {
        const value = point.value as number | { count: number };
        points[JSON.stringify(point.attributes)] =
          typeof value === 'number' ? value : value.count;
      }
    }
  }
  return points;
}

describe('pcl run telemetry', () => {
  let dir: string;
  let colorsWereEnabled: boolean;
  let exporter: InMemorySpanExporter;
  let tracerProvider: BasicTracerProvider;
  let reader: TestReader;
  let meterProvider: MeterProvider;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pcl-run-telemetry-'));
    colorsWereEnabled = isColorEnabled();
    setColorEnabled(false);
    exporter = new InMemorySpanExporter();
    tracerProvider = new BasicTracerProvider({
      spanProcessors: [new SimpleSpanProcessor(exporter)],
    });
    trace.setGlobalTracerProvider(tracerProvider);
    reader = new TestReader();
    meterProvider = new MeterProvider({ readers: [reader] });
    metrics.setGlobalMeterProvider(meterProvider);
  });

  afterEach(async () => {
    trace.disable();
    metrics.disable();
    await tracerProvider.shutdown();
    await meterProvider.shutdown();
    setColorEnabled(colorsWereEnabled);
    rmSync(dir, { recursive: true, force: true });
  });

  const run = async (): Promise<number> => {
    const path = join(dir, 'report.pcl');
    writeFileSync(path, SOURCE);
    const provider = new ScriptedProvider({
      script: {
        A: [{ content: 'first view' }],
        B: [{ content: 'second view' }],
        Writer: [{ content: 'the report' }],
      },
    });
    return runCommand(
      path,
      { input: 'quarterly figures', quiet: true },
      {
        env: { ANTHROPIC_API_KEY: 'test-key' },
        cwd: dir,
        createProvider: () => provider,
        signal: new AbortController().signal,
        stdout: () => undefined,
        stderr: () => undefined,
      }
    );
  };

  it('emits the run, its steps, and one span per team member', async () => {
    expect(await run()).toBe(RUN_EXIT.OK);

    const spans = exporter.getFinishedSpans();
    const byName = (name: string) => spans.filter((s) => s.name === name);
    const [workflow] = byName('invoke_workflow Report');
    expect(workflow).toBeDefined();
    const id = (span: (typeof spans)[number]) => span.spanContext().spanId;
    const parentOf = (span: (typeof spans)[number]) =>
      span.parentSpanContext?.spanId;

    const [team] = byName('pcl.team Panel');
    const [writer] = byName('invoke_agent Writer');
    expect(parentOf(team!)).toBe(id(workflow!));
    expect(parentOf(writer!)).toBe(id(workflow!));

    const members = spans.filter((s) => parentOf(s) === id(team!));
    expect(members.map((s) => s.name).sort()).toEqual([
      'invoke_agent A',
      'invoke_agent B',
    ]);
    for (const member of members) {
      expect(member.attributes['gen_ai.provider.name']).toBe('scripted');
    }
    // No content without captureContent.
    const serialized = JSON.stringify(spans.map((s) => s.attributes));
    expect(serialized).not.toContain('quarterly figures');
    expect(serialized).not.toContain('the report');
  });

  it('moves the pcl_* instruments', async () => {
    expect(await run()).toBe(RUN_EXIT.OK);

    const { resourceMetrics } = await reader.collect();
    expect(pointsOf(resourceMetrics, 'pcl_workflow_executions_total')).toEqual({
      [JSON.stringify({ workflow_name: 'Report', status: 'completed' })]: 1,
    });
    expect(
      pointsOf(resourceMetrics, 'pcl_team_merges_total')[
        JSON.stringify({ team_id: 'Panel', merge_mode: 'append' })
      ]
    ).toBe(1);
    const requests = pointsOf(resourceMetrics, 'pcl_provider_requests_total');
    expect(Object.values(requests).reduce((a, b) => a + b, 0)).toBe(3);
    // The run is over: nothing is left counted as active.
    expect(
      Object.values(pointsOf(resourceMetrics, 'pcl_active_workflows')).every(
        (value) => value === 0
      )
    ).toBe(true);
  });
});
