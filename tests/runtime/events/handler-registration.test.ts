/**
 * A subscription refuses, at the call, a handler that is not a function.
 *
 * From plain JavaScript `runtime.on('workflow:step', fn)` used to store the
 * string as the handler: every later event then failed into the error path,
 * and where observation errors are swallowed (scheduler, cost tracker) the
 * subscription was silently dead.
 */

import { ScriptedProvider } from '../../../src/eval/scripted-provider';
import { createRuntime, type RuntimeEvent } from '../../../src/runtime';
import { createEventEmitter } from '../../../src/runtime/events/emitter';
import { CostTrackerRegistry } from '../../../src/runtime/providers/cost-tracker';
import { TaskScheduler } from '../../../src/runtime/scheduler';
import { WorkflowExecutor } from '../../../src/runtime/workflow/executor';
import { WorkflowConfigurationError } from '../../../src/runtime/workflow/errors';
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

function loaded() {
  const runtime = createRuntime();
  const parsed = parseAnalysed(SOURCE);
  if (!parsed.ok) throw new Error('parse failed');
  expect(parsed.value.errors).toEqual([]);
  runtime.load(parsed.value.program);
  return runtime;
}

// What a caller without TypeScript can pass.
const untyped = (value: unknown) => value as never;

describe('handler registration', () => {
  it('refuses runtime.on with an event name, synchronously and by name', () => {
    const runtime = createRuntime();
    const subscribe = () =>
      (runtime.on as (...args: unknown[]) => unknown)(
        'workflow:step',
        'not-a-function'
      );

    expect(subscribe).toThrow(WorkflowConfigurationError);
    expect(subscribe).toThrow(
      'runtime.on() takes a handler function as its only argument; received the string "workflow:step". ' +
        'To receive one event type, test event.type inside the handler, or use createEventEmitter().onType(type, handler).'
    );
  });

  it('refuses the event-name form even when a real function follows it', () => {
    const runtime = createRuntime();
    expect(() =>
      (runtime.on as (...args: unknown[]) => unknown)('workflow:step', () => {})
    ).toThrow(/received the string "workflow:step"/);
  });

  it.each([
    ['null', null, 'received null'],
    ['undefined', undefined, 'received a value of type undefined'],
    ['an object', { handle() {} }, 'received a value of type object'],
    ['a number', 42, 'received a value of type number'],
  ])('refuses %s', (_label, value, message) => {
    expect(() => createRuntime().on(untyped(value))).toThrow(message);
  });

  it('truncates a long string so the refusal stays readable', () => {
    expect(() => createRuntime().on(untyped('x'.repeat(200)))).toThrow(
      `received the string "${'x'.repeat(40)}…"`
    );
  });

  it('leaves no handler behind after a refusal: the run reports no error event', async () => {
    const runtime = loaded();
    runtime.setDefaultProvider(
      new ScriptedProvider({
        script: { Writer: [{ content: 'draft' }], Critic: [{ content: 'ok' }] },
      })
    );
    expect(() => runtime.on(untyped('workflow:step'))).toThrow();

    const seen: RuntimeEvent[] = [];
    runtime.on((event) => {
      seen.push(event);
    });

    const result = await runtime.runWorkflow('Draft', 'task');

    expect(result.ok).toBe(true);
    expect(seen.some((event) => event.type === 'workflow:step')).toBe(true);
    expect(seen.filter((event) => event.type === 'error')).toEqual([]);
  });

  it('refuses on every persona, team, executor and emitter subscription', () => {
    const runtime = loaded();
    const persona = runtime.getPersona('Writer')!;
    const team = runtime.getTeam('Review')!;
    const emitter = createEventEmitter();

    expect(() => persona.on(untyped('x'))).toThrow(
      /^persona\.on\(\) takes a handler function/
    );
    expect(() => team.on(untyped('x'))).toThrow(/^team\.on\(\) takes/);
    expect(() => new WorkflowExecutor({}).on(untyped('x'))).toThrow(
      /^executor\.on\(\) takes/
    );
    expect(() => emitter.on(untyped('x'))).toThrow(/^emitter\.on\(\) takes/);
    expect(() => emitter.onType('workflow:step', untyped('handler'))).toThrow(
      'emitter.onType() takes a handler function as its second argument; received the string "handler".'
    );
    expect(() => emitter.onFiltered(untyped(true), () => {})).toThrow(
      'emitter.onFiltered() takes a handler function as its first argument (the filter); received a value of type boolean.'
    );
    expect(() => emitter.onFiltered(() => true, untyped(1))).toThrow(
      'emitter.onFiltered() takes a handler function as its second argument; received a value of type number.'
    );
  });

  it('refuses on the scheduler and cost tracker, whose observers fail silently', () => {
    expect(() => new TaskScheduler().on(untyped('x'))).toThrow(
      WorkflowConfigurationError
    );
    expect(() => new CostTrackerRegistry().onRecord(untyped('x'))).toThrow(
      /^costTrackers\.onRecord\(\) takes a handler function/
    );
  });

  it('still delivers to real handlers on each subscription point', () => {
    const emitter = createEventEmitter();
    const all: string[] = [];
    const typed: string[] = [];
    const filtered: string[] = [];
    emitter.on((event) => {
      all.push(event.type);
    });
    emitter.onType('team:formed', (event) => {
      typed.push(event.type);
    });
    emitter.onFiltered(
      (event) => event.type === 'team:formed',
      (event) => {
        filtered.push(event.type);
      }
    );

    const runtime = createRuntime();
    const unsubscribe = runtime.on((event) => emitter.emit(event));
    runtime.load(
      (() => {
        const parsed = parseAnalysed(SOURCE);
        if (!parsed.ok) throw new Error('parse failed');
        return parsed.value.program;
      })()
    );

    expect(all).toContain('team:formed');
    expect(typed).toEqual(['team:formed']);
    expect(filtered).toEqual(['team:formed']);
    expect(typeof unsubscribe).toBe('function');
  });
});
