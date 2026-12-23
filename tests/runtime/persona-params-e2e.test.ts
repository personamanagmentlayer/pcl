/**
 * ADR-043 end to end: a persona parameter chosen per call, in the prompt the
 * runtime actually sends.
 *
 * - D4 and the user's Q2 decision: a parameter read in an identity text
 *   makes one **isolated** instance per variant; one read only as a bound
 *   capability argument keeps **one** instance whose memory every call
 *   shares;
 * - D5: an argument outside the declared set is refused before any model
 *   call, memory write or audit intent — the injection boundary;
 * - D3: a bound argument is withheld from the model's tool schema;
 * - D9: the variant that answered, a refused argument and a routing
 *   decision are journalled;
 * - D10: a hot swap keeps, creates and retires instances by key, and
 *   refuses a change of a parameter's class.
 */

import type * as AST from '../../src/ast';
import { createRuntime, type RuntimeEvent } from '../../src/runtime';
import type { CapabilityHandler } from '../../src/runtime/capabilities';
import {
  ScriptedProvider,
  type Script,
} from '../../src/eval/scripted-provider';
import { createAuditLog } from '../../src/audit';
import { MemorySink } from '../audit/helpers';
import { hostVouched, itByHost, parseAnalysed } from '../helpers/analysed';

const ENUMS = `
enum Language { TypeScript = "TypeScript", Python = "Python", Go = "Go" }
enum Rigor { Quick = "a quick pass", Audit = "a line-by-line audit" }
enum Region { Eu = "eu", Us = "us" }
`;

const REVIEWER = `${ENUMS}
persona Reviewer {
  param language: Language = Language.TypeScript
  param rigor: Rigor
  intent: \`Review \${language} code with \${rigor}\`
  audit: { auditability: { audit_level: "standard" } }
}
persona Triage { intent: "Sort an unreviewable request" }
router ReviewDesk {
  rules: [
    { topic: "python", route: Reviewer },
    { topic: "unreviewable", route: Triage }
  ]
  fallback: Reviewer
}
`;
// `Triage` gives the router a second target: a router whose every rule and
// fallback name one target decides nothing, and the analysis refuses it
// (E_SEMANTIC_055). The tests below send no `unreviewable` topic, so every
// request still reaches \`Reviewer\`, as before (ADR-080: the program loaded
// is one the analysis accepted).

function program(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

function build(options: {
  readonly source: string;
  readonly script?: Script;
  readonly handlers?: Readonly<Record<string, CapabilityHandler>>;
  readonly audit?: boolean;
}) {
  const sink = new MemorySink();
  const provider = new ScriptedProvider({
    script: options.script ?? {
      '*': Array.from({ length: 40 }, (_, index) => ({
        content: `answer ${index}`,
      })),
    },
  });
  const runtime = createRuntime({
    capabilities: new Map(Object.entries(options.handlers ?? {})),
    ...(options.audit === false ? {} : { audit: createAuditLog({ sink }) }),
  });
  runtime.setDefaultProvider(provider);
  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  runtime.load(program(options.source), hostVouched());
  const journal = () =>
    sink
      .segments()
      .flatMap((segment: number) => sink.read(segment))
      .map(
        (line: string) =>
          JSON.parse(line) as {
            kind: string;
            type: string;
            entity: string | null;
            data: Record<string, unknown>;
          }
      );
  return { runtime, provider, events, journal };
}

const memoryOf = (
  runtime: ReturnType<typeof build>['runtime'],
  key: string
): string[] =>
  runtime
    .getInstances()
    [key]!.getState()
    .memory.shortTerm.map((message) => message.content);

describe('identity parameters: one isolated instance per variant (D4, Q2)', () => {
  it('builds every variant at load, keyed by member names', () => {
    const { runtime } = build({ source: REVIEWER });
    // `Triage` is the router's second target (see REVIEWER): no parameters,
    // one instance under its own name.
    expect(Object.keys(runtime.getInstances())).toEqual([
      'Reviewer[language=TypeScript,rigor=Quick]',
      'Reviewer[language=TypeScript,rigor=Audit]',
      'Reviewer[language=Python,rigor=Quick]',
      'Reviewer[language=Python,rigor=Audit]',
      'Reviewer[language=Go,rigor=Quick]',
      'Reviewer[language=Go,rigor=Audit]',
      'Triage',
    ]);
    // No representative under the bare name: nothing answers for a variant
    // nobody chose.
    expect(runtime.getPersona('Reviewer')).toBeUndefined();
  });

  it('sends each variant the prompt its members fold to', async () => {
    const { runtime, provider } = build({ source: REVIEWER });
    expect(runtime.activate('Reviewer').ok).toBe(true);
    const python = await runtime.send(
      'Reviewer',
      'review this',
      {},
      {
        args: { language: 'Python', rigor: 'Audit' },
      }
    );
    const go = await runtime.send(
      'Reviewer',
      'and this',
      {},
      {
        args: { language: 'Go', rigor: 'Quick' },
      }
    );
    expect(python.ok && go.ok).toBe(true);
    const prompts = provider.requests.map((request) => ({
      persona: request.persona,
      intent: request.systemPrompt?.split('\n')[0],
    }));
    expect(prompts).toEqual([
      {
        persona: 'Reviewer[language=Python,rigor=Audit]',
        intent:
          'You are a persona with the following intent: Review Python code with a line-by-line audit',
      },
      {
        persona: 'Reviewer[language=Go,rigor=Quick]',
        intent:
          'You are a persona with the following intent: Review Go code with a quick pass',
      },
    ]);
  });

  it('keeps the memories of two variants disjoint', async () => {
    const { runtime, provider } = build({ source: REVIEWER });
    runtime.activate('Reviewer');
    await runtime.send(
      'Reviewer',
      'python one',
      {},
      {
        args: { language: 'Python', rigor: 'Audit' },
      }
    );
    await runtime.send(
      'Reviewer',
      'go one',
      {},
      {
        args: { language: 'Go', rigor: 'Audit' },
      }
    );
    await runtime.send(
      'Reviewer',
      'python two',
      {},
      {
        args: { language: 'Python', rigor: 'Audit' },
      }
    );
    const python = memoryOf(runtime, 'Reviewer[language=Python,rigor=Audit]');
    const go = memoryOf(runtime, 'Reviewer[language=Go,rigor=Audit]');
    expect(python).toEqual([
      'python one',
      'answer 0',
      'python two',
      'answer 1',
    ]);
    expect(go).toEqual(['go one', 'answer 0']);
    // The third send's history is Python's own two messages, never Go's.
    expect(provider.requests[2]!.historyLength).toBe(2);
  });

  it('applies the defaults, and refuses a required parameter left out', async () => {
    const { runtime, provider } = build({ source: REVIEWER });
    runtime.activate('Reviewer');
    expect(
      (await runtime.send('Reviewer', 'x', {}, { args: { rigor: 'Quick' } })).ok
    ).toBe(true);
    expect(provider.requests[0]!.persona).toBe(
      'Reviewer[language=TypeScript,rigor=Quick]'
    );
    const missing = await runtime.send('Reviewer', 'x');
    expect(!missing.ok && (missing.error as { code?: string }).code).toBe(
      'ARGUMENT_REFUSED'
    );
  });

  it('activates and deactivates a persona as a whole, a variant by its key', () => {
    const { runtime } = build({ source: REVIEWER });
    expect(runtime.activate('Reviewer[language=Go,rigor=Audit]').ok).toBe(true);
    const active = () =>
      Object.values(runtime.getInstances()).filter(
        (instance) => instance.getState().active
      ).length;
    expect(active()).toBe(1);
    runtime.activate('Reviewer');
    expect(active()).toBe(6);
    runtime.deactivate('Reviewer');
    expect(active()).toBe(0);
  });

  it('refuses to spawn a persona that runs as variants', () => {
    const { runtime } = build({ source: REVIEWER });
    const spawned = runtime.spawn('Reviewer', 2);
    expect(spawned.ok).toBe(false);
  });

  it('erases every variant when the persona is forgotten', async () => {
    const { runtime } = build({ source: REVIEWER });
    runtime.activate('Reviewer');
    await runtime.send('Reviewer', 'a', {}, { args: { rigor: 'Quick' } });
    await runtime.send(
      'Reviewer',
      'b',
      {},
      {
        args: { language: 'Go', rigor: 'Audit' },
      }
    );
    const erased = await runtime.forget({ persona: 'Reviewer' });
    expect(erased.ok).toBe(true);
    for (const instance of Object.values(runtime.getInstances())) {
      expect(instance.getState().memory.shortTerm).toEqual([]);
    }
  });
});

describe('arguments are refused outside the declared set (D5)', () => {
  it.each([
    ['another case', { language: 'python', rigor: 'Audit' }, 'not-a-member'],
    [
      'a leading space',
      { language: ' Python', rigor: 'Audit' },
      'not-a-member',
    ],
    ['a number', { language: 3, rigor: 'Audit' }, 'not-a-string'],
    ['null', { language: null, rigor: 'Audit' }, 'not-a-string'],
    ['a missing required', { language: 'Python' }, 'missing'],
    ['an unknown key', { nope: 'x', rigor: 'Audit' }, 'unknown'],
  ])(
    'refuses %s: no model call, no memory, a journalled refusal without the value',
    async (_, args, reason) => {
      const { runtime, provider, journal } = build({ source: REVIEWER });
      runtime.activate('Reviewer');
      const result = await runtime.send(
        'Reviewer',
        'x',
        {},
        {
          args: args as Record<string, unknown>,
        }
      );
      expect(result.ok).toBe(false);
      expect((result as { error: { code?: string } }).error.code).toBe(
        'ARGUMENT_REFUSED'
      );
      expect(provider.requests).toEqual([]);
      for (const instance of Object.values(runtime.getInstances())) {
        expect(instance.getState().memory.shortTerm).toEqual([]);
      }
      const refused = journal().filter(
        (entry) => entry.type === 'persona:args-refused'
      );
      expect(refused).toEqual([
        expect.objectContaining({
          entity: 'Reviewer',
          data: expect.objectContaining({ reason }),
        }),
      ]);
      const text = JSON.stringify(journal());
      expect(text).not.toContain('python');
      expect(text).not.toContain(' Python');
      expect(text).not.toContain('nope');
    }
  );

  it('holds a host calling an instance directly to the same set', async () => {
    const { runtime, provider } = build({
      source: `${ENUMS}persona Analyst {
        param region: Region = Region.Eu
        intent: "Analyze"
        fn search(query: String, region: Region = region) -> { hits: Array<String> }
      }`,
      handlers: { search: async () => ({ hits: [] }) },
    });
    const instance = runtime.getPersona('Analyst')!;
    instance.activate();
    await expect(
      instance.process(
        {
          id: 'm',
          from: null,
          to: 'Analyst',
          content: 'x',
          metadata: {},
          timestamp: new Date(),
        },
        { arguments: { region: 'eu' } }
      )
    ).rejects.toMatchObject({
      code: 'ARGUMENT_REFUSED',
      reason: 'not-a-member',
    });
    expect(provider.requests).toEqual([]);
  });
});

describe('function parameters: one instance whose memory every call shares (D4, Q2)', () => {
  const ANALYST = `${ENUMS}persona Analyst {
    param region: Region = Region.Eu
    intent: "Analyze markets"
    fn search(query: String, region: Region = region) -> { hits: Array<String> }
  }`;

  it('withholds the bound argument from the model and supplies the member name', async () => {
    const seen: unknown[] = [];
    const tools: unknown[] = [];
    const { runtime, provider } = build({
      source: ANALYST,
      script: {
        Analyst: [
          { toolCalls: [{ name: 'search', arguments: { query: 'q1' } }] },
          { content: 'done' },
        ],
      },
      handlers: {
        search: async (args) => {
          seen.push(args);
          return { hits: [] };
        },
      },
    });
    const original = provider.generateResponse.bind(provider);
    provider.generateResponse = async (request) => {
      tools.push(request.tools);
      return original(request);
    };
    runtime.activate('Analyst');
    const result = await runtime.send(
      'Analyst',
      'find',
      {},
      {
        args: { region: 'Us' },
      }
    );
    expect(result.ok).toBe(true);
    expect(tools[0]).toEqual([
      {
        name: 'search',
        description: 'The search capability',
        parameters: {
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
        },
      },
    ]);
    // The handler receives the member's name, as for any enum-typed argument
    // (ADR-043 D7, F-U4) — never its value, "us".
    expect(seen).toEqual([{ query: 'q1', region: 'Us' }]);
  });

  it('refuses a bound argument the model supplies, as an unknown field', async () => {
    const seen: unknown[] = [];
    const { runtime, events } = build({
      source: ANALYST,
      script: {
        Analyst: [
          {
            toolCalls: [
              { name: 'search', arguments: { query: 'q', region: 'us' } },
            ],
          },
          { content: 'done' },
        ],
      },
      handlers: {
        search: async (args) => {
          seen.push(args);
          return { hits: [] };
        },
      },
    });
    runtime.activate('Analyst');
    await runtime.send('Analyst', 'find');
    expect(seen).toEqual([]);
    expect(
      events.find((event) => event.type === 'persona:capability')
    ).toMatchObject({ outcome: 'invalid-arguments', bound: { region: 'Eu' } });
  });

  it('shares one memory between calls of different members', async () => {
    const { runtime } = build({
      source: ANALYST,
      handlers: { search: async () => ({ hits: [] }) },
    });
    expect(Object.keys(runtime.getInstances())).toEqual(['Analyst']);
    runtime.activate('Analyst');
    await runtime.send(
      'Analyst',
      'eu question',
      {},
      { args: { region: 'Eu' } }
    );
    await runtime.send(
      'Analyst',
      'us question',
      {},
      { args: { region: 'Us' } }
    );
    expect(memoryOf(runtime, 'Analyst')).toEqual([
      'eu question',
      'answer 0',
      'us question',
      'answer 1',
    ]);
  });
});

describe('the audit journals the variant, the refusal and the routing (D9)', () => {
  it('journals persona:variant-selected per message, entity the instance key', async () => {
    const { runtime, journal } = build({ source: REVIEWER });
    runtime.activate('Reviewer');
    await runtime.send(
      'Reviewer',
      'x',
      {},
      {
        args: { language: 'Python', rigor: 'Audit' },
      }
    );
    const selected = journal().filter(
      (entry) => entry.type === 'persona:variant-selected'
    );
    expect(selected).toEqual([
      expect.objectContaining({
        entity: 'Reviewer[language=Python,rigor=Audit]',
        data: expect.objectContaining({
          declared: 'Reviewer',
          bindings: { language: 'Python', rigor: 'Audit' },
          promptDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
        }),
      }),
    ]);
  });

  it('journals router:selected once per sendVia, under the target', async () => {
    const { runtime, journal } = build({ source: REVIEWER });
    runtime.activate('Reviewer');
    for (const topic of ['python', 'pyhton', 'other']) {
      await runtime.sendVia(
        'ReviewDesk',
        'x',
        { topic },
        {
          args: { rigor: 'Quick' },
        }
      );
    }
    const routed = journal().filter(
      (entry) => entry.type === 'router:selected'
    );
    expect(routed.map((entry) => entry.entity)).toEqual([
      'Reviewer',
      'Reviewer',
      'Reviewer',
    ]);
  });

  it('validates sendVia arguments against the chosen target', async () => {
    const { runtime, provider } = build({ source: REVIEWER });
    runtime.activate('Reviewer');
    const refused = await runtime.sendVia(
      'ReviewDesk',
      'x',
      { topic: 'python' },
      {
        args: { rigor: 'audit' },
      }
    );
    expect(refused.ok).toBe(false);
    expect(provider.requests).toEqual([]);
  });
});

describe('a hot swap keeps, creates and retires instances by key (D10)', () => {
  const swapped = (languages: string, rigorAsArgument = false) =>
    program(`
enum Language { ${languages} }
enum Rigor { Quick = "a quick pass", Audit = "a line-by-line audit" }
persona Reviewer {
  param language: Language = Language.TypeScript
  param rigor: Rigor = Rigor.Quick
  intent: \`Review \${language} code${rigorAsArgument ? '' : ' with ${rigor}'}\`
  ${rigorAsArgument ? 'fn note(text: String, rigor: Rigor = rigor) -> { ok: Bool }' : ''}
}`);

  it('keeps a key with its memory, creates one empty, retires one with its state', async () => {
    const { runtime, events } = build({
      source: `
enum Language { TypeScript = "TypeScript", Python = "Python", Go = "Go" }
enum Rigor { Quick = "a quick pass", Audit = "a line-by-line audit" }
persona Reviewer {
  param language: Language = Language.TypeScript
  param rigor: Rigor = Rigor.Quick
  intent: \`Review \${language} code with \${rigor}\`
}`,
      audit: false,
    });
    runtime.activate('Reviewer');
    await runtime.send('Reviewer', 'py', {}, { args: { language: 'Python' } });
    await runtime.send('Reviewer', 'go', {}, { args: { language: 'Go' } });

    runtime.load(
      swapped('TypeScript = "TypeScript", Python = "Python", Rust = "Rust"')
    );

    const instances = runtime.getInstances();
    expect(memoryOf(runtime, 'Reviewer[language=Python,rigor=Quick]')).toEqual([
      'py',
      'answer 0',
    ]);
    expect(
      instances['Reviewer[language=Rust,rigor=Quick]']!.getState()
    ).toMatchObject({
      active: true,
      memory: expect.objectContaining({ shortTerm: [] }),
    });
    expect(instances['Reviewer[language=Go,rigor=Quick]']).toBeUndefined();
    expect(
      runtime
        .getRetiredInstances()
        .get('Reviewer[language=Go,rigor=Quick]')
        ?.shortTermMemory.map((message) => message.content)
    ).toEqual(['go', 'answer 0']);
    const swap = events.find((event) => event.type === 'persona:swapped');
    expect(swap).toMatchObject({
      instances: {
        retired: [
          'Reviewer[language=Go,rigor=Quick]',
          'Reviewer[language=Go,rigor=Audit]',
        ],
        created: [
          'Reviewer[language=Rust,rigor=Quick]',
          'Reviewer[language=Rust,rigor=Audit]',
        ],
      },
    });
    expect(
      events.some(
        (event) =>
          event.type === 'persona:deactivated' &&
          event.persona.name === 'Reviewer[language=Go,rigor=Quick]'
      )
    ).toBe(true);
  });

  it('refuses a swap that changes a parameter class, changing nothing', () => {
    const { runtime } = build({
      source: `
enum Language { TypeScript = "TypeScript", Python = "Python" }
enum Rigor { Quick = "a quick pass", Audit = "a line-by-line audit" }
persona Reviewer {
  param language: Language = Language.TypeScript
  param rigor: Rigor = Rigor.Quick
  intent: \`Review \${language} code with \${rigor}\`
}`,
      handlers: { note: async () => ({ ok: true }) },
      audit: false,
    });
    const before = Object.keys(runtime.getInstances());
    const next = swapped('TypeScript = "TypeScript", Python = "Python"', true);
    const persona = next.statements.find(
      (statement): statement is AST.PersonaDeclaration =>
        statement.kind === 'PersonaDeclaration'
    )!;
    expect(() => runtime.load(next)).toThrow(
      /makes parameter 'rigor' a function parameter, and it was an identity one/
    );
    expect(Object.keys(runtime.getInstances())).toEqual(before);
    void persona;
  });
});

describe('workflows bind parameters, after checking the input (D7)', () => {
  const WORKFLOW = `${REVIEWER}
workflow Review {
  input: { code: String, language: Language }
  steps: Reviewer(language: input.language, rigor: Rigor.Audit)
}
workflow Open {
  steps: Reviewer
}`;

  it('runs the variant the step and the input choose', async () => {
    const { runtime, provider } = build({ source: WORKFLOW });
    runtime.activate('Reviewer');
    const run = await runtime.runWorkflow('Review', {
      code: 'x = 1',
      language: 'Python',
    });
    expect(run.ok).toBe(true);
    expect(provider.requests.map((request) => request.persona)).toEqual([
      'Reviewer[language=Python,rigor=Audit]',
    ]);
  });

  it.each([
    ['a value outside the enum', { code: 'x', language: 'python' }],
    ['a missing field', { code: 'x' }],
    ['an undeclared field', { code: 'x', language: 'Python', extra: 1 }],
    ['a string for an object', 'just text'],
  ])('refuses %s before step 1', async (_, input) => {
    const { runtime, provider } = build({ source: WORKFLOW });
    runtime.activate('Reviewer');
    const run = await runtime.runWorkflow('Review', input);
    expect(run.ok).toBe(false);
    expect((run as { error: { code?: string } }).error.code).toBe(
      'WORKFLOW_INPUT_REFUSED'
    );
    expect(provider.requests).toEqual([]);
  });

  it('binds an open parameter from the run arguments', async () => {
    const { runtime, provider } = build({ source: WORKFLOW });
    runtime.activate('Reviewer');
    const run = await runtime.runWorkflow('Open', 'review', {
      args: { language: 'Go', rigor: 'Quick' },
    });
    expect(run.ok).toBe(true);
    expect(provider.requests[0]!.persona).toBe(
      'Reviewer[language=Go,rigor=Quick]'
    );
  });

  it.each([
    ['a missing required parameter', undefined],
    ['an argument no step declares', { rigor: 'Quick', nope: 'x' }],
    ['a member that is not one', { rigor: 'quick' }],
  ])('refuses %s before step 1', async (_, args) => {
    const { runtime, provider } = build({ source: WORKFLOW });
    runtime.activate('Reviewer');
    const run = await runtime.runWorkflow('Open', 'review', {
      ...(args === undefined ? {} : { args }),
    });
    expect(run.ok).toBe(false);
    expect((run as { error: { code?: string } }).error.code).toBe(
      'ARGUMENT_REFUSED'
    );
    expect(provider.requests).toEqual([]);
  });
});

describe('a team runs a member with parameters as its default variant', () => {
  it('uses the defaults', async () => {
    const { runtime, provider } = build({
      source: `${ENUMS}persona R {
  param language: Language = Language.Go
  intent: \`Review \${language}\`
}
persona Q { intent: "q" }
team T { members: [R, Q] }`,
      audit: false,
    });
    runtime.activateTeam('T');
    const answered = await runtime.sendToTeam('T', 'x');
    expect(answered.ok).toBe(true);
    expect(provider.requests.map((request) => request.persona)).toContain(
      'R[language=Go]'
    );
    expect(
      (await runtime.sendToTeam('T', 'x', {}, { args: { language: 'Go' } })).ok
    ).toBe(false);
  });

  itByHost('refuses at load a member whose parameter has no default', () => {
    expect(() =>
      build({
        source: `${ENUMS}persona R {
  param language: Language
  intent: \`Review \${language}\`
}
team T { members: [R] }`,
        audit: false,
      })
    ).toThrow(/E_SEMANTIC_153/);
  });
});
