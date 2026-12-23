/**
 * ADR-044 D7, D12 — `explain` on a template and on its agents.
 *
 * A template has no instance of its own: `explain` states its family — the
 * intent with each slot a typed hole — its slots, and what is decided at
 * compile time and what is not, status applied. An agent is explained as
 * any persona, with the template it was instantiated from. No other
 * agent's value appears in a template's explanation.
 */

import { CommandExecutor, parseCommand } from '../../src/commands';
import { createAuditLog } from '../../src/audit';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { createRuntime, type Runtime } from '../../src/runtime';
import { MemorySink } from '../audit/helpers';
import { parseAnalysed } from '../helpers/analysed';

const SOURCE = `persona Concierge {
  slot customer: Name(max: 48)
  slot tenant: Identifier(max: 16)
  intent: \`Assist the customers of \${customer} (\${tenant})\`
}
`;

function host(): Runtime {
  const runtime = createRuntime({
    audit: createAuditLog({
      sink: new MemorySink(),
      subjectSalt: 'a-salt-of-sixteen-bytes+',
    }),
  });
  runtime.setDefaultProvider(
    new ScriptedProvider({ script: { '*': [{ content: 'ok' }] } })
  );
  const parsed = parseAnalysed(SOURCE);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  runtime.load(parsed.value.program);
  return runtime;
}

async function run(executor: CommandExecutor, line: string) {
  const parsed = parseCommand(line);
  if (!parsed.ok) throw new Error(`does not parse: ${line}`);
  return executor.execute(parsed.value);
}

describe('explain on a template', () => {
  it('states the family, each slot, and what compile time decides — applied', async () => {
    const runtime = host();
    runtime.instantiate('Concierge', 'acme', {
      customer: 'Acme Corp',
      tenant: 'acme',
    });
    const result = await run(
      new CommandExecutor(runtime),
      '/persona explain Concierge'
    );
    expect(result.ok).toBe(true);
    const lines = result.summary.split('\n');
    expect(lines[0]).toBe(
      'Concierge — template, instantiated by the host — applied'
    );
    expect(result.summary).toContain(
      'family:      Assist the customers of ⟨customer: Name, ≤ 48 chars, ≤ 8 words⟩ (⟨tenant: Identifier, ≤ 16 chars⟩)'
    );
    expect(result.summary).toContain(
      'slot:        customer: Name, ≤ 48 chars, ≤ 8 words — filled once per agent, never in the file'
    );
    expect(result.summary).toContain(
      'slot:        tenant: Identifier, ≤ 16 chars — filled once per agent, never in the file'
    );
    expect(result.summary).toContain(
      'not decided at compile time: the exact words the host places in each hole'
    );
    expect(result.summary).toContain('bounded, not injection-proof');
    // A template's explanation shows no agent's value.
    expect(result.summary).not.toContain('Acme Corp');
  });

  it('explains an agent with the template it came from', async () => {
    const runtime = host();
    runtime.instantiate('Concierge', 'acme', {
      customer: 'Acme Corp',
      tenant: 'acme',
    });
    const result = await run(
      new CommandExecutor(runtime),
      '/persona explain acme'
    );
    expect(result.ok).toBe(true);
    expect(result.summary.split('\n')[0]).toBe(
      'acme — Assist the customers of Acme Corp (acme)'
    );
    expect(result.summary).toContain(
      "agent of:    Concierge — its slots fixed when the host instantiated it, its permissions exactly the template's (ADR-044)"
    );
  });
});
