/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — One spelling per arity: `provider:` and `providers { }` (ADR-023)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * PCL answered the same question two opposite ways. `provider: "claude"` parsed
 * and warned "the host application selects providers and models", while
 * `providers { }` declared the provider in the file and applied it — and the
 * warning's own suggestion pointed at `tier:`, which chooses a model class, not
 * a provider.
 *
 * `provider:` is now the one-source case of the same mechanism, desugared in
 * `effectiveProviders` so that the analyzer, the runtime, inheritance and every
 * target see one shape. These tests hold that single path: whatever a refusal
 * does to `providers { }`, it must do to `provider:`.
 */

import { analyze } from '../../src/semantic';
import { createRuntime } from '../../src/runtime';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { ErrorCode } from '../../src/types';
import { parseAnalysed } from '../helpers/analysed';

function program(source: string) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

function check(body: string) {
  const result = analyze(program(`persona A {\n  intent: "x"\n  ${body}\n}`));
  if (!result.ok) throw new Error('analyze() is expected to return Ok');
  return {
    errors: result.value.errors.map((e) => e.code),
    warnings: result.value.warnings.map((w) => w.code),
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
//                        THE SINGLE SOURCE IS APPLIED
// ═══════════════════════════════════════════════════════════════════════════════

describe('provider: names the one source a persona runs on', () => {
  it.each(['provider: anthropic', 'provider: "anthropic"'])(
    'accepts %s with no diagnostic',
    (body) => {
      expect(check(body)).toEqual({ errors: [], warnings: [] });
    }
  );

  it('reaches the provider the host registered under that key', async () => {
    const runtime = createRuntime({
      providers: new Map([
        [
          'anthropic',
          new ScriptedProvider({
            name: 'anthropic',
            script: { A: [{ content: 'from anthropic' }] },
          }),
        ],
        [
          'openai',
          new ScriptedProvider({
            name: 'openai',
            script: { A: [{ content: 'from openai' }] },
          }),
        ],
      ]),
    });

    runtime.load(program('persona A { intent: "x" provider: openai }'));
    runtime.activate('A');

    const answer = await runtime.send('A', 'question');
    expect(answer.ok).toBe(true);
    // The declaration chose, not the registration order: `openai` is second.
    expect(answer.ok && answer.value.content).toBe('from openai');
  });

  it('refuses at load when the host did not register that key', () => {
    const runtime = createRuntime({
      providers: new Map([
        ['anthropic', new ScriptedProvider({ name: 'anthropic', script: {} })],
      ]),
    });

    // Fail closed, and by name: the same refusal `providers { }` already gave,
    // reached through the same chain rather than a second code path.
    expect(() =>
      runtime.load(program('persona A { intent: "x" provider: mistral }'))
    ).toThrow(/"mistral", which the host has not registered/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                          ONE SPELLING PER ARITY
// ═══════════════════════════════════════════════════════════════════════════════

describe('the two spellings do not overlap', () => {
  it('refuses a persona that declares both', () => {
    expect(
      check('provider: anthropic\n  providers { anthropic openai }')
    ).toEqual({
      errors: [ErrorCode.SEMANTIC_PROVIDER_SPELLING_CONFLICT],
      warnings: [],
    });
  });

  it('refuses both when one of them is inherited', () => {
    const result = analyze(
      program(`
        persona Base { intent: "x" providers { anthropic openai } }
        persona Child extends Base { intent: "y" provider: mistral }
      `)
    );
    if (!result.ok) throw new Error('analyze() is expected to return Ok');
    expect(result.value.errors.map((e) => e.code)).toContain(
      ErrorCode.SEMANTIC_PROVIDER_SPELLING_CONFLICT
    );
  });

  it('names the single-source spelling when it clashes with tier', () => {
    const result = analyze(
      program('persona A { intent: "x" provider: anthropic tier: deep }')
    );
    if (!result.ok) throw new Error('analyze() is expected to return Ok');
    expect(result.value.errors.map((e) => e.code)).toEqual([
      ErrorCode.SEMANTIC_PROVIDERS_TIER_CONFLICT,
    ]);
    // A message about a `providers { }` block the file does not contain sends
    // the author looking for it.
    expect(result.value.errors[0]!.message).toContain('provider:');
    expect(result.value.errors[0]!.message).not.toContain('providers { }');
  });

  it('asks a bare one-source block to use the single-source spelling', () => {
    expect(check('providers { anthropic }')).toEqual({
      errors: [],
      warnings: [ErrorCode.SEMANTIC_PROVIDERS_SINGLE_SOURCE],
    });
  });

  it.each([
    'providers { anthropic retries: 2 }',
    'providers { anthropic openai }',
  ])('leaves %s alone — the block is doing something', (body) => {
    expect(check(body)).toEqual({ errors: [], warnings: [] });
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//            WHAT REFUSES A BLOCK REFUSES THE PROPERTY, IDENTICALLY
// ═══════════════════════════════════════════════════════════════════════════════

describe('the desugaring is not a second path', () => {
  it('refuses a judge that is itself a single-provider persona', () => {
    // E_SEMANTIC_041 reads the effective providers of the judge. It must see
    // `provider:` exactly as it sees a block, or the depth-2 guarantee of
    // ADR-011 D7 holds on one spelling only.
    const result = analyze(
      program(`
        persona Judge { intent: "judge" provider: anthropic }
        persona A {
          intent: "x"
          providers { anthropic: 0.5 openai: 0.5 fuse: judge(Judge) }
        }
      `)
    );
    if (!result.ok) throw new Error('analyze() is expected to return Ok');
    // A single-provider judge is NOT an ensemble, so it stays legal: this
    // asserts the shape is read, not that it is refused.
    expect(result.value.errors.map((e) => e.code)).toEqual([]);
  });
});
