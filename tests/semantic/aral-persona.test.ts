/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — PERSONA CONTROL LANGUAGE
 * Semantic Tests: the ARAL persona manifest shape
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `aral.persona.v1` is a set of named sections. PCL can now express all of them
 * — structured values are writable after a colon — and acts on few. The rule is
 * that a declaration never passes unremarked: recognised sections are validated
 * in shape and the ones PCL will not honour are listed once per persona, with
 * what to write instead where an equivalent exists.
 */

import type * as AST from '../../src/ast';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import {
  ARAL_DISCRIMINATORS,
  ARAL_PERSONA_SECTIONS,
  ARAL_REQUIRED_METADATA,
} from '../../src/semantic/aral-persona';
import { ErrorCode, type PCLError } from '../../src/types';

function analyzeSource(source: string) {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);

  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value;
}

const persona = (body: string) =>
  analyzeSource(`persona Architect {\n${body}\n}`);

const headlines = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.message.split('\n')[0]);

const METADATA =
  '  metadata: { id: "persona://o/d/n", name: "N", version: "1.0.0" }';

describe('ARAL persona manifest', () => {
  describe('what the grammar accepts', () => {
    it('takes a nested section after a colon', () => {
      const { errors } = persona(
        '  identity: { canonical_name: "A", domain: { primary: "AI", secondary: ["a", "b"] } }'
      );

      expect(errors).toEqual([]);
    });

    it('takes a list of objects', () => {
      const { errors } = persona(
        '  capabilities: { skills: { core: [{ id: "systems_architecture", level: "expert" }] } }'
      );

      expect(errors).toEqual([]);
    });

    it('takes booleans and numbers', () => {
      const { errors } = persona(
        '  evaluation: { metrics: [{ id: "role_fidelity_score", threshold: 0.9 }], profile: { required: true } }'
      );

      expect(errors).toEqual([]);
    });

    it('reads an uppercase name after a colon in a persona as a value (ADR-042 D3)', () => {
      // In a persona body a bare name with no `=` is a value whatever its
      // case: a persona never declares a type without a value. A type
      // annotation keeps its form, `budget: Number = 3` and a type keyword.
      const parsed = parse(
        'persona P { budget: Number\n level: Int = 3\n label: String }'
      );
      if (!parsed.ok) throw new Error('parse failed');
      const [budget, level, label] = (parsed.value.program.statements[0] as any)
        .body.members;

      expect(budget.type).toBeNull();
      expect(budget.initializer?.kind).toBe('Identifier');
      expect(level.type?.kind).toBe('TypeReference');
      expect(level.initializer?.kind).toBe('NumberLiteral');
      expect(label.type?.kind).toBe('TypeReference');
      expect(label.initializer).toBeNull();
    });

    it('still reads an object type as a type', () => {
      const parsed = parse('persona P { shape: { id: String; n: Int } }');
      if (!parsed.ok) throw new Error('parse failed');
      const prop = (parsed.value.program.statements[0] as any).body.members[0];

      expect(prop.type?.kind).toBe('ObjectType');
    });

    it('still reads a tuple type as a type', () => {
      const parsed = parse('persona P { pair: [String, Int] }');
      if (!parsed.ok) throw new Error('parse failed');
      const prop = (parsed.value.program.statements[0] as any).body.members[0];

      expect(prop.type?.kind).toBe('TupleType');
    });
  });

  describe('what PCL says it will not honour', () => {
    it('lists the carried sections once, not property by property', () => {
      const { warnings } = persona(
        [
          '  identity: { role: "Architect" }',
          '  purpose: { non_goals: ["none"] }',
          '  tools: { tool_policy: { enabled: true } }',
        ].join('\n')
      );

      expect(warnings).toHaveLength(1);
      expect(headlines(warnings)[0]).toContain(
        '3 ARAL section(s) are carried but not honoured'
      );
      expect(headlines(warnings)[0]).toContain('identity, purpose, tools');
    });

    it('says what to write instead where PCL has an equivalent', () => {
      const { warnings } = persona('  identity: { mission: "Design systems" }');

      expect(warnings[0].message).toContain('`intent`');
    });

    it('is explicit about what a tool allowlist now governs', () => {
      // It bound to nothing until ADR-013: PCL invoked no tool, so the list
      // could only ever decide what an output *announced*. It now also decides
      // which declared capability is offered and may run — and the note says
      // both, because the second half is a decision about what ran and the
      // first is still only a decision about a claim.
      // `identity` is added so there is a carried section to report at all:
      // a tool allowlist alone is fully honoured and gets no warning (see the
      // next test), so the applied-key note would otherwise never be emitted.
      const { warnings } = persona(
        [
          '  identity: { role: "Architect" }',
          '  tools: { allowlist: [{ id: "web.search" }] }',
        ].join('\n')
      );

      expect(warnings[0].message).toContain(
        'which declared `capability` is offered and may run'
      );
      expect(warnings[0].message).toContain(
        'a model can lie by not announcing'
      );
    });

    it('stays silent when every declared ARAL key is honoured', () => {
      // Before this was fixed, a persona whose keys were all honoured still
      // got a warning headlined "Every ARAL section this persona declares is
      // honoured by PCL" — a warning pointing at nothing to fix.
      const { errors, warnings } = persona(
        '  tools: { allowlist: [{ id: "web.search" }] }'
      );

      expect(errors).toEqual([]);
      expect(warnings).toEqual([]);
    });

    it('is explicit that a signature requirement is not checked', () => {
      const { warnings } = persona(
        '  security: { authentication: { persona_signature_required: true } }'
      );

      expect(warnings[0].message).toContain('no signature verification');
    });

    it('stays silent on a manifest with only published sections', () => {
      const { errors, warnings } = persona(METADATA);

      expect(errors).toEqual([]);
      expect(warnings).toEqual([]);
    });

    it('does not report a section as an unread property', () => {
      const { warnings } = persona(
        '  governance: { change_management: { semantic_versioning: true } }'
      );

      expect(headlines(warnings)).not.toContainEqual(
        expect.stringContaining('is not read by the runtime')
      );
    });

    it('accepts the manifest discriminators without comment', () => {
      const { errors, warnings } = persona(
        '  aral_version: "1.0"\n  kind: "Persona"\n  schema: "aral.persona.v1"\n' +
          METADATA
      );

      expect(errors).toEqual([]);
      expect(warnings).toEqual([]);
    });

    it('accepts every section it recognises', () => {
      for (const section of ARAL_PERSONA_SECTIONS.keys()) {
        const { errors } = persona(`  ${section}: { a: "b" }`);
        expect(errors, `${section} was rejected`).toEqual([]);
      }
    });

    it('recognises exactly the top level of aral.persona.v1', () => {
      // Written out from the manifest rather than derived from the
      // implementation: iterating the table against itself would still pass
      // with a section missing from it.
      const MANIFEST_TOP_LEVEL = [
        'aral_version',
        'kind',
        'schema',
        'metadata',
        'identity',
        'purpose',
        'behavior_contract',
        'capabilities',
        'knowledge',
        'constraints',
        'policies',
        'tools',
        'security',
        'governance',
        'evaluation',
        'runtime',
        'interoperability',
        'audit',
        'compliance',
        'training',
        'documentation',
        'distribution',
        'examples',
        'annexes',
      ];

      const recognised = new Set([
        ...ARAL_PERSONA_SECTIONS.keys(),
        ...ARAL_DISCRIMINATORS,
      ]);

      const missing = MANIFEST_TOP_LEVEL.filter((k) => !recognised.has(k));
      const extra = [...recognised].filter(
        (k) => !MANIFEST_TOP_LEVEL.includes(k)
      );

      expect(missing, `not recognised: ${missing.join(', ')}`).toEqual([]);
      expect(extra, `not in the manifest: ${extra.join(', ')}`).toEqual([]);
    });
  });

  describe('the block keywords beside the sections', () => {
    it('reads a skills list as a block of skill references (ADR-081 D1)', () => {
      const parsed = parse('persona P { skills: ["a", b] }');
      if (!parsed.ok) throw new Error('parse failed');
      const member = (parsed.value.program.statements[0] as any).body
        .members[0];

      expect(member.kind).toBe('SkillBlock');
      expect(
        member.items.map((i: AST.SkillReference) => [
          i.kind,
          i.specifier,
          i.quoted,
        ])
      ).toEqual([
        ['SkillReference', 'a', true],
        ['SkillReference', 'b', false],
      ]);
    });

    it.each([
      ['tags', 'TagBlock'],
      ['constraints', 'ConstraintBlock'],
    ])('reads a %s list as the %s', (keyword, kind) => {
      const parsed = parse(`persona P { ${keyword}: ["x"] }`);
      if (!parsed.ok) throw new Error('parse failed');
      const member = (parsed.value.program.statements[0] as any).body
        .members[0];

      expect(member.kind).toBe(kind);
    });

    it('keeps the brace form working', () => {
      const parsed = parse(
        ['persona P {', '  skills {', '    "a"', '  }', '}'].join(
          String.fromCharCode(10)
        )
      );
      if (!parsed.ok) throw new Error('parse failed');
      const member = (parsed.value.program.statements[0] as any).body
        .members[0];

      expect(member.kind).toBe('SkillBlock');
    });

    it('reads constraints with an object as the manifest section', () => {
      const parsed = parse(
        'persona P { constraints: { hard_constraints: [{ id: "no_side_effects" }] } }'
      );
      if (!parsed.ok) throw new Error('parse failed');
      const member = (parsed.value.program.statements[0] as any).body
        .members[0];

      expect(member.kind).toBe('PropertyDeclaration');
      expect(member.initializer.kind).toBe('ObjectExpression');
    });

    it('rejects what is neither a string nor a name in an inline list', () => {
      const parsed = parse('persona P { skills: [{ }] }');
      if (!parsed.ok) throw new Error('parse() is expected to return Ok');

      expect(parsed.value.errors).not.toEqual([]);
      expect(parsed.value.errors[0].message).toContain('skills');
    });
  });

  describe('shape validation', () => {
    it.each(ARAL_REQUIRED_METADATA)('reports metadata missing %s', (field) => {
      const complete: Record<string, string> = {
        id: '"persona://o/d/n"',
        name: '"N"',
        version: '"1.0.0"',
      };
      delete complete[field];
      const body = Object.entries(complete)
        .map(([k, v]) => `${k}: ${v}`)
        .join(', ');

      const { warnings } = persona(`  metadata: { ${body} }`);

      expect(headlines(warnings)).toContainEqual(
        expect.stringContaining(`ARAL metadata is missing '${field}'`)
      );
    });

    it.each([
      ['metadata.status', 'status', 'wip', 'draft'],
      ['metadata.maturity', 'maturity', 'alpha', 'experimental'],
    ])('rejects an invalid %s', (_label, field, bad, good) => {
      const { errors } = persona(
        `  metadata: { id: "x", name: "N", version: "1.0.0", ${field}: "${bad}" }`
      );

      expect(errors.map((e) => e.code)).toContain(
        ErrorCode.SEMANTIC_TYPE_MISMATCH
      );
      expect(headlines(errors)[0]).toContain(bad);
      expect(errors[0].message).toContain(good);
    });

    it('rejects an invalid identity.persona_class', () => {
      const { errors } = persona('  identity: { persona_class: "wizard" }');

      expect(headlines(errors)[0]).toContain("'wizard'");
      expect(errors[0].message).toContain('orchestrator');
    });

    it('accepts every value of a closed vocabulary', () => {
      for (const status of [
        'draft',
        'review',
        'approved',
        'active',
        'deprecated',
        'revoked',
      ]) {
        const { errors } = persona(
          `  metadata: { id: "x", name: "N", version: "1.0.0", status: "${status}" }`
        );
        expect(errors, `status ${status} was rejected`).toEqual([]);
      }
    });

    it('requires a section to be an object', () => {
      const { errors } = persona('  governance: "yes"');

      expect(headlines(errors)[0]).toBe(
        "ARAL section 'governance' must be an object"
      );
    });
  });
});
