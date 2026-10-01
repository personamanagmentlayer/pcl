/**
 * Code generation of governed workflow members and snapshot data minimization.
 */

import { generateJSON, generateYAML } from '../../src/codegen';
import { parse } from '../../src/parser';
import { createSnapshotManager } from '../../src/runtime/snapshot';

const SOURCE = `
persona Developer { intent: "Write code" }
persona Debugger { intent: "Fix code" }

workflow Release {
  gates {
    tests: "typescript.test"
  }
  retry: { count: 2, delay: 1s, backoff: exponential, maxDelay: 30s }
  on_failure: escalate(Debugger, 2)
  when: !isEmpty(input) && length(input) > 3
  steps: Developer -> gate(tests)
}
`;

function program() {
  const parsed = parse(SOURCE);
  if (!parsed.ok) throw new Error('parse failed');
  expect(parsed.value.errors).toEqual([]);
  return parsed.value.program;
}

describe('governed workflow code generation', () => {
  it('emits gates, failure policy, precondition and retry details in JSON', () => {
    // Typed, so the three fallbacks below are visibly searching the same
    // document rather than indexing `any`.
    const json = JSON.parse(generateJSON(program())) as Record<
      string,
      Record<string, unknown> | undefined
    >;
    const workflow = (json.workflows?.Release ??
      json.Release ??
      findWorkflow(json, 'Release')) as Record<string, unknown>;

    expect(workflow.gates).toEqual({ tests: 'typescript.test' });
    expect(workflow.onFailure).toEqual({
      policy: 'escalate',
      persona: 'Debugger',
      maxRounds: 2,
    });
    expect(workflow.when).toBe('!isEmpty(input) && length(input) > 3');
    expect(workflow.retry).toEqual({
      count: 2,
      delay: '1s',
      backoff: 'exponential',
      maxDelay: '30s',
      jitter: true,
    });
    expect(JSON.stringify(workflow.steps)).toContain('"type":"gate"');
  });

  it('emits the same members in YAML', () => {
    const yaml = generateYAML(program());
    expect(yaml).toContain('gates:');
    expect(yaml).toContain('tests: "typescript.test"');
    expect(yaml).toContain('policy: escalate');
    expect(yaml).toContain('when: "!isEmpty(input) && length(input) > 3"');
    expect(yaml).toContain('type: gate');
  });
});

function findWorkflow(value: unknown, name: string): any {
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (
        key === name &&
        child &&
        typeof child === 'object' &&
        'steps' in child
      )
        return child;
      const found = findWorkflow(child, name);
      if (found) return found;
    }
  }
  return undefined;
}

describe('snapshots without memory', () => {
  it('do not carry the memory inside the copied persona state', () => {
    const manager = createSnapshotManager();
    const state = {
      id: 'p',
      name: 'P',
      active: true,
      config: { intent: 'x' },
      memory: {
        shortTerm: [
          {
            id: 'm',
            from: null,
            to: 'P',
            content: 'secret message',
            timestamp: new Date(),
          },
        ],
        context: new Map([['k', 'secret context']]),
        facts: new Map([['f', 'secret fact']]),
      },
      stats: {},
    };

    const result = manager.createSnapshot(
      new Map([['p', state as never]]),
      new Map(),
      new Map(),
      { includeMemory: false }
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [persona] = result.value.personas;
    expect(persona.shortTermMemory).toEqual([]);
    expect(persona.state.memory.shortTerm).toEqual([]);
    expect(persona.state.memory.context.size).toBe(0);
    expect(persona.state.memory.facts.size).toBe(0);
    expect(state.memory.shortTerm).toHaveLength(1);
  });
});
