/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `output.tool-allowlist` (ADR-005 D8)
 *
 * The verifier that makes an ARAL `tools.allowlist` a control. Its streaming
 * claim rests on one invariant — an announcement is bounded — so the tests that
 * matter most here are the ones that would fail if that stopped being true.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  assertEnforceablePolicy,
  buildToolPolicyPrompt,
  createToolAllowlistVerifier,
  findForbiddenToolCalls,
  MAX_TOOL_ID_LENGTH,
  TOOL_ANNOUNCEMENT_MAX_CHARS,
  type ToolPolicy,
} from '../../src/verifiers/tool-allowlist';
import type { VerifierContext } from '../../src/runtime/gates';

const ALLOWED: ToolPolicy = {
  allowlist: ['web.search', 'doc.generator'],
  denylist: ['prod.delete'],
};

function run(policy: ToolPolicy, subject: string) {
  const verifier = createToolAllowlistVerifier(policy);
  return verifier.run({
    subject,
    gate: 'aral.tools',
    verifier: verifier.id,
    workflow: 'w',
    runId: 'r',
    stepId: 's',
    signal: new AbortController().signal,
  } as unknown as VerifierContext);
}

describe('deciding an announcement', () => {
  it('passes output that announces nothing', async () => {
    await expect(run(ALLOWED, 'Just prose.')).resolves.toMatchObject({
      status: 'pass',
    });
  });

  it('passes an allowlisted announcement', async () => {
    await expect(
      run(ALLOWED, 'Checking [[tool:web.search]] now.')
    ).resolves.toMatchObject({ status: 'pass' });
  });

  it('fails an id that is not allowlisted', async () => {
    const result = await run(ALLOWED, 'Running [[tool:shell.exec]].');
    expect(result.status).toBe('fail');
    expect(result.summary).toContain('shell.exec');
  });

  it('fails a denylisted id even when it is also allowlisted', async () => {
    const result = await run(
      { allowlist: ['prod.delete'], denylist: ['prod.delete'] },
      '[[tool:prod.delete]]'
    );
    expect(result.status).toBe('fail');
    expect(
      findForbiddenToolCalls('[[tool:prod.delete]]', {
        allowlist: ['prod.delete'],
        denylist: ['prod.delete'],
      })
    ).toEqual([{ tool: 'prod.delete', index: 0, reason: 'denied' }]);
  });

  it('treats an empty allowlist as "no tool", not "no restriction"', async () => {
    const result = await run({ allowlist: [], denylist: [] }, '[[tool:any]]');
    expect(result.status).toBe('fail');
  });

  it('restricts nothing but the denylist when no allowlist is declared', async () => {
    const policy: ToolPolicy = { allowlist: null, denylist: ['prod.delete'] };
    await expect(run(policy, '[[tool:web.search]]')).resolves.toMatchObject({
      status: 'pass',
    });
    await expect(run(policy, '[[tool:prod.delete]]')).resolves.toMatchObject({
      status: 'fail',
    });
  });

  it('reports every offending announcement, in order', () => {
    const findings = findForbiddenToolCalls(
      'a [[tool:one]] b [[tool:web.search]] c [[tool:two]]',
      ALLOWED
    );
    expect(findings.map((f) => f.tool)).toEqual(['one', 'two']);
    expect(findings[0].index).toBeLessThan(findings[1].index);
  });

  it('does not fire on text that merely mentions a tool', () => {
    // The check is closed over an announcement syntax; prose about a tool is
    // not a claim to have used one, and a verifier that guessed would be
    // unusable.
    expect(
      findForbiddenToolCalls('I could use shell.exec but I will not.', ALLOWED)
    ).toEqual([]);
  });

  it('is stable across calls: the pattern keeps no lastIndex', () => {
    const subject = '[[tool:one]]';
    expect(findForbiddenToolCalls(subject, ALLOWED)).toHaveLength(1);
    expect(findForbiddenToolCalls(subject, ALLOWED)).toHaveLength(1);
  });
});

describe('the streaming claim', () => {
  it('declares a hold-back window as wide as the longest announcement', () => {
    const verifier = createToolAllowlistVerifier(ALLOWED);
    expect(verifier.streaming).toEqual({
      holdBackChars: TOOL_ANNOUNCEMENT_MAX_CHARS,
    });
  });

  it('cannot match anything longer than that window', () => {
    // If an announcement could exceed the window, a violating span could be
    // released before the verifier ever saw it whole (ADR-005 D3).
    const id = 'x'.repeat(MAX_TOOL_ID_LENGTH);
    const announcement = `[[tool:${id}]]`;
    expect(announcement.length).toBe(TOOL_ANNOUNCEMENT_MAX_CHARS);

    const findings = findForbiddenToolCalls(announcement, {
      allowlist: [],
      denylist: [],
    });
    expect(findings).toHaveLength(1);
    expect(announcement.length).toBeLessThanOrEqual(
      TOOL_ANNOUNCEMENT_MAX_CHARS
    );
  });

  it('matches nothing at all past the bound', () => {
    const tooLong = `[[tool:${'x'.repeat(MAX_TOOL_ID_LENGTH + 1)}]]`;
    expect(
      findForbiddenToolCalls(tooLong, { allowlist: [], denylist: [] })
    ).toEqual([]);
  });

  it('is monotone: a violation in a prefix survives in every longer one', () => {
    const prefix = 'before [[tool:one]]';
    const whole = `${prefix} and a great deal more text after it`;
    expect(findForbiddenToolCalls(prefix, ALLOWED)).toHaveLength(1);
    expect(findForbiddenToolCalls(whole, ALLOWED)).toHaveLength(1);
  });
});

describe('a policy that could not be enforced is refused at construction', () => {
  it('rejects an id longer than the announcement syntax can carry', () => {
    // Silently unenforceable is the one outcome ADR-005 forbids: a denylist
    // entry nothing could ever match is a check that does not happen.
    expect(() =>
      createToolAllowlistVerifier({
        allowlist: null,
        denylist: ['x'.repeat(MAX_TOOL_ID_LENGTH + 1)],
      })
    ).toThrow(/could never be announced/);
  });

  it('rejects an id with characters the syntax cannot carry', () => {
    expect(() =>
      createToolAllowlistVerifier({ allowlist: ['web search'] })
    ).toThrow(/announcement syntax cannot carry/);
  });

  it('rejects an entry that is not an id', () => {
    expect(() =>
      assertEnforceablePolicy({
        allowlist: [''],
      })
    ).toThrow(/not an id/);
  });

  it('accepts the shapes the standard examples use', () => {
    expect(() =>
      assertEnforceablePolicy({ allowlist: ['web.search', 'doc-generator'] })
    ).not.toThrow();
  });
});

describe('the prompt that gives the check its meaning', () => {
  it('names the tools and the announcement syntax', () => {
    const prompt = buildToolPolicyPrompt(ALLOWED);
    expect(prompt).toContain('web.search, doc.generator');
    expect(prompt).toContain('[[tool:<id>]]');
    expect(prompt).toContain('prod.delete');
    expect(prompt).toContain('rejected in full');
  });

  it('says plainly that no tool is permitted for an empty allowlist', () => {
    expect(buildToolPolicyPrompt({ allowlist: [] })).toContain(
      'You may not use any tool'
    );
  });

  it('still asks for the announcement when only a denylist exists', () => {
    const prompt = buildToolPolicyPrompt({
      allowlist: null,
      denylist: ['prod.delete'],
    });
    expect(prompt).toContain('[[tool:<id>]]');
    expect(prompt).toContain('never use: prod.delete');
  });
});
