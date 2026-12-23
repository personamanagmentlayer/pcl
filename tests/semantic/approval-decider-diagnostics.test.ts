/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — who decides an approval, refused at compile time (ADR-038)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `E_SEMANTIC_120` an `agent(X)` naming no persona · `121` an agent that is the
 * requester, its kin, or a persona of the same workflow (G1) · `122` an agent
 * that does more than decide (G2) · `123` a warning when the agent and the
 * requester declare the same provider and model (Q8) · `096` a child moving
 * its decider to a weaker kind (G8) · and Q4: `agent(P)` satisfies what
 * `risk: critical` requires of approval. Each with its exact span.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import type { PCLError } from '../../src/types';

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

function compile(source: string): {
  errors: Spanned[];
  warnings: Spanned[];
  raw: readonly PCLError[];
} {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map(spanned)).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return {
    errors: analysis.value.errors.map(spanned),
    warnings: analysis.value.warnings.map(spanned),
    raw: analysis.value.errors,
  };
}

const NOTIFY = `capability Notify {
  input { channel: String }
  output { ok: Bool }
}
`;

/** Line 8 holds the entry: `  approval { default within 15m capability Notify <decider> }`. */
const requester = (decider: string, head = 'persona Operator {', tail = '') =>
  `${NOTIFY}${head}
  intent: "operate"
  capabilities: [Notify]
  approval { default within 15m capability Notify ${decider} }
}
${tail}`;

const REVIEWER = 'persona Reviewer { intent: "judge" }\n';

describe('the three deciders compile', () => {
  it.each([['role("ops")'], ['requester'], ['agent(Reviewer)']])(
    '%s',
    (decider) => {
      const { errors, warnings } = compile(
        requester(decider, undefined, REVIEWER)
      );
      expect(errors).toEqual([]);
      expect(
        warnings.filter((w) => w.code.startsWith('E_SEMANTIC_12'))
      ).toEqual([]);
    }
  );

  it('a decider on the block, inherited by the entry', () => {
    const source = `${NOTIFY}persona Operator {
  intent: "operate"
  capabilities: [Notify]
  approval { default within 15m agent(Reviewer) capability Notify }
}
${REVIEWER}`;
    expect(compile(source).errors).toEqual([]);
  });
});

describe('E_SEMANTIC_120 — agent(X) names no persona', () => {
  it('an undeclared name, at the name', () => {
    expect(compile(requester('agent(Nobody)')).errors).toEqual([
      {
        code: 'E_SEMANTIC_120',
        span: '8:57-8:63',
        message: 'agent(Nobody) names no declared persona',
      },
    ]);
  });

  it('a declared name that is not a persona', () => {
    const source = requester('agent(Notify)');
    expect(compile(source).errors).toEqual([
      {
        code: 'E_SEMANTIC_120',
        span: '8:57-8:63',
        message:
          'agent(Notify) names a capability, and only a persona decides an approval',
      },
    ]);
  });
});

describe('E_SEMANTIC_121 — no self-designation (G1)', () => {
  it('the requester itself, at the decider', () => {
    // Operator also holds capabilities and an approval, so G2 refuses it too:
    // two true diagnostics, at the same decider.
    expect(compile(requester('agent(Operator)')).errors).toEqual([
      {
        code: 'E_SEMANTIC_121',
        span: '8:51-8:66',
        message: "Persona 'Operator' names itself to approve its own actions",
      },
      {
        code: 'E_SEMANTIC_122',
        span: '8:51-8:66',
        message:
          'agent(Operator) names a persona that does more than decide: it declares capabilities, approval',
      },
    ]);
  });

  it('an ancestor', () => {
    const source = requester(
      'agent(Reviewer)',
      'persona Operator extends Reviewer {',
      REVIEWER
    );
    expect(compile(source).errors.map((e) => [e.code, e.message])).toEqual([
      [
        'E_SEMANTIC_121',
        "Persona 'Operator' names its ancestor 'Reviewer' to approve its actions",
      ],
    ]);
  });

  it('a descendant', () => {
    const source = requester(
      'agent(Reviewer)',
      undefined,
      'persona Reviewer extends Operator { intent: "judge" }\n'
    );
    const codes = compile(source).errors.map((e) => [e.code, e.message]);
    expect(codes).toContainEqual([
      'E_SEMANTIC_121',
      "Persona 'Operator' names its descendant 'Reviewer' to approve its actions",
    ]);
  });

  it('a persona step of the same workflow, at the decider', () => {
    const source = `persona Writer { intent: "w" }
${REVIEWER}workflow Release {
  steps: Writer -> approval("ship", 30m, agent(Writer))
}
`;
    expect(compile(source).errors).toEqual([
      {
        code: 'E_SEMANTIC_121',
        span: '4:42-4:55',
        message:
          "Workflow 'Release' names 'Writer' to approve a step, and 'Writer' runs in the same workflow",
      },
    ]);
  });

  it('a persona the workflow does not invoke is accepted', () => {
    const source = `persona Writer { intent: "w" }
${REVIEWER}workflow Release {
  steps: Writer -> approval("ship", 30m, agent(Reviewer))
}
`;
    expect(compile(source).errors).toEqual([]);
  });
});

describe('E_SEMANTIC_122 — the agent only decides (G2)', () => {
  it.each([
    ['capabilities', '  capabilities: [Notify]'],
    ['access', '  access { url { allow host "a.com" as partner } }'],
    [
      'approval',
      '  approval { default within 1m role("ops") handover gaining }',
    ],
    ['memory', '  memory { see: session }'],
    ['cache', '  cache: exact(ttl: 10m)'],
    // ADR-067 D10: a decision is the decider's own, never handed on.
    ['escalation', '  on_low_confidence: escalate(Writer, below: 0.60)'],
    ['verify', '  verify { honest: "output.no-unsourced-numbers" }'],
  ])('%s', (violation, member) => {
    const source = requester(
      'agent(Reviewer)',
      undefined,
      `persona Reviewer {\n  intent: "judge"\n${member}\n}\n`
    );
    const found = compile(source).errors.filter(
      (e) => e.code === 'E_SEMANTIC_122'
    );
    expect(found).toEqual([
      {
        code: 'E_SEMANTIC_122',
        span: '8:51-8:66',
        message: `agent(Reviewer) names a persona that does more than decide: it declares ${violation}`,
      },
    ]);
  });

  it('inherited from an ancestor, too', () => {
    const source = requester(
      'agent(Reviewer)',
      undefined,
      'persona Base { intent: "b" capabilities: [Notify] }\npersona Reviewer extends Base { intent: "judge" }\n'
    );
    expect(compile(source).errors.map((e) => e.code)).toContain(
      'E_SEMANTIC_122'
    );
  });
});

describe('E_SEMANTIC_123 — one model judging its own request is a warning, never a refusal (Q8)', () => {
  it('the same provider and tier', () => {
    const source = requester(
      'agent(Reviewer)',
      'persona Operator {\n  provider: anthropic',
      'persona Reviewer { intent: "judge" provider: anthropic }\n'
    ).replace('  intent: "operate"\n', '  intent: "operate"\n');
    const { errors, warnings } = compile(source);
    expect(errors).toEqual([]);
    expect(warnings.filter((w) => w.code === 'E_SEMANTIC_123')).toEqual([
      {
        code: 'E_SEMANTIC_123',
        span: '9:51-9:66',
        message:
          "agent(Reviewer) and 'Operator' declare the same provider anthropic, the provider’s default model: one model would judge its own request",
      },
    ]);
  });

  it('another provider, or none declared, says nothing', () => {
    const other = requester(
      'agent(Reviewer)',
      'persona Operator {\n  provider: anthropic',
      'persona Reviewer { intent: "judge" provider: openai }\n'
    );
    expect(
      compile(other).warnings.filter((w) => w.code === 'E_SEMANTIC_123')
    ).toEqual([]);
    expect(
      compile(
        requester('agent(Reviewer)', undefined, REVIEWER)
      ).warnings.filter((w) => w.code === 'E_SEMANTIC_123')
    ).toEqual([]);
  });
});

describe('E_SEMANTIC_096 — a decider only gets stricter down the chain (G8)', () => {
  const chain = (
    parent: string,
    child: string
  ) => `${NOTIFY}${REVIEWER}persona Other { intent: "o" }
persona Base {
  intent: "base"
  capabilities: [Notify]
  approval { default within 15m capability Notify ${parent} }
}
persona Child extends Base {
  intent: "child"
  approval { default within 15m capability Notify ${child} }
}
`;

  it.each([
    ['agent(Reviewer)', 'role("ops")'],
    ['agent(Reviewer)', 'requester'],
    ['requester', 'role("ops")'],
    ['role("ops")', 'role("ops")'],
    ['agent(Reviewer)', 'agent(Reviewer)'],
  ])('%s → %s narrows', (parent, child) => {
    expect(compile(chain(parent, child)).errors).toEqual([]);
  });

  it.each([
    ['role("ops")', 'requester'],
    ['role("ops")', 'agent(Reviewer)'],
    ['requester', 'agent(Reviewer)'],
    ['agent(Reviewer)', 'agent(Other)'],
  ])('%s → %s relaxes', (parent, child) => {
    const found = compile(chain(parent, child)).errors.filter(
      (e) => e.code === 'E_SEMANTIC_096'
    );
    expect(found).toHaveLength(1);
    expect(found[0]!.span).toBe('14:33-14:' + (51 + child.length));
    expect(found[0]!.message).toContain(
      `names a decider no stricter than ${parent}`
    );
  });

  it('another role keeps its own message', () => {
    const found = compile(chain('role("ops")', 'role("sec")')).errors;
    expect(found.map((e) => e.message)).toEqual([
      "Persona 'Child' names another role to approve capability Notify than its ancestor 'Base'",
    ]);
  });
});

describe('Q4 — agent(P) satisfies what risk: critical requires of approval', () => {
  // `Post` writes to a URL: a level from `high` up puts it under approval.
  const critical = (decider: string | null) => `capability Post {
  input { target: Url }
  output { ok: Bool }
}
${REVIEWER}persona Operator {
  intent: "operate"
  risk: critical because "notifies customers"
  lock: "frozen for the release"
  capabilities: [Post]
  access { url { allow host "a.com" as partner } }
  verify { honest: "output.no-unsourced-numbers" }
  constraints { "cite" -> honest }
  ${decider === null ? '' : `approval { default within 15m capability Post ${decider} }`}
}
`;

  it('an agent decider leaves no approval unmet', () => {
    const { errors } = compile(critical('agent(Reviewer)'));
    expect(errors.filter((e) => e.message.includes('lacks'))).toEqual([]);
  });

  it('the mutation: without the entry, approval is unmet', () => {
    const { errors } = compile(critical(null));
    expect(errors.map((e) => e.message).join('\n')).toMatch(
      /lacks: approval of Post/
    );
  });
});
