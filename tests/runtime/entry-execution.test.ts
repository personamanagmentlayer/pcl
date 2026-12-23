/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — executeEntry: the one way a server runs a persona, team or workflow
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Every rule the MCP server and the HTTP route rely on, against a real
 * runtime and a scripted provider: program entries only, activation only
 * where needed (a locked persona runs), cancellation down to the provider,
 * no placeholder as an answer (a team included), no provider text to the
 * caller, and counts collected per call — concurrent calls kept apart.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  ScriptedProvider,
  type Script,
} from '../../src/eval/scripted-provider';
import { createAuditLog } from '../../src/audit';
import { MemorySink } from '../audit/helpers';
import { createRuntime, type Runtime } from '../../src/runtime';
import { executeEntry } from '../../src/runtime/entry-execution';
import type { GenerationRequest } from '../../src/runtime/providers';
import { parseAnalysed } from '../helpers/analysed';

const PROGRAM = `
persona Writer { intent: "Write" }
persona Critic { intent: "Critique" }
persona Sealed { intent: "Answer within the seal" lock: "production seal" }
persona Concierge {
  slot customer: Name(max: 48)
  intent: \`Assist the customers of \${customer}\`
}
team Review { members: [Writer, Critic] merge: chain }
workflow Draft { steps: Writer -> Critic }
`;

function runtimeWith(
  script: Script | null,
  source = PROGRAM
): { runtime: Runtime; provider: ScriptedProvider | null } {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  // Instantiating an agent needs a keyed audit log (ADR-044 D9).
  const runtime = createRuntime({
    audit: createAuditLog({
      sink: new MemorySink(),
      subjectSalt: 'a-host-salt-of-at-least-16-bytes',
    }),
  });
  const provider = script === null ? null : new ScriptedProvider({ script });
  if (provider !== null) runtime.setDefaultProvider(provider);
  runtime.load(parsed.value.program);
  return { runtime, provider };
}

describe('a persona', () => {
  it('answers with its output, usage, model, events and prompt digest', async () => {
    const { runtime } = runtimeWith({ Writer: [{ content: 'a haiku' }] });

    const result = await executeEntry(runtime, {
      kind: 'persona',
      name: 'Writer',
      input: 'write',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.output).toBe('a haiku');
    expect(result.value.usage.total).toBeGreaterThan(0);
    expect(result.value.model).toBe('scripted');
    expect(result.value.promptDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(result.value.events.map((event) => event.type)).toContain(
      'persona:response'
    );
    // Counts, never content.
    expect(JSON.stringify(result.value.events)).not.toContain('a haiku');
  });

  it('runs a locked persona, which is active from load and refuses activate()', async () => {
    const { runtime } = runtimeWith({ Sealed: [{ content: 'sealed answer' }] });

    const result = await executeEntry(runtime, {
      kind: 'persona',
      name: 'Sealed',
      input: 'hello',
    });

    expect(result.ok && result.value.output).toBe('sealed answer');
  });

  it('answers "not found" for a template and for an agent, as for a name nothing declares', async () => {
    const { runtime } = runtimeWith({ '*': [{ content: 'x' }] });
    expect(
      runtime.instantiate('Concierge', 'acme', { customer: 'Acme' }).ok
    ).toBe(true);

    for (const name of ['Concierge', 'acme', 'Nobody']) {
      const result = await executeEntry(runtime, {
        kind: 'persona',
        name,
        input: 'hello',
      });
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.error.code).toBe('ENTRY_NOT_FOUND');
      expect(result.error.message).toBe(`Persona not found: ${name}`);
    }
  });

  it('refuses a persona without a provider before anything runs', async () => {
    const { runtime } = runtimeWith(null);

    const result = await executeEntry(runtime, {
      kind: 'persona',
      name: 'Writer',
      input: 'hello',
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('NO_PROVIDER');
    expect(result.error.message).not.toContain('Response to:');
  });
});

describe('a team', () => {
  it('runs as a chain and answers with the last link', async () => {
    const { runtime } = runtimeWith({
      Writer: [{ content: 'draft' }],
      Critic: [{ content: 'reviewed draft' }],
    });

    const result = await executeEntry(runtime, {
      kind: 'team',
      name: 'Review',
      input: 'write',
    });

    expect(result.ok && result.value.output).toBe('reviewed draft');
  });

  it('is refused before any member is called when one member has no provider', async () => {
    const { runtime } = runtimeWith(null);
    const writerOnly = new ScriptedProvider({
      script: { Writer: [{ content: 'draft' }] },
    });
    runtime.setPersonaProvider('Writer', writerOnly);

    const result = await executeEntry(runtime, {
      kind: 'team',
      name: 'Review',
      input: 'write',
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('NO_PROVIDER');
    // Refused before spending: the member that had a provider was not called.
    expect(writerOnly.requests).toHaveLength(0);
  });

  it('refuses arguments, which a team never binds', async () => {
    const { runtime } = runtimeWith({});
    const result = await executeEntry(runtime, {
      kind: 'team',
      name: 'Review',
      input: 'x',
      args: { language: 'Python' },
    });
    expect(!result.ok && result.error.code).toBe('ENTRY_INVALID');
  });
});

describe('a workflow', () => {
  it('runs and answers with its output', async () => {
    const { runtime } = runtimeWith({
      Writer: [{ content: 'draft' }],
      Critic: [{ content: 'approved' }],
    });

    const result = await executeEntry(runtime, {
      kind: 'workflow',
      name: 'Draft',
      input: 'write',
    });

    expect(result.ok && result.value.output).toBe('approved');
    expect(result.ok && result.value.usage.total).toBeGreaterThan(0);
  });
});

describe('failures reach the caller as a code, and the log in full (B9/G5)', () => {
  it('never hands the provider’s own text to the caller', async () => {
    const logged: string[] = [];
    const { runtime } = runtimeWith({
      Writer: [{ error: 'upstream says: key sk-SECRET is revoked' }],
    });

    const result = await executeEntry(
      runtime,
      { kind: 'persona', name: 'Writer', input: 'hello' },
      { log: (line) => logged.push(line) }
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('PROVIDER_INVOCATION');
    expect(result.error.message).toBe('The model provider failed to answer.');
    expect(JSON.stringify(result.error)).not.toContain('sk-SECRET');
    expect(logged.join('\n')).toContain('sk-SECRET');
  });

  it('keeps the message of a refusal written for the caller', async () => {
    const { runtime } = runtimeWith(
      { '*': [{ content: 'x' }] },
      `enum Language { Python = "Python", Go = "Go" }
persona Coder {
  param language: Language = Language.Python
  intent: \`Write \${language}\`
}`
    );

    const result = await executeEntry(runtime, {
      kind: 'persona',
      name: 'Coder',
      input: 'code',
      args: { language: 'Cobol' },
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('ARGUMENT_REFUSED');
    expect(result.error.message).toContain('parameter "language"');
    expect(result.error.message).not.toContain('Cobol');
  });

  it('refuses malformed request metadata without echoing the key', async () => {
    const { runtime } = runtimeWith({});
    const result = await executeEntry(runtime, {
      kind: 'persona',
      name: 'Writer',
      input: 'x',
      request: { '<script>': 1 },
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('ENTRY_INVALID');
    expect(result.error.message).not.toContain('<script>');
  });
});

describe('cancellation reaches the provider', () => {
  it('aborts the provider call and reports a cancellation', async () => {
    const { runtime } = runtimeWith(null, 'persona Writer { intent: "Write" }');
    const seen: boolean[] = [];
    const provider = new ScriptedProvider({ script: {} });
    provider.generateResponse = (request: GenerationRequest) =>
      new Promise((_resolve, reject) => {
        request.signal?.addEventListener('abort', () => {
          seen.push(true);
          reject(new Error('aborted'));
        });
      });
    runtime.setDefaultProvider(provider);
    const controller = new AbortController();

    const pending = executeEntry(
      runtime,
      { kind: 'persona', name: 'Writer', input: 'x' },
      { signal: controller.signal }
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    const result = await pending;

    expect(seen).toEqual([true]);
    expect(!result.ok && result.error.code).toBe('WORKFLOW_CANCELLED');
  });
});

describe('counts are collected per call', () => {
  it('keeps two concurrent calls on one runtime apart, and unsubscribes after', async () => {
    const { runtime } = runtimeWith({
      Writer: [{ content: 'w' }],
      Critic: [{ content: 'c' }],
    });
    const handlers = (runtime as unknown as { eventHandlers: Set<unknown> })
      .eventHandlers;
    const before = handlers.size;

    const [writer, critic] = await Promise.all([
      executeEntry(runtime, { kind: 'persona', name: 'Writer', input: 'a' }),
      executeEntry(runtime, { kind: 'persona', name: 'Critic', input: 'b' }),
    ]);

    const personasIn = (result: typeof writer) =>
      new Set(
        result.ok ? result.value.events.map((event) => event.data.persona) : []
      );
    expect([...personasIn(writer)].filter(Boolean)).toEqual(['Writer']);
    expect([...personasIn(critic)].filter(Boolean)).toEqual(['Critic']);
    expect(handlers.size).toBe(before);
  });
});
