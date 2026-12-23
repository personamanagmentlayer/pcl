/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Project code runs only once journalled: hooks and custom merges (ADR-029)
 *
 * A hook and a `merge: custom(Name)` strategy run code from the project's
 * `capabilities/` folder, as a capability does. Each is journalled before it
 * runs and does not run when its entry cannot be written.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { createAuditLog, parseEntry } from '../../src/audit';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import {
  createPersona,
  createRuntime,
  createTeam,
  type Message,
  type PersonaInstance,
  type Response,
} from '../../src/runtime';
import { AuditUnavailableError } from '../../src/runtime/workflow/errors';
import { MemorySink } from './helpers';
import { parseAnalysed } from '../helpers/analysed';

const message = (content: string): Message => ({
  id: 'm1',
  from: 'test',
  to: null,
  content,
  metadata: {},
  timestamp: new Date(),
});

const kinds = (sink: MemorySink) =>
  sink.read(1).map((line) => {
    const entry = parseEntry(line)!;
    return `${entry.kind}:${entry.type}`;
  });

describe('a hook', () => {
  const PROGRAM = `capability said { input { persona: String, content: String } output { ok: Bool } }
persona W {
  intent: "watched"
  capabilities: [said]
  @onMessage(said)
}`;

  function build() {
    const parsed = parseAnalysed(PROGRAM);
    if (!parsed.ok) throw new Error('parse');
    expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
    const sink = new MemorySink();
    let calls = 0;
    const runtime = createRuntime({
      audit: createAuditLog({ sink, level: 'standard' }),
      capabilities: new Map([
        [
          'said',
          async () => {
            calls++;
            return { ok: true };
          },
        ],
      ]),
    });
    runtime.setDefaultProvider(
      new ScriptedProvider({ script: { W: [{ content: 'ok' }] } })
    );
    runtime.load(parsed.value.program);
    return { runtime, sink, calls: () => calls };
  }

  it('is journalled before it runs', async () => {
    const h = build();
    await h.runtime.getPersona('W')!.process(message('hello'));
    const journal = kinds(h.sink);
    expect(h.calls()).toBe(1);
    expect(journal.indexOf('intent:hook')).toBeGreaterThan(0);
    expect(journal.indexOf('intent:hook')).toBeLessThan(
      journal.indexOf('event:hook:invoked')
    );
  });

  it('a pre hook that cannot be journalled does not run, and closes the flow with AUDIT_UNAVAILABLE', async () => {
    const h = build();
    h.sink.failAppends = true;
    await expect(
      h.runtime.getPersona('W')!.process(message('hello'))
    ).rejects.toBeInstanceOf(AuditUnavailableError);
    expect(h.calls()).toBe(0);
  });
});

describe('a custom merge strategy', () => {
  function member(name: string, content: string): PersonaInstance {
    // With a provider, as any member that can answer: a team refuses a member
    // without one before calling anyone. `process` is replaced below.
    const instance = createPersona(
      name,
      name,
      { intent: name },
      new ScriptedProvider({ script: {} })
    );
    instance.process = async (): Promise<Response> => ({
      id: `${name}-r`,
      personaId: name,
      content,
      confidence: { value: 0.5, source: 'override', basis: 'test' },
      metadata: {},
      timestamp: new Date(),
    });
    return instance;
  }

  function build() {
    const sink = new MemorySink();
    const runtime = createRuntime({
      audit: createAuditLog({ sink, level: 'standard' }),
    });
    let calls = 0;
    const members = [member('Analyst', 'A says'), member('Critic', 'C says')];
    const team = createTeam(
      'panel-id',
      'Panel',
      members,
      { mergeMode: 'custom', mergeStrategy: 'Synthesize' },
      undefined,
      new Map([
        [
          'Synthesize',
          async () => {
            calls++;
            return { content: 'merged', attribution: ['Analyst'] };
          },
        ],
      ])
    );
    runtime.registerTeam(team);
    return { team, members, sink, calls: () => calls };
  }

  it('is journalled before it runs', async () => {
    const h = build();
    const response = await h.team.process(message('q'), h.members);
    expect(response.content).toBe('merged');
    const journal = kinds(h.sink);
    expect(journal.indexOf('intent:custom-merge')).toBeGreaterThan(0);
    expect(journal.indexOf('intent:custom-merge')).toBeLessThan(
      journal.indexOf('event:team:custom-merge')
    );
  });

  it('does not run when its entry cannot be written', async () => {
    const h = build();
    h.sink.failAppends = true;
    await expect(h.team.process(message('q'), h.members)).rejects.toMatchObject(
      {
        code: 'AUDIT_UNAVAILABLE',
      }
    );
    expect(h.calls()).toBe(0);
  });
});
