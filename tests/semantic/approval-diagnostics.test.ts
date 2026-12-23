/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — approval timeouts and roles, refused at compile time and at load (ADR-031)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * D29: the timeout is never a constant of PCL. It is the entry's `within`, its
 * block's `default within`, the project's (`pcl.json` → `approval.within`), or
 * nothing — and nothing is refused (E_SEMANTIC_117). The bounds 1s…24h are
 * rails, checked inclusively (E_SEMANTIC_094 on a persona entry,
 * E_SEMANTIC_097 on a workflow step).
 *
 * D30: a role names a function. A role that looks like an e-mail address is
 * refused with its own code (E_SEMANTIC_118); no role at all is E_SEMANTIC_119.
 * The run-time `role-mismatch` — a decision carrying another role than the one
 * the file names — is a different refusal, tested in
 * `tests/runtime/approval-refusal.test.ts`.
 *
 * An unknown project (`approvalDefaultWithinMs` absent: a library call, an
 * HTTP body) is not refused by the analyzer; the runtime refuses it at load
 * instead. Both halves are pinned here.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { analyze, type AnalyzerOptions } from '../../src/semantic';
import { createRuntime } from '../../src/runtime';
import type { Approver } from '../../src/runtime/approval';
import type * as AST from '../../src/ast';
import type { PCLError } from '../../src/types';
import { parseAnalysed, itByHost, hostVouched } from '../helpers/analysed';

interface Spanned {
  readonly code: string;
  readonly span: string;
  readonly message: string;
}

function spanned(error: PCLError): Spanned {
  const span = error.span!;
  return {
    code: error.code,
    span: `${span.start.line}:${span.start.column}-${span.end.line}:${span.end.column}`,
    message: error.message.split('\n')[0]!,
  };
}

function program(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map(spanned)).toEqual([]);
  return parsed.value.program;
}

function compile(
  source: string,
  options?: AnalyzerOptions
): { readonly errors: Spanned[]; readonly raw: readonly PCLError[] } {
  const analysis = analyze(program(source), options);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return {
    errors: analysis.value.errors.map(spanned),
    raw: analysis.value.errors,
  };
}

/** The project is known, and declares no approval timeout. */
const NO_PROJECT_TIMEOUT: AnalyzerOptions = { approvalDefaultWithinMs: null };

const DEPLOY = `capability Deploy {\n  input { target: String }\n  output { ok: Bool }\n}\n`;
const releaser = (approval: string) =>
  `${DEPLOY}persona Releaser {\n  intent: "r"\n  capabilities: [Deploy]\n  ${approval}\n}`;
const workflow = (steps: string) =>
  `persona Writer { intent: "w" }\nworkflow W {\n  steps: ${steps}\n}`;

const APPROVER: Approver = {
  decide: async () => ({
    verdict: 'approved',
    decider: 'human' as const,
    role: 'release-manager',
    approver: 'a'.repeat(64),
    attestation: 'host',
  }),
};

// ═══════════════════════════════════════════════════════════════════════════════
//                        D29 — NO TIMEOUT ANYWHERE (117)
// ═══════════════════════════════════════════════════════════════════════════════

describe('E_SEMANTIC_117 — an approval with no timeout anywhere', () => {
  it('refuses a persona entry when the project declares none, at the entry', () => {
    const { errors, raw } = compile(
      releaser('approval { role("release-manager") capability Deploy }'),
      NO_PROJECT_TIMEOUT
    );
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_117',
        span: '8:38-8:55',
        message:
          "Persona 'Releaser' puts capability Deploy under approval with no timeout anywhere",
      },
    ]);
    expect(raw[0]!.message).toContain(
      'PCL never chooses how long a decider has'
    );
  });

  it('refuses a workflow step when the project declares none, at the step', () => {
    const { errors } = compile(
      workflow('Writer -> approval("release", role("release-manager"))'),
      NO_PROJECT_TIMEOUT
    );
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_117',
        span: '3:20-3:64',
        message:
          'This approval step has no timeout, and the project declares none',
      },
    ]);
  });

  it('accepts the entry when the project declares a timeout', () => {
    expect(
      compile(
        releaser('approval { role("release-manager") capability Deploy }'),
        {
          approvalDefaultWithinMs: 60_000,
        }
      ).errors
    ).toEqual([]);
  });

  it('leaves an unknown project to the runtime, which refuses at load', () => {
    const source = releaser(
      'approval { role("release-manager") capability Deploy }'
    );
    expect(compile(source).errors).toEqual([]);

    const runtime = createRuntime({
      approvals: APPROVER,
      capabilities: new Map([['Deploy', async () => ({ ok: true })]]),
    });
    expect(() => runtime.load(program(source))).toThrow(
      'Persona "Releaser" puts capability Deploy under approval with no timeout anywhere: not on the entry, not in its approval block, not in the project (E_SEMANTIC_117). PCL never chooses how long a decider has.'
    );
    expect(runtime.getPersona('Releaser')).toBeUndefined();
  });

  it('refuses an unknown project’s timeout-less step at load', () => {
    const source = workflow(
      'Writer -> approval("release", role("release-manager"))'
    );
    expect(compile(source).errors).toEqual([]);
    const runtime = createRuntime({ approvals: APPROVER });
    expect(() => runtime.load(program(source))).toThrow(
      'Workflow "W" holds at approval("release") with no timeout anywhere (E_SEMANTIC_117). PCL never chooses how long a decider has.'
    );
  });

  it('loads when the host gives the project timeout', () => {
    const runtime = createRuntime({
      approvals: APPROVER,
      approvalWithinMs: 60_000,
      capabilities: new Map([['Deploy', async () => ({ ok: true })]]),
    });
    runtime.load(
      program(
        releaser('approval { role("release-manager") capability Deploy }')
      )
    );
    expect(runtime.getPersona('Releaser')).toBeDefined();
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                        D29 — THE RAILS, 1s…24h (094, 097)
// ═══════════════════════════════════════════════════════════════════════════════

describe('E_SEMANTIC_094 — a persona approval timeout outside 1s…24h', () => {
  it.each([
    ['48h', '8:63-8:66'],
    ['999ms', '8:63-8:68'],
    ['1441m', '8:63-8:68'],
  ])('refuses within %s at the duration', (duration, span) => {
    const { errors, raw } = compile(
      releaser(
        `approval { role("release-manager") capability Deploy within ${duration} }`
      ),
      NO_PROJECT_TIMEOUT
    );
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_094',
        span,
        message: `within ${duration} is outside 1s…24h`,
      },
    ]);
    expect(raw[0]!.message).toContain('Write a duration between 1s and 24h');
  });

  it.each(['1s', '24h', '1440m', '86400s'])(
    'accepts within %s — the rails are inclusive',
    (duration) => {
      expect(
        compile(
          releaser(
            `approval { role("release-manager") capability Deploy within ${duration} }`
          ),
          NO_PROJECT_TIMEOUT
        ).errors
      ).toEqual([]);
    }
  );

  it('refuses a block default outside the rails at the duration', () => {
    const { errors } = compile(
      releaser(
        'approval { default within 48h role("release-manager") capability Deploy within 15m }'
      ),
      NO_PROJECT_TIMEOUT
    );
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_094',
        span: '8:29-8:32',
        message: 'default within 48h is outside 1s…24h',
      },
    ]);
  });

  // The entry has no `within` of its own, so it relies on the refused default.
  // The analyzer once added "no timeout anywhere" (117) beside the 094, denying
  // the timeout the author did write.
  it('reports a refused block default once, as 094, not also as 117', () => {
    const { errors } = compile(
      releaser(
        'approval { default within 48h role("release-manager") capability Deploy }'
      ),
      NO_PROJECT_TIMEOUT
    );
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_094',
        span: '8:29-8:32',
        message: 'default within 48h is outside 1s…24h',
      },
    ]);
  });

  // An AST can reach load without analysis. The resolved policy keeps only the
  // entries that read, so these once loaded: the default silently became the
  // project's, and an entry with a refused `within` ran ungated.
  itByHost(
    'refuses a refused block default at load, even when the project has one',
    () => {
      const runtime = createRuntime({
        approvals: APPROVER,
        approvalWithinMs: 60_000,
        capabilities: new Map([['Deploy', async () => ({ ok: true })]]),
      });
      expect(() =>
        runtime.load(
          program(
            releaser(
              'approval { default within 48h role("release-manager") capability Deploy }'
            )
          ),
          hostVouched()
        )
      ).toThrow(
        'Persona "Releaser": default within 48h is outside 1s…24h (E_SEMANTIC_094). Write a duration between 1s and 24h.'
      );
      expect(runtime.getPersona('Releaser')).toBeUndefined();
    }
  );

  itByHost(
    'refuses an entry with a refused within at load, rather than running it ungated',
    () => {
      const runtime = createRuntime({
        approvals: APPROVER,
        approvalWithinMs: 60_000,
        capabilities: new Map([['Deploy', async () => ({ ok: true })]]),
      });
      expect(() =>
        runtime.load(
          program(
            releaser(
              'approval { role("release-manager") capability Deploy within 48h }'
            )
          ),
          hostVouched()
        )
      ).toThrow(
        'Persona "Releaser": within 48h is outside 1s…24h (E_SEMANTIC_094).'
      );
      expect(runtime.getPersona('Releaser')).toBeUndefined();
    }
  );

  itByHost('names the ancestor whose approval block is refused at load', () => {
    const base = `persona Base {\n  intent: "b"\n  capabilities: [Deploy]\n  approval { role("release-manager") capability Deploy within 48h }\n}\n`;
    const runtime = createRuntime({
      approvals: APPROVER,
      approvalWithinMs: 60_000,
      capabilities: new Map([['Deploy', async () => ({ ok: true })]]),
    });
    // Child first, so the child's load is the one that meets the ancestor.
    expect(() =>
      runtime.load(
        program(
          `${DEPLOY}persona Child extends Base {\n  intent: "c"\n}\n${base}`
        ),
        hostVouched()
      )
    ).toThrow(
      'Persona "Child" in the approval it inherits from "Base": within 48h is outside 1s…24h (E_SEMANTIC_094).'
    );
  });
});

// 097, not 094: the code names the construct the author wrote. 094 is an
// `approval { }` block of a persona; 097 is a workflow `approval(...)` step —
// the same rails, a different construct, as ERROR-CODES.md tables each. A
// prior note expecting 094 here was a wrong expectation, not a code defect.
describe('E_SEMANTIC_097 — a workflow step timeout outside 1s…24h', () => {
  itByHost(
    'refuses an out-of-range step timeout at load, rather than waiting for it',
    () => {
      const runtime = createRuntime({ approvals: APPROVER });
      expect(() =>
        runtime.load(
          program(
            workflow(
              'Writer -> approval("release", 48h, role("release-manager"))'
            )
          ),
          hostVouched()
        )
      ).toThrow(
        'Workflow "W" holds at approval("release"): approval(...) within 48h is outside 1s…24h (E_SEMANTIC_097).'
      );
    }
  );

  itByHost('refuses a step role that names a person at load, as 118', () => {
    const runtime = createRuntime({ approvals: APPROVER });
    expect(() =>
      runtime.load(
        program(
          workflow('Writer -> approval("release", 30m, role("bob@corp.io"))')
        ),
        hostVouched()
      )
    ).toThrow(
      'Workflow "W" holds at approval("release"): role("bob@corp.io") names a person, not a function (E_SEMANTIC_118).'
    );
  });

  it('refuses approval(…, 48h, …) at the duration, with the step code', () => {
    const { errors } = compile(
      workflow('Writer -> approval("release", 48h, role("release-manager"))')
    );
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_097',
        span: '3:40-3:43',
        message: 'approval(...) within 48h is outside 1s…24h',
      },
    ]);
  });

  it.each(['1s', '24h'])('accepts approval(…, %s, …)', (duration) => {
    expect(
      compile(
        workflow(
          `Writer -> approval("release", ${duration}, role("release-manager"))`
        )
      ).errors
    ).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                           D30 — THE ROLE (118, 119)
// ═══════════════════════════════════════════════════════════════════════════════

describe('E_SEMANTIC_119 — an approval with no role', () => {
  it('refuses a persona entry with no role, at the entry', () => {
    const { errors, raw } = compile(
      releaser('approval { default within 15m capability Deploy }')
    );
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_119',
        span: '8:33-8:50',
        message: 'capability Deploy is under approval with no decider',
      },
    ]);
    expect(raw[0]!.message).toContain('Write role("<function>")');
  });

  it('refuses a workflow step with no role, at the step', () => {
    const { errors } = compile(workflow('Writer -> approval("release", 30m)'));
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_119',
        span: '3:20-3:44',
        message: 'This approval step names no decider',
      },
    ]);
  });

  itByHost('refuses a role-less step at load as well', () => {
    const runtime = createRuntime({ approvals: APPROVER });
    expect(() =>
      runtime.load(
        program(workflow('Writer -> approval("release", 30m)')),
        hostVouched()
      )
    ).toThrow(
      'Workflow "W" holds at approval("release") with no decider (E_SEMANTIC_119).'
    );
  });
});

describe('E_SEMANTIC_118 — a role that names a person', () => {
  it('refuses an e-mail address as the block role, at the role', () => {
    const { errors, raw } = compile(
      releaser(
        'approval { default within 15m role("alice@example.com") capability Deploy }'
      )
    );
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_118',
        span: '8:33-8:58',
        message: 'role("alice@example.com") names a person, not a function',
      },
    ]);
    expect(raw[0]!.message).toContain('role("release-manager")');
  });

  it('refuses an e-mail address as an entry role, and reports no 119 beside it', () => {
    const { errors } = compile(
      releaser(
        'approval { default within 15m capability Deploy role("alice@example.com") }'
      )
    );
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_118',
        span: '8:51-8:76',
        message: 'role("alice@example.com") names a person, not a function',
      },
    ]);
  });

  it('refuses an e-mail address on a workflow step, at the role', () => {
    const { errors } = compile(
      workflow('Writer -> approval("release", 30m, role("bob@corp.io"))')
    );
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_118',
        span: '3:45-3:64',
        message: 'role("bob@corp.io") names a person, not a function',
      },
    ]);
  });

  it('refuses a malformed role that is not an address with E_SEMANTIC_094, not 118', () => {
    const { errors } = compile(
      releaser(
        'approval { default within 15m role("Release Manager") capability Deploy }'
      )
    );
    expect(errors).toEqual([
      {
        code: 'E_SEMANTIC_094',
        span: '8:33-8:56',
        message: 'role("Release Manager") is not a role name',
      },
    ]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//            ADR-031/038 — A BLOCK DEFAULT NO ENTRY INHERITS (164)
// ═══════════════════════════════════════════════════════════════════════════════

describe('E_SEMANTIC_164 — a block default that no entry inherits', () => {
  /** Errors and warnings of one analysis, spanned. */
  function both(source: string) {
    const analysis = analyze(program(source), {
      approvalDefaultWithinMs: null,
    });
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    return {
      errors: analysis.value.errors.map(spanned),
      warnings: analysis.value.warnings.map(spanned),
    };
  }

  it('warns on a block decider every entry replaces, at the decider', () => {
    const { errors, warnings } = both(
      releaser(
        'approval { default within 10m role("eng-lead") capability Deploy requester }'
      )
    );
    expect(errors).toEqual([]);
    expect(warnings.filter((w) => w.code === 'E_SEMANTIC_164')).toEqual([
      {
        code: 'E_SEMANTIC_164',
        span: '8:33-8:49',
        message:
          "Persona 'Releaser' declares a block decider in approval { } that no entry inherits: every entry names its own decider",
      },
    ]);
  });

  it('warns on a "default within" every entry replaces, at the duration', () => {
    const { errors, warnings } = both(
      releaser(
        'approval { default within 10m role("eng-lead") capability Deploy within 5m }'
      )
    );
    expect(errors).toEqual([]);
    expect(warnings.filter((w) => w.code === 'E_SEMANTIC_164')).toEqual([
      {
        code: 'E_SEMANTIC_164',
        span: '8:29-8:32',
        message:
          'Persona \'Releaser\' declares "default within" in approval { } that no entry inherits: every entry has its own "within"',
      },
    ]);
  });

  it('is silent when an entry inherits the block decider and timeout', () => {
    const { errors, warnings } = both(
      releaser(
        'approval { default within 10m role("eng-lead") capability Deploy }'
      )
    );
    expect(errors).toEqual([]);
    expect(warnings.filter((w) => w.code === 'E_SEMANTIC_164')).toEqual([]);
  });

  it('is silent when one entry of several inherits the block decider', () => {
    const source =
      `${DEPLOY}capability Audit {\n  input { target: String }\n  output { ok: Bool }\n}\n` +
      'persona Releaser {\n  intent: "r"\n  capabilities: [Deploy, Audit]\n' +
      '  approval { default within 10m role("eng-lead") capability Deploy requester capability Audit }\n}';
    const { errors, warnings } = both(source);
    expect(errors).toEqual([]);
    expect(warnings.filter((w) => w.code === 'E_SEMANTIC_164')).toEqual([]);
  });
});
