/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `transpile()` refuses what `pcl check` refuses
 *
 * The public `transpile()` parsed and emitted, without analysis: a file with an
 * unknown team member, a `fn` with no implementation, or an imperative body
 * produced an artefact anyway — the defect `pcl gen` had until ADR-035 D4. It
 * now compiles first (parse **and** analysis), answers `Err` with every
 * diagnostic and emits nothing; what it emits is the program as every consumer
 * loads it (`programAsLoaded`). `compile()` and `execute()` take the
 * analyzer's options, so a host can declare what its project implements.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { compile, execute, generate, parse, transpile } from '../src';
import { programAsLoaded } from '../src/compose/loaded-program';
import type { CapabilityImplementationResolver } from '../src/types';

const TARGETS = ['json', 'yaml', 'markdown', 'typescript', 'prompt'] as const;

/** Parses, analyses cleanly — two unknown members: two analysis errors. */
const UNKNOWN_MEMBERS = `persona Alice { intent: "a" }
team Panel {
  members: [Alice, Ghost, Phantom]
  merge: consensus
}`;

/** Parses, and `pcl check` refuses it: no project implements `Score`. */
const FN_PERSONA = `persona Analyst {
  intent: "analyse"
  fn Score(text: String) -> { value: Int }
}`;

function implementing(
  files: Record<string, string[]>
): CapabilityImplementationResolver {
  return {
    resolve: (name) => files[name] ?? [],
    candidates: (name) => [`/p/capabilities/${name}.ts`],
  };
}

const codes = (result: { ok: boolean; error?: { code: string }[] }) =>
  result.ok ? [] : (result.error ?? []).map((e) => e.code);

describe('transpile analyses before it emits', () => {
  it('parses the fixture with no parse error: the refusal below is analysis', () => {
    const parsed = parse(UNKNOWN_MEMBERS);
    expect(parsed.ok && parsed.value.errors).toEqual([]);
  });

  it.each(TARGETS)(
    'refuses a program with analysis errors, in %s, with every diagnostic',
    (target) => {
      const result = transpile(UNKNOWN_MEMBERS, { target } as never);
      expect(result.ok).toBe(false);
      expect(codes(result)).toEqual(['E_TYPE_002', 'E_TYPE_002']);
      if (!result.ok) {
        expect(result.error.map((e) => e.message.split('\n')[0])).toEqual([
          expect.stringContaining('Ghost'),
          expect.stringContaining('Phantom'),
        ]);
      }
    }
  );

  it('refuses a `fn` no project implements, as pcl check does', () => {
    const result = transpile(FN_PERSONA, { target: 'json' } as never);
    expect(result.ok).toBe(false);
    expect(codes(result).length).toBeGreaterThan(0);
    expect(codes(result).every((code) => code.startsWith('E_SEMANTIC_'))).toBe(
      true
    );
  });

  it('emits it once the host says what its project implements', () => {
    const result = transpile(FN_PERSONA, { target: 'json' } as never, {
      capabilityImplementations: implementing({
        Score: ['/p/capabilities/Score.ts'],
      }),
    });
    if (!result.ok) {
      throw new Error(result.error.map((e) => e.message).join('; '));
    }
    // The program as loaded: `fn` became the capability it declares.
    const json = JSON.parse(result.value);
    expect(JSON.stringify(json)).toContain('Score');
  });

  it('emits an exported persona: the program as loaded, not as written', () => {
    const result = transpile('export persona Shared { intent: "s" }', {
      target: 'json',
    } as never);
    if (!result.ok) {
      throw new Error(result.error.map((e) => e.message).join('; '));
    }
    expect(JSON.parse(result.value).personas.Shared).toBeDefined();
  });

  it('emits for a clean program exactly what generate emits for it loaded', () => {
    const source = 'persona A { intent: "A" }\npersona B { intent: "B" }';
    const parsed = parse(source);
    if (!parsed.ok) throw new Error('lexed');
    expect(parsed.value.errors).toEqual([]);
    for (const target of ['json', 'yaml', 'markdown', 'typescript'] as const) {
      const result = transpile(source, { target } as never);
      if (!result.ok) throw new Error(target);
      expect(result.value, target).toBe(
        generate(programAsLoaded(parsed.value.program), { target } as never)
      );
    }
  });

  it('still refuses parse errors first, with nothing emitted', () => {
    const result = transpile(
      'persona Alice {\n  intent: "a" <<<SYNTAX ERROR>>>\n}\npersona Bob { intent: "b" }',
      { target: 'json' } as never
    );
    expect(codes(result)).toEqual(['E_PARSE_001']);
  });
});

describe('compile and execute take the analyzer options too', () => {
  it('compile refuses the unimplemented `fn`, and accepts it implemented', () => {
    expect(compile(FN_PERSONA).ok).toBe(false);
    const compiled = compile(FN_PERSONA, {
      capabilityImplementations: implementing({
        Score: ['/p/capabilities/Score.ts'],
      }),
    });
    if (!compiled.ok) {
      throw new Error(compiled.error.map((e) => e.message).join('; '));
    }
    expect(compiled.value.analysis.errors).toEqual([]);
  });

  it('execute refuses a program pcl check refuses, and runs nothing', async () => {
    const result = await execute(UNKNOWN_MEMBERS);
    expect(codes(result)).toEqual(['E_TYPE_002', 'E_TYPE_002']);
  });
});
