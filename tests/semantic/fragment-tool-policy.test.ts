/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a composed fragment never widens a tool policy, refused by `pcl check`
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-009 D5. `Runtime.load` refused a `requires(Skill)` whose `tools:` the
 * persona's tool policy denies or leaves outside its allowlist, but the
 * analyzer accepted the file: `pcl check` passed on a program that could not
 * be loaded. The refusal is statically decidable, so it is E_SEMANTIC_184 at
 * the `requires` entry — or at `extends` when the fragment is inherited — and
 * both phases apply one predicate, `fragmentToolRefusal`.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { compile } from '../../src/index';
import { createRuntime } from '../../src/runtime';
import type { PCLError } from '../../src/types';
import { parseAnalysed, itByHost, hostVouched } from '../helpers/analysed';

const SKILL = `skill Digger {
  instructions: "Look things up."
  tools: ["web.search"]
}
`;

function refusals(source: string): PCLError[] {
  const compiled = compile(source);
  return compiled.ok ? [] : [...compiled.error];
}

/** Where an error starts, as [code, line, column]. */
const at = (errors: readonly PCLError[]) =>
  errors.map((e) => [e.code, e.span?.start.line, e.span?.start.column]);

describe('E_SEMANTIC_184 — fragment tool outside the persona policy', () => {
  it('refuses a tool the persona denies, at the requires entry', () => {
    const source = `${SKILL}persona Agent requires(Digger) {
  intent: "x"
  tools: { denylist: [{ id: "web.search", reason: "no egress" }] }
}
`;
    const errors = refusals(source);
    expect(at(errors)).toEqual([['E_SEMANTIC_184', 5, 24]]);
    expect(errors[0]!.message.split('\n')[0]).toBe(
      'Persona "Agent" cannot compose "Digger": the fragment declares tool "web.search", which the persona\'s tool policy denies'
    );
    expect(errors[0]!.message).toContain(
      'Suggestion: Composition never widens a tool policy: allow "web.search" in the tools of \'Agent\' if it should have it, or drop Digger from requires(...)'
    );
  });

  it('refuses a tool outside the persona allowlist', () => {
    const source = `${SKILL}persona Agent requires(Digger) {
  intent: "x"
  tools: { allowlist: [{ id: "doc.read", purpose: "reading" }] }
}
`;
    const errors = refusals(source);
    expect(at(errors)).toEqual([['E_SEMANTIC_184', 5, 24]]);
    expect(errors[0]!.message).toContain('tool policy does not allow');
  });

  it('holds an inherited fragment to the child policy, reported on extends', () => {
    const source = `${SKILL}persona Base requires(Digger) {
  intent: "base"
}
persona Child extends Base {
  intent: "child"
  tools: { denylist: [{ id: "web.search", reason: "no egress" }] }
}
`;
    const errors = refusals(source);
    expect(at(errors)).toEqual([['E_SEMANTIC_184', 8, 23]]);
    expect(errors[0]!.message).toContain(
      'cannot compose "Digger" (inherited from \'Base\')'
    );
  });

  it('holds a fragment to a policy the persona inherits', () => {
    const source = `${SKILL}persona Base {
  intent: "base"
  tools: { allowlist: [{ id: "doc.read", purpose: "reading" }] }
}
persona Child extends Base requires(Digger) {
  intent: "child"
}
`;
    expect(at(refusals(source))).toEqual([['E_SEMANTIC_184', 9, 37]]);
  });

  it('composes when the policy admits the tool, or when there is no policy', () => {
    for (const tools of [
      '  tools: { allowlist: [{ id: "web.search", purpose: "facts" }] }\n',
      '',
    ]) {
      const source = `${SKILL}persona Agent requires(Digger) {
  intent: "x"
${tools}}
`;
      expect(refusals(source)).toEqual([]);
    }
  });

  it('a fragment with no tools composes under any policy', () => {
    const source = `skill Plain {
  instructions: "Be careful."
}
persona Agent requires(Plain) {
  intent: "x"
  tools: { allowlist: [{ id: "doc.read", purpose: "reading" }] }
}
`;
    expect(refusals(source)).toEqual([]);
  });

  itByHost(
    'Runtime.load still refuses the same program when the analysis is skipped',
    () => {
      const source = `${SKILL}persona Agent requires(Digger) {
  intent: "x"
  tools: { denylist: [{ id: "web.search", reason: "no egress" }] }
}
`;
      const parsed = parseAnalysed(source);
      if (!parsed.ok)
        throw new Error('parseAnalysed() is expected to return Ok');
      expect(parsed.value.errors).toEqual([]);
      expect(() =>
        createRuntime().load(parsed.value.program, hostVouched())
      ).toThrow(
        /declares tool "web\.search", which the persona's tool policy denies.*E_SEMANTIC_184/
      );
    }
  );
});
