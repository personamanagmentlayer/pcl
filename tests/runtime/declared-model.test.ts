/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `model:` is applied, and owned at three moments (ADR-048 D2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A declared model id reaches the request — buffered and streamed — and the
 * provider that would receive it must serve it: at load, before a provider
 * setter changes anything, and in `buildRequest`. A tier's model is cleared
 * when its provider pairing breaks; a declared one is kept. The host may
 * restrict which ids a file may pin (`modelAllowlist`). Every assertion runs
 * a real runtime against a scripted or mock provider — no network.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { ScriptedProvider } from '../../src/eval/scripted-provider';
import {
  createRuntime,
  type Message,
  type RuntimeConfig,
} from '../../src/runtime';
import {
  modelsNamed,
  ModelNotOwnedError,
  type AIProvider,
} from '../../src/runtime/providers';
import { MockProvider } from '../../src/runtime/providers/mock';
import { WorkflowConfigurationError } from '../../src/runtime/workflow/errors';
import { parseAnalysed, itByHost, hostVouched } from '../helpers/analysed';

function program(source: string) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

/** A scripted provider that owns only ids starting with `prefix`. */
function owning(prefix: string, name = `${prefix}provider`): ScriptedProvider {
  const provider = new ScriptedProvider({
    name,
    script: { '*': Array.from({ length: 5 }, () => ({ content: 'ok' })) },
  });
  Object.defineProperty(provider, 'capabilities', {
    value: {
      ...provider.capabilities,
      modelNamespace: modelsNamed(`${prefix}* ids`, prefix),
    },
  });
  return provider;
}

function message(content: string): Message {
  return {
    id: 'm',
    from: null,
    to: 'Reviewer',
    content,
    metadata: {},
    timestamp: new Date(),
  };
}

const PINNED = (model: string) =>
  `persona Reviewer { intent: "Review patches" model: "${model}" }`;

function load(
  source: string,
  provider: AIProvider | null,
  config: Partial<RuntimeConfig> = {}
) {
  const runtime = createRuntime(config);
  if (provider !== null) runtime.setDefaultProvider(provider);
  runtime.load(program(source), hostVouched());
  return runtime;
}

describe('a declared model reaches the request (D7.2)', () => {
  it('is sent by the buffered path', async () => {
    const provider = owning('mock-');
    const runtime = load(PINNED('mock-turbo'), provider);
    runtime.activate('Reviewer');

    const sent = await runtime.send('Reviewer', 'review this');

    expect(sent.ok).toBe(true);
    expect(provider.requests.map((request) => request.model)).toEqual([
      'mock-turbo',
    ]);
  });

  it('is sent by the incremental stream', async () => {
    const provider = owning('mock-');
    const runtime = load(PINNED('mock-turbo'), provider);
    const persona = runtime.getPersona('Reviewer')!;
    persona.activate();

    const stream = persona.processStream(message('review this'));
    for (
      let next = await stream.next();
      !next.done;
      next = await stream.next()
    ) {
      // drained
    }

    expect(provider.requests.map((request) => request.model)).toEqual([
      'mock-turbo',
    ]);
  });

  it('is read through the canonical name: instructions is intent (D1)', () => {
    const runtime = load(
      'persona Reviewer { instructions: "Find security vulnerabilities" }',
      new MockProvider()
    );

    expect(runtime.getPersona('Reviewer')!.getState().config.intent).toBe(
      'Find security vulnerabilities'
    );
  });
});

describe('ownership at load (D7.3)', () => {
  it('refuses a provider that does not serve the declared id, before any request', () => {
    const provider = owning('mock-');

    expect(() => load(PINNED('claude-x'), provider)).toThrow(
      ModelNotOwnedError
    );
    expect(provider.requests).toHaveLength(0);
  });

  it('refuses a provider that cannot judge when the host requires ownership', () => {
    const unconstrained = new ScriptedProvider({ script: {} });

    expect(() =>
      load(PINNED('mock-turbo'), unconstrained, {
        requireModelOwnership: true,
      })
    ).toThrow(ModelNotOwnedError);
  });

  itByHost(
    'refuses a load whose id is malformed even without the analyzer (E_SEMANTIC_161)',
    () => {
      expect(() => load(PINNED('two words'), owning('two'))).toThrow(
        /E_SEMANTIC_161/
      );
    }
  );

  itByHost(
    'refuses model and tier on one persona, in the body or by inheritance (E_SEMANTIC_162)',
    () => {
      expect(() =>
        load(
          'persona R { intent: "x" tier: deep model: "mock-turbo" }',
          owning('mock-')
        )
      ).toThrow(/E_SEMANTIC_162/);
      expect(() =>
        load(
          'persona Base { intent: "x" tier: deep }\npersona R extends Base { intent: "y" model: "mock-turbo" }',
          owning('mock-')
        )
      ).toThrow(/E_SEMANTIC_162/);
    }
  );
});

describe('ownership before a provider setter mutates (D7.7)', () => {
  it('setDefaultProvider refuses, and leaves the default and the persona unchanged', () => {
    const runtime = load(PINNED('claude-x'), null);
    const foreign = owning('mock-');

    expect(() => runtime.setDefaultProvider(foreign)).toThrow(
      ModelNotOwnedError
    );
    expect(runtime.getDefaultProvider()).toBeNull();
    expect(runtime.getPersona('Reviewer')!.getProvider()).toBeNull();
  });

  it('setPersonaProvider refuses a provider that does not serve the declared id; the instance keeps its provider', () => {
    const own = owning('claude-', 'anthropic');
    const runtime = load(PINNED('claude-x'), own);

    expect(() =>
      runtime.setPersonaProvider('Reviewer', owning('mock-'))
    ).toThrow(ModelNotOwnedError);
    expect(runtime.getPersona('Reviewer')!.getProvider()).toBe(own);
  });

  it('setPersonaProvider keeps a declared model on a provider that serves it', async () => {
    const runtime = load(PINNED('claude-x'), owning('claude-', 'first'));
    const second = owning('claude-', 'second');

    runtime.setPersonaProvider('Reviewer', second);
    runtime.activate('Reviewer');
    await runtime.send('Reviewer', 'review');

    expect(runtime.getPersona('Reviewer')!.getState().config.model).toBe(
      'claude-x'
    );
    expect(second.requests.map((request) => request.model)).toEqual([
      'claude-x',
    ]);
  });

  it('setPersonaProvider still clears a tier’s model, whose pairing it breaks', () => {
    const runtime = load(
      'persona Reviewer { intent: "x" tier: deep }',
      new MockProvider(),
      { tierModels: { deep: { model: 'mock-turbo' } } }
    );
    expect(runtime.getPersona('Reviewer')!.getState().config.model).toBe(
      'mock-turbo'
    );

    runtime.setPersonaProvider('Reviewer', owning('claude-'));

    expect(runtime.getPersona('Reviewer')!.getState().config.model).toBeNull();
  });

  it('configure({ model }) is refused when the file declares model:, and allowed when it does not', () => {
    const pinned = load(PINNED('mock-turbo'), owning('mock-'));
    expect(() =>
      pinned.getPersona('Reviewer')!.configure({ model: 'mock-1' })
    ).toThrow(WorkflowConfigurationError);
    expect(pinned.getPersona('Reviewer')!.getState().config.model).toBe(
      'mock-turbo'
    );

    const free = load('persona Reviewer { intent: "x" }', owning('mock-'));
    free.getPersona('Reviewer')!.configure({ model: 'mock-1' });
    expect(free.getPersona('Reviewer')!.getState().config.model).toBe('mock-1');
  });
});

describe('modelAllowlist (D7.8)', () => {
  it('refuses a declared id outside the list at load', () => {
    expect(() =>
      load(PINNED('mock-turbo'), owning('mock-'), {
        modelAllowlist: new Set(['mock-1']),
      })
    ).toThrow(/modelAllowlist does not permit/);
  });

  it('loads a declared id inside the list', () => {
    const runtime = load(PINNED('mock-turbo'), owning('mock-'), {
      modelAllowlist: new Set(['mock-turbo']),
    });
    expect(runtime.getPersona('Reviewer')!.getState().config.model).toBe(
      'mock-turbo'
    );
  });

  it('does not hold a tier’s model to it: the host chose that one', () => {
    expect(() =>
      load('persona R { intent: "x" tier: deep }', new MockProvider(), {
        tierModels: { deep: { model: 'mock-turbo' } },
        modelAllowlist: new Set(['mock-1']),
      })
    ).not.toThrow();
  });

  it('refuses a list that holds something other than model ids', () => {
    expect(() =>
      createRuntime({ modelAllowlist: new Set(['ok-1', 'bad id']) })
    ).toThrow(WorkflowConfigurationError);
  });
});
