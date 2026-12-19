/**
 * `explain` and `security audit` name where each message goes before the
 * model (ADR-066 D6, N18): the source, its bounds, the cost, and that in a
 * chain team the query is the previous member's answer — a data flow an
 * operator must see without reading the file.
 */

import { parseCommand } from '../../src/commands';
import { parse } from '../../src/parser';
import { createRuntime } from '../../src/runtime';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { recordRuntimeMetrics } from '../../src/observability/runtime-metrics';
import type { MetricsCollector } from '../../src/observability/metrics';

const SOURCE = `capability searchDocs {
  input { query: String, limit: Int }
  output { passages: Array<{ text: String, source?: String }> }
}
persona Support {
  intent: "Answer from the docs"
  retrieval { source: searchDocs  limit: 4  timeout: 3s }
}
persona Plain { intent: "x" }`;

function runtimeWith(
  handler: () => Promise<unknown> = async () => ({ passages: [] })
) {
  const parsed = parse(SOURCE);
  if (!parsed.ok) throw new Error('parse');
  const runtime = createRuntime({
    capabilities: new Map([['searchDocs', handler]]),
  });
  runtime.setDefaultProvider(
    new ScriptedProvider({ script: { Support: [{ content: 'a' }] } })
  );
  runtime.load(parsed.value.program);
  return runtime;
}

async function run(runtime: ReturnType<typeof runtimeWith>, line: string) {
  const command = parseCommand(line);
  if (!command.ok) throw new Error('command');
  return runtime.execute(command.value);
}

describe('explain states the retrieval', () => {
  it('source, bounds, data flow, placement and cost', async () => {
    const result = await run(runtimeWith(), '/persona explain Support');
    expect(result.ok).toBe(true);
    expect(result.summary).toContain(
      'retrieval:   searchDocs before each message — at most 4 passage(s), timeout 3s — applied'
    );
    expect(result.summary).toContain(
      "the text of every message this persona receives is sent to searchDocs; in a chain team, that text is the previous member's answer"
    );
    expect(result.summary).toContain(
      'never the system prompt, never remembered'
    );
    expect(result.summary).toContain(
      '1 retrieval + at most 2 model call(s) per message; a failed retrieval refuses the message, never retried'
    );
  });

  it('says nothing for a persona that declares none', async () => {
    const result = await run(runtimeWith(), '/persona explain Plain');
    expect(result.summary).not.toContain('retrieval:');
  });
});

describe('security audit names the data flow', () => {
  it('lists every retrieving persona and its source', async () => {
    const result = await run(runtimeWith(), '/persona security audit');
    expect(result.summary).toContain(
      ', sends every message to searchDocs before answering'
    );
    expect(result.summary).toContain(
      '1 persona(s) retrieve before each message: Support → searchDocs.'
    );
    expect(result.data).toMatchObject({ retrieving: ['Support'] });
  });
});

describe('a failed retrieval is a metric to alert on (A09)', () => {
  it('counts by persona and outcome, and never a served one', async () => {
    const recorded: [string, string][] = [];
    // Every other instrument is a no-op: only this one is under test.
    const collector = new Proxy(
      {
        recordRetrievalFailure: (persona: string, outcome: string) => {
          recorded.push([persona, outcome]);
        },
      },
      {
        get: (target, key) =>
          key in target
            ? target[key as keyof typeof target]
            : () => undefined,
      }
    ) as unknown as MetricsCollector;
    const runtime = runtimeWith(async () => {
      throw new Error('down');
    });
    const stop = recordRuntimeMetrics(runtime, collector);
    try {
      runtime.activate('Support');
      const sent = await runtime.send('Support', 'q');
      expect(sent.ok).toBe(false);
      expect(recorded).toEqual([['Support', 'failed']]);
    } finally {
      stop();
    }
  });
});
