/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — A closed vocabulary has one declaration, and the runtime enforces it
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Two defects this file exists to keep fixed, both found on 2026-09-30 while
 * building the hot swap:
 *
 * 1. **The runtime accepted a value outside the vocabulary.** `tone: nonsense`
 *    reached the system prompt verbatim, and an invalid `depth` made the depth
 *    instruction *disappear* — the guidance table has no entry for a value
 *    outside `Depth`, so the line was pushed as `undefined` and rendered as
 *    nothing. Silent degradation of an error case, which is the one thing this
 *    codebase may not do.
 * 2. **The vocabulary had more than one declaration.** `runtime/cognitive.ts`
 *    restated `TONE_SET` and listed twelve of the twenty-four tones `Tone`
 *    declares, so `tone: rigorous` — which the shipped examples use and the
 *    LSP offers in completion — was refused by the command language.
 */

import { createRuntime } from '../../src/runtime';
import {
  CONTEXT_SIZE_VALUES,
  MERGE_MODE_SET,
  OUTPUT_FORMAT_SET,
  TONE_SET,
  DEPTH_BY_LEVEL,
  VERBOSITY_BY_LEVEL,
} from '../../src/runtime/cognitive';
import { analyze } from '../../src/semantic';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import * as types from '../../src/types';
import { hostVouched, itByHost, parseAnalysed } from '../helpers/analysed';

function load(source: string) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parse');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);

  const runtime = createRuntime({});
  runtime.setDefaultProvider(
    new ScriptedProvider({ script: { '*': [{ content: 'ok' }] } })
  );
  runtime.load(parsed.value.program, hostVouched());
  return runtime;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                     ONE DECLARATION PER VOCABULARY
// ═══════════════════════════════════════════════════════════════════════════════

describe('the vocabularies the runtime reads are the ones the language declares', () => {
  it.each([
    ['TONE_SET', [...TONE_SET], types.TONES],
    ['OUTPUT_FORMAT_SET', [...OUTPUT_FORMAT_SET], types.OUTPUT_FORMATS],
    ['MERGE_MODE_SET', [...MERGE_MODE_SET], types.MERGE_MODES],
    ['CONTEXT_SIZES', [...CONTEXT_SIZE_VALUES], types.CONTEXT_SIZES],
    ['DEPTH_LEVELS', DEPTH_BY_LEVEL, types.DEPTH_LEVELS],
    ['VERBOSITY_LEVELS', VERBOSITY_BY_LEVEL, types.VERBOSITY_LEVELS],
  ])('%s is exactly the list in src/types', (_name, runtimeList, declared) => {
    // Not "a superset" and not "compatible": the same list. A copy that drifts
    // by one value is how `tone: rigorous` stopped working.
    expect([...runtimeList].sort()).toEqual([...declared].sort());
  });

  it('holds every tone, not the first handful of them', () => {
    expect(TONE_SET.size).toBe(types.TONES.length);
    expect(TONE_SET.has('rigorous')).toBe(true);
    expect(TONE_SET.has('cautious')).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     A VALUE OUTSIDE IT IS REFUSED
// ═══════════════════════════════════════════════════════════════════════════════

describe('a persona declaring a value outside its vocabulary', () => {
  it.each([
    ['tone', 'nonsense'],
    ['depth', 'sideways'],
    ['verbosity', 'shouty'],
    ['output_format', 'papyrus'],
  ])('is refused at analysis: %s', (property, value) => {
    const parsed = parseAnalysed(
      `persona A { intent: "x" ${property}: ${value} }`
    );
    if (!parsed.ok) throw new Error('parse');

    const analysis = analyze(parsed.value.program);
    const errors = analysis.ok ? analysis.value.errors : analysis.error;

    expect(errors.map((e) => e.code)).toContain(
      types.ErrorCode.SEMANTIC_TYPE_MISMATCH
    );
  });

  itByHost.each([
    ['tone', 'nonsense'],
    ['depth', 'sideways'],
    ['verbosity', 'shouty'],
    ['output_format', 'papyrus'],
  ])(
    'is refused at load too, not only by the analyzer: %s',
    (property, value) => {
      // A `Runtime` can be handed an AST that never went through the analyzer — a
      // document loader, a host building one, a test. Fail closed in both places,
      // as the contract check does.
      expect(() =>
        load(`persona A { intent: "x" ${property}: ${value} }`)
      ).toThrow(/not one of/);
    }
  );

  it('never leaves a blank where an instruction belongs', async () => {
    // `depth: sideways` used to produce a prompt with an empty section: the
    // guidance lookup returned `undefined` and `join` rendered it as nothing.
    // The value is refused now, so the only way to see the prompt is a valid
    // one — and it must carry both lines.
    const runtime = load('persona A { intent: "x" depth: thorough }');
    const provider = runtime.getPersona('A')!.getProvider() as ScriptedProvider;
    runtime.activate('A');
    await runtime.send('A', 'hello');

    const prompt = provider.requests[0].systemPrompt ?? '';
    expect(prompt).toContain('comprehensive analysis with depth');
    expect(prompt).not.toMatch(/\n\n\n/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     WHAT IS IN THE VOCABULARY STILL LOADS
// ═══════════════════════════════════════════════════════════════════════════════

describe('every declared value loads', () => {
  it('accepts all twenty-four tones', () => {
    for (const tone of types.TONES) {
      expect(() =>
        load(`persona A { intent: "x" tone: ${tone} }`)
      ).not.toThrow();
    }
  });

  it('accepts every depth and verbosity', () => {
    for (const depth of types.DEPTH_LEVELS) {
      expect(() =>
        load(`persona A { intent: "x" depth: ${depth} }`)
      ).not.toThrow();
    }
    for (const verbosity of types.VERBOSITY_LEVELS) {
      expect(() =>
        load(`persona A { intent: "x" verbosity: ${verbosity} }`)
      ).not.toThrow();
    }
  });
});
