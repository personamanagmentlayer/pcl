/**
 * `pcl explain` prints the effective access surface (ADR-015 — the DevX and
 * UI/UX conditions of its approval): a table of kind, rule, effect, mode,
 * predicate, resolver and origin, denies first, inherited rules attributed —
 * and says so plainly when a persona with capabilities declares no access.
 */

import { parseCommand } from '../../src/commands';
import {
  createRuntime,
  ResolverRegistry,
  VerifierRegistry,
} from '../../src/runtime';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import type { CapabilityHandler } from '../../src/runtime/capabilities';
import { parseAnalysed } from '../helpers/analysed';

const SOURCE = `
capability ReadFile {
  input { path: Path<read> }
  output { text: String }
}
capability Note {
  input { text: String }
  output { ok: Bool }
}
persona Base {
  intent: "Boundary"
  access {
    path {
      platform: posix
      allow read under "/srv/project" as project_read
      deny under "/srv/project/.git" as no_git
    }
  }
}
persona Reader extends Base {
  intent: "Read the project"
  capabilities: [ReadFile]
  access {
    path { platform: posix  allow read under "/srv/project/docs" as docs }
    topic { vocabulary ["docs", "code"] }
    subject: verified_by "scope.in" on_request
  }
}
persona Plain {
  intent: "No access declared"
  capabilities: [Note]
}
`;

async function explain(name: string) {
  const parsed = parseAnalysed(SOURCE);
  if (!parsed.ok) throw new Error('parse');
  const runtime = createRuntime({
    capabilities: new Map<string, CapabilityHandler>([
      ['ReadFile', async () => ({ text: 'x' })],
      ['Note', async () => ({ ok: true })],
    ]),
    verifiers: new VerifierRegistry([
      { id: 'scope.in', run: async () => ({ status: 'pass' as const }) },
    ]),
    resolvers: new ResolverRegistry(),
  });
  runtime.setDefaultProvider(
    new ScriptedProvider({ script: { '*': [{ content: 'ok' }] } })
  );
  runtime.load(parsed.value.program);
  const command = parseCommand(`/persona explain ${name}`);
  if (!command.ok) throw new Error('command');
  return runtime.execute(command.value);
}

describe('explain shows what a persona may touch', () => {
  it('a table, denies first, the inherited rule attributed to its ancestor', async () => {
    const result = await explain('Reader');
    const lines = result.summary.split('\n');
    const header = lines.findIndex((line) =>
      line.includes('access (decided before a capability runs')
    );
    expect(header).toBeGreaterThan(-1);
    expect(lines[header + 1]).toMatch(
      /kind\s+rule\s+effect\s+mode\s+predicate\s+resolver\s+origin/
    );
    expect(lines[header + 3]).toMatch(
      /path\s+no_git\s+deny\s+read, write\s+under "\/srv\/project\/\.git"\s+-\s+inherited from Base/
    );
    expect(lines[header + 4]).toMatch(
      /path\s+docs\s+allow\s+read\s+under "\/srv\/project\/docs"\s+-\s+own/
    );
    // The parent's wider allow is not in the effective surface: it narrowed.
    expect(result.summary).not.toContain('project_read');
    expect(result.summary).toContain(
      'request scope: verified by scope.in before any provider call (docs, code)'
    );
    expect(result.data).toMatchObject({
      accessRules: 2,
      requestScope: ['scope.in'],
    });
  });

  it('a persona with capabilities and no access is said to refuse every resource argument', async () => {
    const result = await explain('Plain');
    expect(result.summary).toContain(
      'access:      (none declared — every resource-typed argument is refused)'
    );
    expect(result.data).toMatchObject({ accessRules: 0, requestScope: [] });
  });
});
