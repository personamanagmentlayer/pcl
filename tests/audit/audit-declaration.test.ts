/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `audit.auditability` is applied, not carried (ADR-029 D6)
 *
 * The ARAL section now decides what the sealed log journals, so every shape it
 * cannot apply is refused — by the analyzer (E_SEMANTIC_087…089) and again by
 * the runtime for an AST that skipped it — and every document spelling reads
 * back to the same policy.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { createAuditLog, type AuditPolicy } from '../../src/audit';
import { generate } from '../../src/codegen';
import { createRuntime } from '../../src/runtime';
import { analyze } from '../../src/semantic';
import {
  auditDeclarationProblems,
  extractAralEnforcement,
} from '../../src/semantic/aral-persona';
import type * as AST from '../../src/ast';
import { MemorySink } from './helpers';
import {
  parseAnalysed,
  parseSourceAnalysed,
  itByHost,
  hostVouched,
} from '../helpers/analysed';

const persona = (name: string, auditability: string, extra = '') =>
  `persona ${name}${extra} {\n  intent: "x"\n  audit: { auditability: ${auditability} }\n}`;

function diagnostics(source: string) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return {
    errors: analysis.value.errors.map((error) => ({
      code: error.code,
      at: `${error.span?.start.line}:${error.span?.start.column}`,
      message: error.message.split('\n')[0],
    })),
    warnings: analysis.value.warnings.map((warning) => warning.message),
  };
}

function personaOf(source: string, name = 'A'): AST.PersonaDeclaration {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parse');
  return parsed.value.program.statements.find(
    (statement) =>
      statement.kind === 'PersonaDeclaration' &&
      (statement as AST.PersonaDeclaration).id.name === name
  ) as AST.PersonaDeclaration;
}

describe('the analyzer applies the section', () => {
  it('accepts each level, and reports the section as applied', () => {
    for (const level of ['none', 'standard', 'full']) {
      const result = diagnostics(persona('A', `{ audit_level: "${level}" }`));
      expect(result.errors, level).toEqual([]);
      expect(result.warnings.join('\n'), level).not.toMatch(
        /carried but not honoured: .*audit/
      );
    }
  });

  it('extracts the policy the runtime will apply', () => {
    const policy = (auditability: string): AuditPolicy | null =>
      extractAralEnforcement(personaOf(persona('A', auditability))).audit;

    expect(policy('{ audit_level: "standard" }')).toEqual({
      level: 'standard',
      recordToolCalls: true,
    });
    expect(policy('{ audit_level: "full", record_tool_calls: false }')).toEqual(
      { level: 'full', recordToolCalls: false }
    );
    expect(policy('{ audit_level: "none" }')).toEqual({
      level: 'none',
      recordToolCalls: false,
    });
    expect(policy('{ audit_level: "loud" }')).toBeNull();
  });

  // [auditability, code, the text the span starts at, message fragment]
  const refused: [string, string, string, string][] = [
    [
      '{ audit_level: "verbose" }',
      'E_SEMANTIC_087',
      '"verbose"',
      'must be one of "none", "standard", "full"',
    ],
    ['{ audit_level: full }', 'E_SEMANTIC_087', 'full', 'must be one of'],
    [
      '{ record_tool_calls: true }',
      'E_SEMANTIC_087',
      '{ record_tool_calls',
      'declares no audit_level',
    ],
    [
      '{ audit_level: "standard", record_tool_calls: "true" }',
      'E_SEMANTIC_087',
      '"true"',
      'must be true or false',
    ],
    ['"full"', 'E_SEMANTIC_087', '"full"', 'must be an object'],
    [
      '{ audit_level: "none", record_tool_calls: true }',
      'E_SEMANTIC_088',
      'true',
      'asks for tool calls in a log',
    ],
  ];

  it.each(refused)(
    'refuses auditability %s',
    (auditability, code, at, fragment) => {
      const source = persona('A', auditability);
      const { errors } = diagnostics(source);
      expect(errors).toHaveLength(1);
      expect(errors[0].code).toBe(code);
      expect(errors[0].message).toContain(fragment);
      const [line, column] = errors[0].at.split(':').map(Number);
      expect(source.split('\n')[line - 1].slice(column - 1)).toMatch(
        new RegExp(`^${at.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)
      );
    }
  );
});

describe('an audit only tightens down the inheritance chain (E_SEMANTIC_089)', () => {
  const BASE = persona('Base', '{ audit_level: "full" }');

  it('refuses a child declaring a lower level', () => {
    const { errors } = diagnostics(
      `${BASE}\n${persona('Child', '{ audit_level: "standard" }', ' extends Base')}`
    );
    expect(errors.map((error) => error.code)).toEqual(['E_SEMANTIC_089']);
    expect(errors[0].message).toContain(
      "weaker audit than its ancestor 'Base'"
    );
  });

  it('refuses a child switching tool calls off under an ancestor that journals them', () => {
    const base = persona('Base', '{ audit_level: "standard" }');
    const { errors } = diagnostics(
      `${base}\n${persona('Child', '{ audit_level: "standard", record_tool_calls: false }', ' extends Base')}`
    );
    expect(errors.map((error) => error.code)).toEqual(['E_SEMANTIC_089']);
  });

  it('accepts a child raising it, and a child silent on it inherits it', () => {
    const lower = persona('Base', '{ audit_level: "standard" }');
    expect(
      diagnostics(
        `${lower}\n${persona('Child', '{ audit_level: "full" }', ' extends Base')}`
      ).errors
    ).toEqual([]);
    expect(
      diagnostics(`${BASE}\npersona Child extends Base { intent: "y" }`).errors
    ).toEqual([]);
  });
});

describe('the runtime refuses what the analyzer refuses, for an AST that skipped it', () => {
  const load = (source: string, audit = true) => {
    const parsed = parseAnalysed(source);
    if (!parsed.ok) throw new Error('parse');
    const runtime = createRuntime(
      audit ? { audit: createAuditLog({ sink: new MemorySink() }) } : {}
    );
    runtime.load(parsed.value.program, hostVouched());
    return runtime;
  };

  itByHost(
    'refuses a malformed level (087) and a contradiction (088) at load',
    () => {
      expect(() => load(persona('A', '{ audit_level: "verbose" }'))).toThrow(
        /E_SEMANTIC_087/
      );
      expect(() =>
        load(persona('A', '{ audit_level: "none", record_tool_calls: true }'))
      ).toThrow(/E_SEMANTIC_088/);
    }
  );

  itByHost('refuses a child weakening its ancestor (089) at load', () => {
    expect(() =>
      load(
        `${persona('Base', '{ audit_level: "full" }')}\n${persona('Child', '{ audit_level: "none" }', ' extends Base')}`
      )
    ).toThrow(/E_SEMANTIC_089/);
  });

  it('applies the ancestor policy to a silent child', () => {
    const sink = new MemorySink();
    const parsed = parseAnalysed(
      `${persona('Base', '{ audit_level: "full" }')}\npersona Child extends Base { intent: "y" }`
    );
    if (!parsed.ok) throw new Error('parse');
    const runtime = createRuntime({
      audit: createAuditLog({ sink, level: 'none' }),
    });
    runtime.load(parsed.value.program);
    runtime.activate('Child');
    const journalled = sink
      .read(1)
      .map(
        (line) => JSON.parse(line) as { type: string; entity: string | null }
      );
    expect(journalled).toContainEqual(
      expect.objectContaining({ type: 'persona:activated', entity: 'Child' })
    );
  });

  it('exposes the same problems the analyzer reports', () => {
    expect(
      auditDeclarationProblems(
        personaOf(persona('A', '{ audit_level: "loud" }'))
      ).map((p) => p.kind)
    ).toEqual(['malformed']);
  });
});

describe('every document spelling reads back to the same policy', () => {
  const SOURCE = persona(
    'A',
    '{ audit_level: "full", record_tool_calls: false }'
  );

  it.each(['yaml', 'json'] as const)(
    '%s: write, read, same audit policy (fixed point)',
    (format) => {
      const parsed = parseAnalysed(SOURCE);
      if (!parsed.ok) throw new Error('parse');
      const written = generate(parsed.value.program, {
        target: format,
      } as never);
      const read = parseSourceAnalysed(written, { format });
      if (!read.ok) throw new Error('read');
      expect(read.value.errors).toEqual([]);
      const back = read.value.program.statements[0] as AST.PersonaDeclaration;
      expect(extractAralEnforcement(back).audit).toEqual({
        level: 'full',
        recordToolCalls: false,
      });

      const again = parseSourceAnalysed(
        generate(read.value.program, { target: format } as never),
        { format }
      );
      if (!again.ok) throw new Error('read again');
      expect(
        extractAralEnforcement(
          again.value.program.statements[0] as AST.PersonaDeclaration
        ).audit
      ).toEqual({
        level: 'full',
        recordToolCalls: false,
      });
    }
  );
});
