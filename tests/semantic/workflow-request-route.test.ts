/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the workflow request channel and `route(R)` (ADR-019), compile side
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-018 built a router whose only caller was host TypeScript: a workflow
 * step named its persona statically and a run carried no request
 * classification at all — the message every step received had `metadata: {}`
 * hard-coded. ADR-019 adds the two halves together:
 *
 *  - `request { topic, tags, priority }`, the defaults a workflow serves;
 *  - `route(R)`, a step whose target a router selects from them.
 *
 * Every refusal below asserts its exact code **and** span, and the parser
 * branch is proven reachable by the AST kind it produces — not by reading the
 * code that is supposed to produce it.
 */

import type * as AST from '../../src/ast';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode } from '../../src/types';

const CAST = `persona BILLING { intent: "billing" }
persona GENERAL { intent: "general" }
persona SENIOR { intent: "senior" }
persona Writer { intent: "write" }
team Desk { members: [BILLING, GENERAL] merge: consensus }
router Support {
  rules: [
    { topic: "billing", route: BILLING },
    { priority: [high, urgent], route: SENIOR }
  ]
  fallback: GENERAL
}
`;

function parsed(source: string) {
  const result = parse(source);
  if (!result.ok) throw new Error('parse() is expected to return Ok');
  return result.value;
}

function diagnostics(source: string) {
  const program = parsed(source);
  expect(program.errors.map((e) => e.message)).toEqual([]);
  const result = analyze(program.program);
  if (!result.ok) throw new Error('analyze() is expected to return Ok');
  return result.value.errors.map((e) => ({
    code: e.code,
    message: e.message.split('\n')[0]!,
    line: e.span?.start.line,
    column: e.span?.start.column,
  }));
}

/** 1-based line and column of the `nth` occurrence of `needle`. */
function at(source: string, needle: string, nth = 0) {
  let index = -1;
  for (let i = 0; i <= nth; i++) {
    index = source.indexOf(needle, index + 1);
    if (index < 0) throw new Error(`"${needle}" not in source`);
  }
  const before = source.slice(0, index).split('\n');
  return { line: before.length, column: before[before.length - 1]!.length + 1 };
}

function workflowOf(source: string, name = 'W'): AST.WorkflowDeclaration {
  const statement = parsed(source).program.statements.find(
    (s): s is AST.WorkflowDeclaration =>
      s.kind === 'WorkflowDeclaration' && s.id.name === name
  );
  if (!statement) throw new Error(`no workflow ${name}`);
  return statement;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                               REACHABILITY
// ═══════════════════════════════════════════════════════════════════════════════

describe('the parser branches are reached', () => {
  const source = `${CAST}
workflow W {
  request { topic: "billing", tags: ["refund", "eu"], priority: high }
  steps: route(Support) -> Writer
}`;

  it('produces a WorkflowRequestDeclaration, not a PropertyDeclaration', () => {
    const kinds = workflowOf(source).body.members.map((m) => m.kind);
    expect(kinds).toEqual([
      'WorkflowRequestDeclaration',
      'WorkflowStepsDeclaration',
    ]);
    const request = workflowOf(source).body
      .members[0] as AST.WorkflowRequestDeclaration;
    expect(
      request.fields.map((f) => [
        f.field.name,
        f.list,
        f.values.map((v) => v.value),
      ])
    ).toEqual([
      ['topic', false, ['billing']],
      ['tags', true, ['refund', 'eu']],
      ['priority', false, ['high']],
    ]);
  });

  it('produces a WorkflowRouteExpr, not a call or a persona reference', () => {
    const steps = workflowOf(source).body.members.find(
      (m): m is AST.WorkflowStepsDeclaration =>
        m.kind === 'WorkflowStepsDeclaration'
    )!.steps as AST.WorkflowSequenceExpr;
    expect(steps.steps.map((s) => s.kind)).toEqual([
      'WorkflowRouteExpr',
      'WorkflowPersonaRef',
    ]);
    expect((steps.steps[0] as AST.WorkflowRouteExpr).router.name).toBe(
      'Support'
    );
  });

  it('leaves `route` and `request` ordinary identifiers elsewhere', () => {
    // Contextual words: no file that used them as names may break.
    const program = parsed(`persona route { intent: "x" }
persona request { intent: "y" }
workflow W { steps: route -> request }`);
    expect(program.errors).toEqual([]);
    const steps = (
      program.program.statements[2] as AST.WorkflowDeclaration
    ).body.members.find(
      (m): m is AST.WorkflowStepsDeclaration =>
        m.kind === 'WorkflowStepsDeclaration'
    )!.steps as AST.WorkflowSequenceExpr;
    expect(steps.steps.map((s) => s.kind)).toEqual([
      'WorkflowPersonaRef',
      'WorkflowPersonaRef',
    ]);
  });

  it('accepts route() anywhere a persona is legal: loops, groups, feedback', () => {
    expect(
      diagnostics(`${CAST}
workflow W {
  request { topic: "billing" }
  steps: Writer <->(3) route(Support) -> (route(Support) || Writer) -> loop route(Support) times 2
}`)
    ).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                          ONE ROUTER PER STEP (parse)
// ═══════════════════════════════════════════════════════════════════════════════

describe('route() takes exactly one router', () => {
  for (const [label, step] of [
    ['no argument', 'route()'],
    ['two arguments', 'route(Support, Desk)'],
  ] as const) {
    it(`refuses ${label}, naming the one-router rule, at the step`, () => {
      const source = `workflow W { steps: ${step} }`;
      const errors = parsed(source).errors;
      expect(errors).toHaveLength(1);
      expect(errors[0]!.code).toBe(ErrorCode.PARSE_UNEXPECTED_TOKEN);
      expect(errors[0]!.message).toContain('route() takes exactly one router');
      expect(errors[0]!.span?.start).toMatchObject(at(source, 'route('));
    });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
//                               E_SEMANTIC_053
// ═══════════════════════════════════════════════════════════════════════════════

describe('E_SEMANTIC_053 — route() names something that is not a router', () => {
  const step = (target: string) => `${CAST}
workflow W { steps: route(${target}) -> Writer }`;

  it('says only that an unknown name is not a router', () => {
    const source = step('Nobody');
    expect(diagnostics(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_ROUTE_UNKNOWN_ROUTER,
        message:
          'route(Nobody): "Nobody" is not a declared router or experiment.',
        ...at(source, 'Nobody'),
      },
    ]);
  });

  it('adds the second sentence for a persona', () => {
    const source = step('BILLING');
    expect(diagnostics(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_ROUTE_UNKNOWN_ROUTER,
        message:
          'route(BILLING): "BILLING" is not a declared router or experiment. "BILLING" is a persona — write it directly as a step; route() takes a router or an experiment.',
        ...at(source, 'BILLING', 3),
      },
    ]);
  });

  it('adds the second sentence for a team', () => {
    const source = step('Desk');
    const [only] = diagnostics(source);
    expect(only).toMatchObject({
      code: ErrorCode.SEMANTIC_ROUTE_UNKNOWN_ROUTER,
      ...at(source, 'Desk', 1),
    });
    expect(only!.message).toContain(
      '"Desk" is a team — write it directly as a step'
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                               E_SEMANTIC_054
// ═══════════════════════════════════════════════════════════════════════════════

describe('E_SEMANTIC_054 — a request nothing reads', () => {
  it('refuses a block when no step routes, at the block', () => {
    const source = `${CAST}
workflow W {
  request { topic: "billing" }
  steps: Writer
}`;
    expect(diagnostics(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_REQUEST_WITHOUT_CONSUMER,
        message: 'Workflow "W" declares request { } but no step routes',
        ...at(source, 'request {'),
      },
    ]);
  });

  it('refuses a field no rule of the router constrains, at the field', () => {
    const source = `${CAST}
router ByTopic {
  rules: [ { topic: "billing", route: BILLING } ]
  fallback: GENERAL
}
workflow W {
  request { topic: "billing", priority: high }
  steps: route(ByTopic)
}`;
    expect(diagnostics(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_REQUEST_WITHOUT_CONSUMER,
        message:
          'request { priority: high } is never read: no rule of router "ByTopic" constrains priority',
        ...at(source, 'priority: high'),
      },
    ]);
  });

  it('refuses an empty block', () => {
    const source = `${CAST}
workflow W {
  request { }
  steps: route(Support)
}`;
    expect(diagnostics(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_REQUEST_WITHOUT_CONSUMER,
        message: 'Workflow "W" declares an empty request { }: it sets nothing',
        ...at(source, 'request {'),
      },
    ]);
  });

  it('counts a route() inside a workflow this one composes', () => {
    // The composed workflow runs under this workflow's request.
    expect(
      diagnostics(`${CAST}
workflow Inner { steps: route(Support) }
workflow W {
  request { topic: "billing" }
  steps: Writer :: Inner
}`)
    ).toEqual([]);
  });

  it('counts a team whose delegate block reads the topic', () => {
    // `delegate { }` dispatches on the message topic, which a run now
    // carries: refusing this block would refuse a field that is read.
    expect(
      diagnostics(`${CAST}
team Routed { members: [BILLING, GENERAL] merge: consensus delegate { billing: BILLING } }
workflow W {
  request { topic: "billing" }
  steps: Routed
}`)
    ).toEqual([]);
  });

  it('does not count a delegate team as a reader of priority', () => {
    const source = `${CAST}
team Routed { members: [BILLING, GENERAL] merge: consensus delegate { billing: BILLING } }
workflow W {
  request { topic: "billing", priority: high }
  steps: Routed
}`;
    expect(diagnostics(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_REQUEST_WITHOUT_CONSUMER,
        message:
          'request { priority: high } is never read: no router a step routes through constrains priority',
        ...at(source, 'priority: high'),
      },
    ]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                    E_SEMANTIC_051 reused, E_SEMANTIC_017
// ═══════════════════════════════════════════════════════════════════════════════

describe('request { } fields use the router vocabulary (E_SEMANTIC_051)', () => {
  const workflow = (body: string) => `${CAST}
workflow W {
  request { ${body} }
  steps: route(Support)
}`;

  it('refuses an unknown field with the router sentence, at the key', () => {
    const source = workflow('topic: "billing", complexity: "0.8"');
    expect(diagnostics(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_ROUTER_UNKNOWN_FIELD,
        message: '"complexity" is not a routing field',
        ...at(source, 'complexity'),
      },
    ]);
  });

  it('refuses a priority outside the vocabulary, at the value', () => {
    const source = workflow('priority: critical');
    expect(diagnostics(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_ROUTER_UNKNOWN_FIELD,
        // The value is not copied into the message; the span names it
        // (ADR-076 C5).
        message: 'request { priority } holds a value that is not a priority',
        ...at(source, 'critical'),
      },
    ]);
  });

  it('refuses a list for a field that holds one value', () => {
    const source = workflow('topic: ["billing", "invoice"]');
    expect(diagnostics(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_ROUTER_UNKNOWN_FIELD,
        message: 'request { topic } holds one value: a request has one subject',
        ...at(source, 'topic: ['),
      },
    ]);
  });

  it('refuses a field declared twice, and a second block', () => {
    const twice = workflow('topic: "billing", topic: "invoice"');
    expect(diagnostics(twice)).toEqual([
      {
        code: ErrorCode.SEMANTIC_DUPLICATE_WORKFLOW_MEMBER,
        message:
          'request { } declares "topic" twice; the second would silently win',
        ...at(twice, 'topic: "invoice"'),
      },
    ]);

    const blocks = `${CAST}
workflow W {
  request { topic: "billing" }
  request { priority: high }
  steps: route(Support)
}`;
    expect(diagnostics(blocks)).toEqual([
      {
        code: ErrorCode.SEMANTIC_DUPLICATE_WORKFLOW_MEMBER,
        message: "Duplicate 'request' in workflow W",
        ...at(blocks, 'request {', 1),
      },
    ]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                               E_SEMANTIC_055
// ═══════════════════════════════════════════════════════════════════════════════

describe('E_SEMANTIC_055 — a router with a single reachable target', () => {
  it('refuses it at the router header', () => {
    const source = `${CAST}
router Constant {
  rules: [
    { topic: "billing", route: GENERAL },
    { priority: high, route: GENERAL }
  ]
  fallback: GENERAL
}`;
    expect(diagnostics(source)).toEqual([
      {
        code: ErrorCode.SEMANTIC_ROUTER_SINGLE_TARGET,
        message:
          'Router "Constant" selects "GENERAL" whatever the request: every rule and the fallback name it',
        ...at(source, 'router Constant'),
      },
    ]);
  });

  it('accepts a router with one rule whose target differs from the fallback', () => {
    // The counter-probe: one rule is enough to decide something.
    expect(
      diagnostics(`${CAST}
router Two {
  rules: [ { topic: "billing", route: BILLING } ]
  fallback: GENERAL
}`)
    ).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                          THE BOUND (ADR-019 D5)
// ═══════════════════════════════════════════════════════════════════════════════

describe('a routed step adds no iteration', () => {
  it('is accepted inside a bounded loop with no new diagnostic', () => {
    expect(
      diagnostics(`${CAST}
workflow W {
  request { topic: "billing" }
  steps: Writer <->(3) route(Support)
}`)
    ).toEqual([]);
  });

  it('leaves an unbounded loop around it refused as before', () => {
    const codes = diagnostics(`${CAST}
workflow W {
  request { topic: "billing" }
  steps: Writer <-> route(Support)
}`).map((d) => d.code);
    expect(codes).toEqual([ErrorCode.SEMANTIC_UNBOUNDED_ITERATION]);
  });
});
