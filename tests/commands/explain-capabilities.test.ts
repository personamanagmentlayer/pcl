/**
 * `pcl explain` says which code each tool runs and where it came from
 * (ADR-040): an inherited `search` and an override of it are one tool, two
 * implementations, two files — and an operator reading a persona has to see
 * which one this persona runs.
 */

import { parseCommand } from '../../src/commands';
import { createRuntime } from '../../src/runtime';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import type { CapabilityHandler } from '../../src/runtime/capabilities';
import { parseAnalysed } from '../helpers/analysed';

const SOURCE = `
interface Searchable { fn search(q: String) -> { hits: Array<String> } }
persona Librarian implements Searchable { intent: "lend" }
persona Archivist implements Searchable {
  intent: "keep"
  fn search(q: String) -> { hits: Array<String> }
}
`;

async function explain(name: string) {
  const parsed = parseAnalysed(SOURCE);
  if (!parsed.ok) throw new Error('parse');
  const runtime = createRuntime({
    capabilities: new Map<string, CapabilityHandler>([
      ['Searchable::search', async () => ({ hits: [] })],
      ['Archivist::search', async () => ({ hits: [] })],
    ]),
  });
  runtime.setDefaultProvider(new ScriptedProvider({ script: {} }));
  runtime.load(parsed.value.program);
  const command = parseCommand(`/persona explain ${name}`);
  if (!command.ok) throw new Error('command');
  return runtime.execute(command.value);
}

describe('explain shows which implementation each tool runs', () => {
  it('names the interface a tool is inherited from, its key and its file', async () => {
    const result = await explain('Librarian');
    expect(result.ok).toBe(true);
    expect(result.summary).toContain(
      'search → Searchable::search (interface Searchable) — capabilities/Searchable/search.*'
    );
    expect(result.data).toMatchObject({
      capabilityImplementations: [
        {
          tool: 'search',
          key: 'Searchable::search',
          origin: 'interface Searchable',
          file: 'capabilities/Searchable/search.*',
        },
      ],
    });
  });

  it('says what an override redefines', async () => {
    const result = await explain('Archivist');
    expect(result.summary).toContain(
      'search → Archivist::search (own, redefines Searchable::search)'
    );
  });
});
