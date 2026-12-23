/**
 * ADR-044 — the findings of the security review of 2026-12-08, each turned
 * into the test that would have caught it.
 *
 * - F1: every digest of an agent's prompt that leaves the runtime is keyed —
 *   a plain hash of a public template plus a value gave the value away to
 *   anyone hashing guesses;
 * - F3: a retirement erases what an in-flight call writes, refuses that
 *   call, and only then frees the name;
 * - F4: `maxTemplateInstances` holds across a template swap that adds
 *   variants;
 * - F7: a refused instantiation is journalled under its caller;
 * - F8: a program never declares a name an agent holds;
 * - F12: the MCP server serves the program's personas, never an agent —
 *   F12b: nor one with identity parameters, named by its bare name;
 * - F17: a retirement is bounded: a provider that ignores the abort, or a
 *   stream its consumer abandoned, cannot hold it back, and nothing such a
 *   call does afterwards is written;
 * - the build-time guard: a persona whose parent gains a slot is never
 *   rebuilt with the slot's hole.
 */

import type * as AST from '../../src/ast';
import { createRuntime, type Runtime } from '../../src/runtime';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { createAuditLog, type AuditLog } from '../../src/audit';
import { digestEvidence } from '../../src/runtime/gates';
import type { AIProvider } from '../../src/runtime/providers';
import { PclServer } from '../../src/mcp/server/pcl-server';
import { programAsLoaded } from '../../src/compose/loaded-program';
import { MCP_VERSION, McpMethod } from '../../src/mcp/types/mcp';
import type { McpResponse } from '../../src/mcp/types/mcp';
import { resultOf, textOf, toolResultOf } from '../helpers/jsonrpc';
import { MemorySink } from '../audit/helpers';
import { parseAnalysed } from '../helpers/analysed';

const CONCIERGE = `persona Concierge {
  slot customer: Name(max: 48)
  intent: \`Assist the customers of \${customer} with their bookings\`
}
`;

function program(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

function host(
  options: {
    readonly source?: string;
    readonly salt?: string;
    readonly provider?: AIProvider;
    readonly maxTemplateInstances?: number;
    readonly retireGraceMs?: number;
  } = {}
): { runtime: Runtime; sink: MemorySink; log: AuditLog } {
  const sink = new MemorySink();
  const log = createAuditLog({
    sink,
    subjectSalt: options.salt ?? 'the-victim-host-secret-salt-0001',
  });
  const runtime = createRuntime({
    audit: log,
    ...(options.maxTemplateInstances !== undefined && {
      maxTemplateInstances: options.maxTemplateInstances,
    }),
    ...(options.retireGraceMs !== undefined && {
      retireGraceMs: options.retireGraceMs,
    }),
  });
  runtime.setDefaultProvider(
    options.provider ??
      new ScriptedProvider({
        script: { '*': Array.from({ length: 20 }, () => ({ content: 'ok' })) },
      })
  );
  runtime.load(program(options.source ?? CONCIERGE));
  return { runtime, sink, log };
}

const entries = (sink: MemorySink) =>
  sink
    .segments()
    .flatMap((segment) => sink.read(segment))
    .map(
      (line) =>
        JSON.parse(line) as {
          type: string;
          subject: string | null;
          data: Record<string, unknown>;
        }
    );

describe('F1: no digest of an agent’s prompt can be matched against guesses', () => {
  const CANDIDATES = ['Acme', 'Globex', 'Initech', 'Umbrella', 'Hooli'];

  it('the journalled prompt digest is not recomputable without the salt', () => {
    const victim = host();
    victim.runtime.instantiate('Concierge', 'secret', { customer: 'Globex' });
    const journalled = entries(victim.sink)
      .filter((entry) => entry.type === 'persona:instantiated')
      .flatMap(
        (entry) =>
          entry.data.instances as { instance: string; promptDigest: string }[]
      )
      .map((instance) => instance.promptDigest);
    expect(journalled).toHaveLength(1);

    // The attacker holds the public .pcl and the journal, not the salt: a
    // runtime of their own, every candidate, every digest.
    const attacker = host({ salt: 'the-attackers-own-salt-of-32-byte' });
    const guesses = CANDIDATES.map((customer, index) => {
      const made = attacker.runtime.instantiate('Concierge', `guess-${index}`, {
        customer,
      });
      if (!made.ok) throw made.error;
      return made.value.instances[0]!.promptDigest;
    });
    expect(guesses.filter((digest) => journalled.includes(digest))).toEqual([]);

    // Nor is it a plain SHA-256 of the folded prompt, the attack's first try.
    const prompt =
      'You are a persona with the following intent: Assist the customers of Globex with their bookings';
    expect(journalled).not.toContain(digestEvidence(prompt));
  });

  it('the host, which holds the salt, recomputes it', () => {
    const victim = host();
    const made = victim.runtime.instantiate('Concierge', 'acme', {
      customer: 'Acme',
    });
    if (!made.ok) throw made.error;
    const instance = victim.runtime.getPersona('acme')!;
    expect(made.value.instances[0]!.promptDigest).toBe(instance.promptDigest());
    expect(made.value.instances[0]!.promptDigest).not.toBe(
      digestEvidence(
        'You are a persona with the following intent: Assist the customers of Acme with their bookings'
      )
    );
  });

  it('persona:variant-selected of an agent carries the keyed digest too', async () => {
    const victim = host({
      source: `enum Language { En = "English", Fr = "French" }
persona Desk {
  param language: Language = Language.En
  slot customer: Name(max: 32)
  intent: \`Answer in \${language} for \${customer}\`
}`,
    });
    const made = victim.runtime.instantiate('Desk', 'acme', {
      customer: 'Acme',
    });
    if (!made.ok) throw made.error;
    await victim.runtime.send('acme', 'hi', {}, { args: { language: 'Fr' } });
    const selected = entries(victim.sink).find(
      (entry) => entry.type === 'persona:variant-selected'
    )!;
    const key = made.value.instances.find(
      (entry) => entry.instance === 'acme[language=Fr]'
    )!;
    expect(selected.data.promptDigest).toBe(key.promptDigest);
  });
});

describe('F3: a retirement erases what an in-flight call writes', () => {
  it('refuses the call in flight, leaves no journal entry under the agent, frees the name after', async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const inner = new ScriptedProvider({
      script: { '*': [{ content: 'secret-answer-0' }, { content: 'next' }] },
    });
    const held: AIProvider = {
      name: inner.name,
      capabilities: inner.capabilities,
      generateResponse: async (request) => {
        await gate;
        return inner.generateResponse(request);
      },
      streamResponse: (request) => inner.streamResponse(request),
      countTokens: (text) => inner.countTokens(text),
    };
    const { runtime } = host({ provider: held });
    runtime.instantiate('Concierge', 'acme', { customer: 'Acme' });
    const inFlight = runtime.send('acme', 'my booking ACME-7');
    // Let the call reach the provider.
    await new Promise((resolve) => setTimeout(resolve, 10));
    const retiring = runtime.retire('acme');
    release();
    const [sent, retired] = await Promise.all([inFlight, retiring]);
    expect(retired.ok).toBe(true);
    expect(!sent.ok && sent.error.message).toContain('was retired');
    const residue = runtime
      .getSession()
      .all()
      .filter((entry) => JSON.stringify(entry).includes('acme'));
    expect(residue).toEqual([]);
    expect(JSON.stringify(runtime.getSession().all())).not.toContain(
      'secret-answer-0'
    );
    // Free again, and the new holder starts empty.
    expect(
      runtime.instantiate('Concierge', 'acme', { customer: 'Other' }).ok
    ).toBe(true);
    expect(runtime.getPersona('acme')!.getState().memory.shortTerm).toEqual([]);
  });

  it('refuses a call made after the retirement began', async () => {
    const { runtime } = host();
    runtime.instantiate('Concierge', 'acme', { customer: 'Acme' });
    const instance = runtime.getPersona('acme')!;
    await runtime.retire('acme');
    await expect(
      instance.process({
        id: 'm',
        from: null,
        to: 'acme',
        content: 'late',
        metadata: {},
        timestamp: new Date(),
      })
    ).rejects.toThrow('was retired');
  });
});

describe('F4: maxTemplateInstances holds across a swap', () => {
  it('refuses a swap that adds variants past the cap, whole', async () => {
    const { runtime } = host({ maxTemplateInstances: 3 });
    for (const name of ['a', 'b', 'c']) {
      expect(
        runtime.instantiate('Concierge', name, { customer: name.toUpperCase() })
          .ok
      ).toBe(true);
    }
    expect(() =>
      runtime.load(
        program(`enum Language { En = "English", Fr = "French" }
persona Concierge {
  param language: Language = Language.En
  slot customer: Name(max: 48)
  intent: \`Assist the customers of \${customer} in \${language}\`
}`)
      )
    ).toThrow('beyond maxTemplateInstances (3)');
    expect(Object.keys(runtime.getInstances()).sort()).toEqual(['a', 'b', 'c']);
    const sent = await runtime.send('a', 'still here?');
    expect(sent.ok).toBe(true);
  });
});

describe('F7: a refused instantiation is journalled under its caller', () => {
  it('attributes each refusal to the owner as a keyed subject', () => {
    const { runtime, sink } = host();
    runtime.instantiate('Concierge', 'acme', { customer: 'Acme' });
    runtime.instantiate(
      'Concierge',
      'acme',
      { customer: 'Mallory' },
      { owner: 'mallory' }
    );
    runtime.recordRefusedTemplate({ owner: 'mallory' });
    const refused = entries(sink).filter(
      (entry) => entry.type === 'persona:slot-refused'
    );
    expect(refused.map((entry) => entry.data.reason)).toEqual([
      'agent-name',
      'template',
    ]);
    for (const entry of refused) {
      expect(entry.subject).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(refused[0]!.subject).toBe(refused[1]!.subject);
    expect(JSON.stringify(entries(sink))).not.toContain('mallory');
  });
});

describe('F8: a program never takes an agent’s name', () => {
  it.each([
    ['a persona', 'persona acme { intent: "x" }'],
    ['a team', 'persona P { intent: "p" }\nteam acme { members: [P] }'],
    ['a workflow', 'persona P { intent: "p" }\nworkflow acme { steps: P }'],
  ])('refuses %s named like an agent, before loading anything', (_, source) => {
    const { runtime } = host();
    runtime.instantiate('Concierge', 'acme', { customer: 'Acme' });
    expect(() => runtime.load(program(source))).toThrow(
      'the name of an agent the host instantiated'
    );
    expect(runtime.hasPersona('P')).toBe(false);
  });
});

describe('the build-time guard: no persona is ever rebuilt with a hole', () => {
  it('refuses a host swap that gives a running persona a slot, past the load-time check', async () => {
    const { runtime } = host({
      source: `${CONCIERGE}persona Plain { intent: "plain" }`,
    });
    // `load` refuses this conversion before any build; a host calling
    // `replacePersonas` directly reaches the build, where the guard holds.
    const loaded = programAsLoaded(
      program(`persona Plain {
  slot customer: Name(max: 48)
  intent: \`plain for \${customer}\`
}`)
    );
    const decl = loaded.statements.find(
      (statement): statement is AST.PersonaDeclaration =>
        statement.kind === 'PersonaDeclaration'
    )!;
    const swapped = runtime.replacePersonas([decl]);
    expect(!swapped.ok && swapped.error.message).toContain(
      '"Plain" is a template'
    );
    expect(runtime.activate('Plain').ok).toBe(true);
    const sent = await runtime.send('Plain', 'hi');
    expect(sent.ok).toBe(true);
    expect(runtime.getPersona('Plain')!.getState().config.intent).toBe('plain');
  });
});

describe('F17: a retirement is bounded, and nothing is written after it began', () => {
  const NEVER_ABORTS = {
    name: 'stubborn',
    capabilities: new ScriptedProvider({ script: {} }).capabilities,
    countTokens: (text: string) => text.length,
  };

  function residue(runtime: Runtime, name: string): string[] {
    return runtime
      .getSession()
      .all()
      .map((entry) => JSON.stringify(entry))
      .filter((entry) => entry.includes(name));
  }

  it('a provider that ignores the abort: retire ends within the grace, forced, and its late answer writes nothing', async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stubborn: AIProvider = {
      ...NEVER_ABORTS,
      // Ignores request.signal on purpose.
      generateResponse: async () => {
        await gate;
        return {
          content: 'late-secret-answer',
          finishReason: 'stop',
          usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
        } as Awaited<ReturnType<AIProvider['generateResponse']>>;
      },
      streamResponse: async function* () {
        await gate;
        yield { content: 'late', done: true };
      },
    };
    const { runtime, sink } = host({ provider: stubborn, retireGraceMs: 50 });
    runtime.instantiate('Concierge', 'acme', { customer: 'Acme' });
    const instance = runtime.getPersona('acme')!;
    const inFlight = runtime.send('acme', 'my booking ACME-7');
    await new Promise((resolve) => setTimeout(resolve, 10));

    const started = Date.now();
    const retired = await runtime.retire('acme');
    expect(retired.ok).toBe(true);
    expect(Date.now() - started).toBeLessThan(2_000);
    const event = entries(sink).find(
      (entry) => entry.type === 'persona:retired'
    );
    expect(event?.data.abandonedCalls).toBe(1);

    // The provider answers only now, after the erasure.
    release();
    const sent = await inFlight;
    expect(!sent.ok && sent.error.message).toContain('was retired');
    expect(residue(runtime, 'acme')).toEqual([]);
    expect(JSON.stringify(runtime.getSession().all())).not.toContain(
      'late-secret-answer'
    );
    expect(instance.getState().memory.shortTerm).toEqual([]);
    expect(() => instance.remember('k', 'v')).toThrow('was retired');
    expect(() => instance.setContext('k', 'v')).toThrow('was retired');
  });

  it('a stream its consumer abandoned: retire ends within the grace, and the stream writes nothing more', async () => {
    const streaming: AIProvider = {
      ...NEVER_ABORTS,
      generateResponse: async () =>
        ({
          content: 'unused',
          finishReason: 'stop',
        }) as Awaited<ReturnType<AIProvider['generateResponse']>>,
      streamResponse: async function* () {
        yield { content: 'first ', done: false };
        yield { content: 'second-secret', done: true, finishReason: 'stop' };
      },
    };
    const { runtime, sink } = host({ provider: streaming, retireGraceMs: 50 });
    runtime.instantiate('Concierge', 'acme', { customer: 'Acme' });
    const instance = runtime.getPersona('acme')!;
    instance.activate();
    const stream = instance.processStream({
      id: 'm',
      from: null,
      to: 'acme',
      content: 'stream please',
      metadata: {},
      timestamp: new Date(),
    });
    await stream.next();
    // Abandoned: neither read to the end nor closed with return().

    const started = Date.now();
    const retired = await runtime.retire('acme');
    expect(retired.ok).toBe(true);
    expect(Date.now() - started).toBeLessThan(2_000);
    const event = entries(sink).find(
      (entry) => entry.type === 'persona:retired'
    );
    expect(event?.data.abandonedCalls).toBe(1);
    expect(residue(runtime, 'acme')).toEqual([]);

    // Resumed after the erasure: refused, and nothing is written.
    await expect(stream.next()).rejects.toThrow('was retired');
    expect(residue(runtime, 'acme')).toEqual([]);
    expect(JSON.stringify(runtime.getSession().all())).not.toContain(
      'second-secret'
    );
  });

  it('a call that settles within the grace: not forced, abandonedCalls 0', async () => {
    const { runtime, sink } = host({ retireGraceMs: 5_000 });
    runtime.instantiate('Concierge', 'acme', { customer: 'Acme' });
    await runtime.send('acme', 'hello');
    expect((await runtime.retire('acme')).ok).toBe(true);
    const event = entries(sink).find(
      (entry) => entry.type === 'persona:retired'
    );
    expect(event?.data.abandonedCalls).toBe(0);
  });

  it.each([-1, 1.5, Number.NaN])(
    'refuses retireGraceMs %s at construction',
    (grace) => {
      expect(() => createRuntime({ retireGraceMs: grace })).toThrow(
        'retireGraceMs must be a whole number'
      );
    }
  );
});

describe('F12: the MCP server serves the program’s personas, never an agent', () => {
  let nextId = 0;
  async function call(
    server: PclServer,
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<McpResponse> {
    const response = await server.handleMessage({
      jsonrpc: '2.0',
      id: ++nextId,
      method,
      params,
    });
    if (response === null) throw new Error(`${method} sent no response`);
    return response;
  }

  async function serve(): Promise<PclServer> {
    const { runtime } = host({
      source: `${CONCIERGE}persona Plain { intent: "plain" }`,
    });
    runtime.instantiate('Concierge', 'acme', { customer: 'Initech' });
    const server = new PclServer({ name: 'pcl', version: '1', runtime });
    resultOf(
      await call(server, McpMethod.Initialize, {
        protocolVersion: MCP_VERSION,
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      })
    );
    return server;
  }

  it('persona_list lists no agent', async () => {
    const server = await serve();
    const listed = textOf(
      await call(server, McpMethod.ToolsCall, {
        name: 'persona_list',
        arguments: {},
      })
    );
    expect(listed).toContain('Plain');
    expect(listed).not.toContain('acme');
  });

  it.each(['persona_get', 'persona_execute'])(
    '%s answers an agent as not found, and never shows its value',
    async (tool) => {
      const server = await serve();
      const response = toolResultOf(
        await call(server, McpMethod.ToolsCall, {
          name: tool,
          arguments:
            tool === 'persona_get'
              ? { persona: 'acme' }
              : { persona: 'acme', input: 'hi' },
        })
      );
      expect(response.isError).toBe(true);
      expect(JSON.stringify(response)).not.toContain('Initech');
    }
  );

  it('F12b: persona_execute refuses an agent with identity parameters by its bare name', async () => {
    const { runtime } = host({
      source: `enum Language { En = "English", Fr = "French" }
persona Desk {
  param language: Language = Language.En
  slot customer: Name(max: 32)
  intent: \`answer in \${language} for \${customer}\`
}`,
    });
    runtime.instantiate('Desk', 'initech', { customer: 'Initech' });
    const server = new PclServer({ name: 'pcl', version: '1', runtime });
    resultOf(
      await call(server, McpMethod.Initialize, {
        protocolVersion: MCP_VERSION,
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      })
    );
    for (const persona of ['initech', 'initech[language=En]']) {
      const response = toolResultOf(
        await call(server, McpMethod.ToolsCall, {
          name: 'persona_execute',
          arguments: { persona, input: 'hi' },
        })
      );
      expect(response.isError, persona).toBe(true);
      expect(JSON.stringify(response)).not.toContain('Initech');
    }
  });

  it('the persona resources list no agent', async () => {
    const server = await serve();
    const listed = JSON.stringify(
      resultOf(await call(server, McpMethod.ResourcesList, {}))
    );
    expect(listed).toContain('pcl://persona/Plain');
    expect(listed).not.toContain('acme');
  });
});
