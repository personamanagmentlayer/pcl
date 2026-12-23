/**
 * The runtime emits the single RuntimeEvent union consumed by the event
 * system: team lifecycle events, error isolation for synchronous and
 * asynchronous handlers, and loggers wired to a real run.
 */

import { ScriptedProvider } from '../../../src/eval/scripted-provider';
import { createRuntime, type RuntimeEvent } from '../../../src/runtime';
import { createStructuredLogger } from '../../../src/runtime/events/handlers/structured-logger';
import { dispatchRuntimeEvent } from '../../../src/runtime/events/dispatch';
import { parseAnalysed } from '../../helpers/analysed';

const SOURCE = `
persona Writer { intent: "Write" }
persona Critic { intent: "Critique" }
team Review {
  members: [Writer, Critic]
}
workflow Draft {
  steps: Writer -> Critic
}
`;

function load(runtime = createRuntime()) {
  const parsed = parseAnalysed(SOURCE);
  if (!parsed.ok) throw new Error('parse failed');
  expect(parsed.value.errors).toEqual([]);
  runtime.load(parsed.value.program);
  return runtime;
}

describe('runtime events', () => {
  afterEach(() => vi.restoreAllMocks());

  it('emits team:formed when a team is loaded and team:disbanded on reset', () => {
    const runtime = createRuntime();
    const types: string[] = [];
    runtime.on((event) => {
      if (event.type.startsWith('team:')) types.push(`${event.type}`);
    });

    load(runtime);
    expect(types).toEqual(['team:formed']);

    runtime.reset();
    expect(types).toEqual(['team:formed', 'team:disbanded']);
  });

  it('reports a throwing handler as an error event without breaking the run', async () => {
    const runtime = load();
    runtime.setDefaultProvider(
      new ScriptedProvider({
        script: { Writer: [{ content: 'draft' }], Critic: [{ content: 'ok' }] },
      })
    );
    const errors: RuntimeEvent[] = [];
    runtime.on((event) => {
      if (event.type === 'workflow:started') throw new Error('observer bug');
    });
    runtime.on((event) => {
      if (event.type === 'error') errors.push(event);
    });

    const result = await runtime.runWorkflow('Draft', 'task');

    expect(result.ok).toBe(true);
    expect(errors).toEqual([
      expect.objectContaining({ context: { event: 'workflow:started' } }),
    ]);
  });

  it('reports a rejected asynchronous handler instead of an unhandled rejection', async () => {
    const runtime = load();
    runtime.setDefaultProvider(
      new ScriptedProvider({
        script: { Writer: [{ content: 'draft' }], Critic: [{ content: 'ok' }] },
      })
    );
    const errors: RuntimeEvent[] = [];
    runtime.on(async (event) => {
      if (event.type === 'workflow:completed') throw new Error('sink down');
    });
    runtime.on((event) => {
      if (event.type === 'error') errors.push(event);
    });

    const result = await runtime.runWorkflow('Draft', 'task');
    await new Promise((resolve) => setImmediate(resolve));

    expect(result.ok).toBe(true);
    expect(errors).toHaveLength(1);
    expect(
      (errors[0] as Extract<RuntimeEvent, { type: 'error' }>).error.message
    ).toBe('sink down');
  });

  it('does not loop when an error handler fails', () => {
    const runtime = createRuntime();
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    let calls = 0;
    runtime.on((event) => {
      calls++;
      throw new Error(`fails on ${event.type}`);
    });

    load(runtime);

    // team:formed fails, then the resulting error event fails once more
    expect(calls).toBe(2);
    expect(consoleError).toHaveBeenCalledTimes(1);
  });

  it('logs a real run with content-free structured entries', async () => {
    const runtime = load();
    runtime.setDefaultProvider(
      new ScriptedProvider({
        script: {
          Writer: [{ content: 'draft with jane@example.org' }],
          Critic: [{ content: 'approved' }],
        },
      })
    );
    const entries: Array<{
      event: string;
      level: string;
      data: Record<string, unknown>;
    }> = [];
    runtime.on(
      createStructuredLogger({ output: (entry) => entries.push(entry) })
    );

    await runtime.runWorkflow('Draft', 'confidential task');

    expect(entries.map((entry) => entry.event)).toEqual(
      expect.arrayContaining([
        'workflow:started',
        'workflow:step',
        'persona:message',
        'persona:response',
        'workflow:completed',
      ])
    );
    const serialized = JSON.stringify(entries);
    expect(serialized).not.toContain('confidential task');
    expect(serialized).not.toContain('jane@example.org');
    expect(serialized).not.toContain('approved');
    expect(
      entries.find((entry) => entry.event === 'persona:response')?.data
    ).toMatchObject({
      persona: 'Writer',
      runId: expect.stringMatching(/^run-/),
    });
  });
});

describe('dispatchRuntimeEvent', () => {
  it('delivers to every handler even when one fails', async () => {
    const received: string[] = [];
    const onError = vi.fn();
    const event: RuntimeEvent = { type: 'error', error: new Error('x') };

    dispatchRuntimeEvent(
      [
        () => {
          throw new Error('sync');
        },
        async () => {
          throw new Error('async');
        },
        (e) => {
          received.push(e.type);
        },
      ],
      event,
      onError
    );
    await new Promise((resolve) => setImmediate(resolve));

    expect(received).toEqual(['error']);
    expect(
      onError.mock.calls.map(([error]) => (error as Error).message)
    ).toEqual(['sync', 'async']);
    expect(onError.mock.calls.every(([, failed]) => failed === event)).toBe(
      true
    );
  });
});
