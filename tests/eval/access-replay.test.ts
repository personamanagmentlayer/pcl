/**
 * `pcl eval` replays a persona with access rules offline (ADR-015 D6 with
 * ADR-013 D9): a resolver is I/O on the host, so a replay scripts its
 * verdict exactly as it scripts verifiers and capabilities — deterministic,
 * no key, no `realpath`, no DNS. An unscripted resolver fails at load; a
 * scripted failure denies.
 */

import { parseEvalSuite, runEvalCase, type EvalCase } from '../../src/eval';

const SOURCE = `
capability WriteFile {
  input { path: Path<write>, text: String }
  output { ok: Bool }
}
persona Writer {
  intent: "Write the report"
  capabilities: [WriteFile]
  access {
    path {
      platform: posix
      allow write under "/srv/out" resolve_with "fs.inside" as out
    }
  }
}
workflow Report { steps: Writer }
`;

const caseWith = (overrides: Partial<EvalCase>): EvalCase => ({
  name: 'report',
  source: SOURCE,
  workflow: 'Report',
  input: 'write it',
  script: {
    Writer: [
      {
        toolCalls: [
          {
            name: 'WriteFile',
            arguments: { path: '/srv/out/r.txt', text: 'x' },
          },
        ],
      },
      { content: 'written' },
    ],
  },
  capabilities: { WriteFile: [{ result: { ok: true } }] },
  expect: { status: 'completed', output: { equals: 'written' } },
  ...overrides,
});

describe('a replay scripts resolver verdicts', () => {
  it('an allow verdict lets the scripted capability run', async () => {
    const result = await runEvalCase(
      caseWith({ resolvers: { 'fs.inside': [{ verdict: 'allow' }] } })
    );
    expect(result.failures).toEqual([]);
    expect(result.passed).toBe(true);
  });

  it('a deny verdict refuses before the capability runs: its script is never consumed', async () => {
    const result = await runEvalCase(
      caseWith({
        resolvers: { 'fs.inside': [{ verdict: 'deny' }] },
        expect: {
          status: 'completed',
          output: { equals: 'written' },
          eventCounts: { 'persona:access': 1 },
        },
      })
    );
    expect(result.failures).toEqual([]);
  });

  it('is reproducible', async () => {
    const one = caseWith({
      resolvers: { 'fs.inside': [{ verdict: 'allow' }] },
    });
    const [a, b] = await Promise.all([runEvalCase(one), runEvalCase(one)]);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('an unscripted resolver fails at load, as against a host that registered none', async () => {
    const result = await runEvalCase(caseWith({}));
    expect(result.passed).toBe(false);
    expect(result.failures.join('\n')).toMatch(
      /load: .*resolved by "fs.inside", which no source provides/
    );
  });

  it('the suite schema accepts resolvers and refuses an unknown verdict field', async () => {
    const plain = caseWith({});
    const suite = await parseEvalSuite(
      {
        name: 's',
        cases: [
          { ...plain, resolvers: { 'fs.inside': [{ verdict: 'allow' }] } },
        ],
      },
      '.'
    );
    expect(suite.cases[0]!.resolvers).toEqual({
      'fs.inside': [{ verdict: 'allow' }],
    });
    await expect(
      parseEvalSuite(
        {
          name: 's',
          cases: [
            {
              ...plain,
              resolvers: { 'fs.inside': [{ verdict: 'allow', path: '/x' }] },
            },
          ],
        },
        '.'
      )
    ).rejects.toThrow(/Invalid evaluation suite/);
  });
});
