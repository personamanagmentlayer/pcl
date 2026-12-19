/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — risk classification, compile side (ADR-030)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A level is load-bearing or it is nothing. Each refusal below is asserted with
 * its exact code and position: a malformed level (090), a requirement the
 * level makes and the file does not meet (091), a level below what it
 * composes (092), a prohibited practice (093) — and the `autonomous` waiver,
 * which turns 091 into a warning naming what it waives.
 */

import type * as AST from '../../src/ast';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode } from '../../src/types';

const WRITE = `capability WriteFile {
  input { path: Path<write>, text: String }
  output { ok: Bool }
}
`;

const ACCESS = `  access {
    path {
      platform: posix
      path_case: sensitive
      allow write under "/srv/out" resolve_with "fs.realpath-inside-root" as out_write
    }
  }`;

const APPROVAL = `  approval { default within 15m role("release-manager") capability WriteFile }`;

function analysed(source: string) {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  const result = analyze(parsed.value.program);
  if (!result.ok) throw new Error('analyze() is expected to return Ok');
  const shape = (e: (typeof result.value.errors)[number]) => ({
    code: e.code,
    message: e.message.split('\n')[0],
    at: e.span ? `${e.span.start.line}:${e.span.start.column}` : 'none',
  });
  return {
    program: parsed.value.program,
    errors: result.value.errors.map(shape),
    warnings: result.value.warnings.map(shape),
  };
}

function locate(source: string, needle: string): string {
  const index = source.indexOf(needle);
  if (index < 0) throw new Error(`"${needle}" not in source`);
  const before = source.slice(0, index).split('\n');
  return `${before.length}:${before[before.length - 1]!.length + 1}`;
}

const persona = (body: string) => `${WRITE}persona Deployer {
  intent: "Apply the reviewed change"
  capabilities: [WriteFile]
${ACCESS}
${body}
}
`;

describe('the parser branch is reached', () => {
  it('builds a RiskDeclaration with the level normalised and the spelling kept', () => {
    const { program } = analysed(
      'persona P { intent: "p" risk: minimal }\nteam T { members: [P] risk: limited }\nworkflow W { risk: medium steps: P }'
    );
    const risks = program.statements.flatMap((s) =>
      (
        (s as { body?: { members?: readonly AST.ASTNode[] } }).body?.members ??
        []
      )
        .filter((m): m is AST.RiskDeclaration => m.kind === 'RiskDeclaration')
        .map((r) => [r.written.name, r.level])
    );
    expect(risks).toEqual([
      ['minimal', 'low'],
      ['limited', 'medium'],
      ['medium', 'medium'],
    ]);
  });

  it('a well-formed high persona passes clean', () => {
    const source = persona(
      `  risk: high because "writes the release"\n${APPROVAL}`
    );
    expect(analysed(source)).toMatchObject({ errors: [], warnings: [] });
  });
});

describe('E_SEMANTIC_090 — a declaration that means nothing', () => {
  it('refuses a spelling in neither vocabulary, at the level', () => {
    const source = 'persona P { intent: "p" risk: severe }';
    expect(analysed(source).errors).toEqual([
      {
        code: ErrorCode.SEMANTIC_RISK_MALFORMED,
        message: '"severe" is not a risk level',
        at: locate(source, 'severe'),
      },
    ]);
  });

  it('refuses a second risk, at the second', () => {
    const source = 'persona P { intent: "p" risk: low\n risk: medium }';
    expect(analysed(source).errors).toEqual([
      {
        code: ErrorCode.SEMANTIC_RISK_MALFORMED,
        message: 'risk is declared twice',
        at: locate(source, 'risk: medium'),
      },
    ]);
  });

  it('refuses an empty because, at the string', () => {
    const source = 'persona P { intent: "p" risk: low because "  " }';
    expect(analysed(source).errors.map((e) => [e.code, e.at])).toEqual([
      [ErrorCode.SEMANTIC_RISK_MALFORMED, locate(source, '"  "')],
    ]);
  });

  it('refuses autonomous with no reason, and autonomous with nothing to waive', () => {
    const empty =
      'persona P { intent: "p" risk: high because "x" autonomous: "" }';
    expect(analysed(empty).errors.map((e) => [e.code, e.at])).toEqual([
      [ErrorCode.SEMANTIC_RISK_MALFORMED, locate(empty, 'autonomous')],
    ]);
    const idle = 'persona P { intent: "p" risk: medium autonomous: "batch" }';
    expect(analysed(idle).errors).toEqual([
      {
        code: ErrorCode.SEMANTIC_RISK_MALFORMED,
        message:
          "Persona 'P' is autonomous, and its level requires nothing to waive",
        at: locate(idle, 'autonomous'),
      },
    ]);
  });
});

describe('E_SEMANTIC_093 — a prohibited practice is not a level', () => {
  it('refuses risk: unacceptable, at the word', () => {
    const source = 'persona P { intent: "p" risk: unacceptable }';
    expect(analysed(source).errors).toEqual([
      {
        code: ErrorCode.SEMANTIC_RISK_PROHIBITED,
        message:
          'risk: unacceptable names a prohibited practice (EU AI Act art. 5), not a level',
        at: locate(source, 'unacceptable'),
      },
    ]);
  });
});

describe('E_SEMANTIC_091 — what a level requires', () => {
  it('high: because and approval of every write', () => {
    const source = persona('  risk: high');
    const [only, ...rest] = analysed(source).errors;
    expect(rest).toEqual([]);
    expect(only).toMatchObject({
      code: ErrorCode.SEMANTIC_RISK_REQUIREMENT_UNMET,
      at: locate(source, 'risk: high'),
    });
    expect(only!.message).toContain(
      "Persona 'Deployer' is risk high and lacks: because"
    );
    expect(only!.message).toContain('approval of WriteFile');
    expect(only!.message).not.toContain('lock');
  });

  it('an approval of every allow rule a write can pass gates it too', () => {
    const source = persona(
      `  risk: high because "writes the release"\n  approval { default within 15m role("release-manager") rule out_write }`
    );
    expect(analysed(source).errors).toEqual([]);
  });

  it('a read is not a write: Path<read> needs no approval', () => {
    const source = `capability ReadFile { input { path: Path<read> } output { text: String } }
persona Reader {
  intent: "r"
  capabilities: [ReadFile]
  access { path { platform: posix path_case: sensitive allow read under "/srv" } }
  risk: high because "reads customer files"
}
`;
    expect(analysed(source).errors).toEqual([]);
  });

  it('critical adds lock and verify', () => {
    const source = persona(
      `  risk: critical because "writes the release"\n${APPROVAL}`
    );
    const [only] = analysed(source).errors;
    expect(only!.code).toBe(ErrorCode.SEMANTIC_RISK_REQUIREMENT_UNMET);
    expect(only!.message).toContain(
      'lacks: lock (declare lock: "…"); verify (declare a verify { } contract)'
    );
    // The signature is a detached artefact verified against host keys at load:
    // the analyzer never claims it, and says the runtime will require it.
    expect(only!.message).not.toContain('signature');
    const parsed = parse(source);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    const result = analyze(parsed.value.program);
    if (!result.ok) throw new Error('analyze() is expected to return Ok');
    expect(result.value.errors[0]!.message).toContain(
      'At load the runtime also requires an audit log and a verified signature'
    );
  });

  it('a complete critical persona passes analysis: its signature is a load-time requirement', () => {
    const source = persona(
      `  risk: critical because "writes the release"\n${APPROVAL}\n  lock: "release seal"\n  verify { secrets: "output.no-secrets" }`
    );
    expect(analysed(source).errors).toEqual([]);
  });

  it('a level inherited from the parent requires the same of the child', () => {
    const source = `${WRITE}persona Base { intent: "b" risk: high because "family writes" }
persona Child extends Base {
  intent: "c"
  capabilities: [WriteFile]
${ACCESS}
}
`;
    const errors = analysed(source).errors;
    expect(errors.map((e) => e.code)).toEqual([
      ErrorCode.SEMANTIC_RISK_REQUIREMENT_UNMET,
    ]);
    expect(errors[0]!.message).toContain(
      "Persona 'Child' is risk high and lacks: approval of WriteFile"
    );
  });

  it('a team or workflow from high up names its reason', () => {
    const source =
      'persona P { intent: "p" }\nteam T { members: [P] risk: high }';
    expect(analysed(source).errors).toEqual([
      {
        code: ErrorCode.SEMANTIC_RISK_REQUIREMENT_UNMET,
        message:
          'Team \'T\' is risk high and lacks: because (write the reason: risk: high because "…")',
        at: locate(source, 'risk: high'),
      },
    ]);
  });

  it('no risk, no requirement (D25)', () => {
    expect(analysed(persona('')).errors).toEqual([]);
  });
});

describe('autonomous waives the requirements, and says so', () => {
  it('turns 091 into a warning naming each waived requirement', () => {
    const source = persona(
      '  risk: critical because "nightly batch"\n  autonomous: "runs unattended at night"'
    );
    const result = analysed(source);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([
      {
        code: ErrorCode.SEMANTIC_RISK_REQUIREMENT_UNMET,
        message: expect.stringContaining(
          "Persona 'Deployer' is autonomous: at risk critical it runs without approval of WriteFile"
        ) as unknown as string,
        at: locate(source, 'autonomous'),
      },
    ]);
    expect(result.warnings[0]!.message).toContain('lock');
    expect(result.warnings[0]!.message).toContain('allowAutonomous');
  });

  it('warns even when nothing in the file is unmet', () => {
    const source = persona(
      `  risk: high because "x"\n${APPROVAL}\n  autonomous: "unattended"`
    );
    expect(analysed(source).warnings.map((w) => w.code)).toEqual([
      ErrorCode.SEMANTIC_RISK_REQUIREMENT_UNMET,
    ]);
  });

  it('is never inherited', () => {
    const source = `${WRITE}persona Base { intent: "b" risk: high because "x" autonomous: "unattended" }
persona Child extends Base {
  intent: "c"
  capabilities: [WriteFile]
${ACCESS}
}
`;
    const { errors } = analysed(source);
    expect(errors.map((e) => e.code)).toEqual([
      ErrorCode.SEMANTIC_RISK_REQUIREMENT_UNMET,
    ]);
    expect(errors[0]!.message).toContain("Persona 'Child'");
  });
});

describe('E_SEMANTIC_092 — a level composes upward', () => {
  it('a team below its riskiest member, at the team level', () => {
    const source = `persona A { intent: "a" risk: high because "x" }
persona B { intent: "b" }
team T { members: [A, B] risk: medium }`;
    expect(analysed(source).errors).toEqual([
      {
        code: ErrorCode.SEMANTIC_RISK_BELOW_COMPOSED,
        message: "Team 'T' declares risk medium, below 'A' (high)",
        at: locate(source, 'risk: medium'),
      },
    ]);
  });

  it('a workflow below a team it invokes', () => {
    const source = `persona A { intent: "a" }
team T { members: [A] risk: high because "x" }
workflow W { risk: low steps: T }`;
    expect(
      analysed(source).errors.map((e) => [e.code, e.message, e.at])
    ).toEqual([
      [
        ErrorCode.SEMANTIC_RISK_BELOW_COMPOSED,
        "Workflow 'W' declares risk low, below 'T' (high)",
        locate(source, 'risk: low'),
      ],
    ]);
  });

  it('a child below its parent, at the child level', () => {
    const source = `persona Base { intent: "b" risk: high because "x" }
persona Child extends Base { intent: "c" risk: minimal }`;
    expect(analysed(source).errors.map((e) => [e.code, e.at])).toEqual([
      [ErrorCode.SEMANTIC_RISK_BELOW_COMPOSED, locate(source, 'risk: minimal')],
    ]);
  });

  it('a synonym is the same level: limited is not below medium', () => {
    const source = `persona A { intent: "a" risk: medium }
team T { members: [A] risk: limited }`;
    expect(analysed(source).errors).toEqual([]);
  });

  it('an undeclared group composes nothing (D25)', () => {
    const source = `persona A { intent: "a" risk: high because "x" }
team T { members: [A] }`;
    expect(analysed(source).errors).toEqual([]);
  });
});
