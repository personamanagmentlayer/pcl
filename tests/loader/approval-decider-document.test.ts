/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the three deciders, parsed and written as a document (ADR-038, ADR-006)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `role("x")`, `agent(P)` and `requester` reach the AST as three node kinds,
 * an entry carries at most one, and JSON and YAML write each one so that
 * write → read → write is a fixed point (`approvalToPlain` and
 * `buildApprovalDeclaration` are inverses). A workflow step stays without a
 * document spelling, as every workflow does.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { parseSource } from '../../src/loader';
import { approvalToPlain } from '../../src/loader/writer';
import { generateJSON, generateYAML } from '../../src/codegen';
import type * as AST from '../../src/ast';

const SOURCE = `persona Operator {
  intent: "operate"
  capabilities: [Deploy, Notify, Search]
  approval {
    default within 15m
    role("release-manager")
    capability Deploy within 5m
    capability Notify agent(SafetyReviewer)
    capability Search requester
    handover gaining within 2m role("security")
  }
}
persona SafetyReviewer { intent: "judge" }
`;

function programOf(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

function approvalOf(program: AST.Program): AST.PersonaApprovalDeclaration {
  const operator = program.statements.find(
    (s) =>
      s.kind === 'PersonaDeclaration' &&
      (s as AST.PersonaDeclaration).id.name === 'Operator'
  ) as AST.PersonaDeclaration;
  return operator.body.members.find(
    (m) => m.kind === 'PersonaApprovalDeclaration'
  ) as AST.PersonaApprovalDeclaration;
}

const shape = (node: unknown): unknown =>
  JSON.parse(
    JSON.stringify(node, (key, value) =>
      key === 'span' || key === 'raw' ? undefined : value
    )
  );

describe('the grammar reads three deciders', () => {
  it('as three node kinds, the block’s and each entry’s', () => {
    const approval = approvalOf(programOf(SOURCE));
    expect(approval.decider?.kind).toBe('ApprovalRole');
    expect(
      approval.entries.map((entry) => entry.decider?.kind ?? null)
    ).toEqual([null, 'ApprovalAgent', 'ApprovalRequester', 'ApprovalRole']);
    const agent = approval.entries[1]!.decider as AST.ApprovalAgent;
    expect(agent.persona.name).toBe('SafetyReviewer');
  });

  it('a qualified agent name, as escalate(…) takes one', () => {
    const approval = approvalOf(
      programOf(
        'persona Operator {\n  approval { capability Deploy agent(team::Reviewer) }\n}'
      )
    );
    expect(
      (approval.entries[0]!.decider as AST.ApprovalAgent).persona.name
    ).toBe('team::Reviewer');
  });

  it('an all-uppercase name, which lexes as PERSONA_ID, is a name here too', () => {
    const approval = approvalOf(
      programOf(
        'persona Operator {\n  approval { capability WEB_SEARCH agent(QA) rule PROD }\n}'
      )
    );
    expect(approval.entries.map((entry) => entry.name.name)).toEqual([
      'WEB_SEARCH',
      'PROD',
    ]);
    expect(
      (approval.entries[0]!.decider as AST.ApprovalAgent).persona.name
    ).toBe('QA');
  });

  it.each([
    [
      'capability Deploy role("a") requester',
      'An approval entry carries at most one decider',
    ],
    [
      'capability Deploy agent(Reviewer) role("a")',
      'An approval entry carries at most one decider',
    ],
    [
      'requester agent(Reviewer) capability Deploy',
      'The approval block declares its decider twice',
    ],
  ])('refuses two deciders in one place: %s', (body, expected) => {
    const parsed = parse(`persona Operator {\n  approval { ${body} }\n}`);
    if (!parsed.ok) throw new Error('parse() is expected to return Ok');
    expect(parsed.value.errors.map((e) => e.message).join('\n')).toContain(
      expected
    );
  });

  it('a workflow step takes each decider too', () => {
    for (const decider of ['role("ops")', 'agent(Reviewer)', 'requester']) {
      const program = programOf(
        `persona W { intent: "w" }\nworkflow R {\n  steps: W -> approval("ship", 30m, ${decider})\n}`
      );
      const workflow = program.statements.find(
        (s) => s.kind === 'WorkflowDeclaration'
      ) as AST.WorkflowDeclaration;
      const steps = (
        workflow.body.members.find(
          (m) => m.kind === 'WorkflowStepsDeclaration'
        ) as AST.WorkflowStepsDeclaration
      ).steps;
      const right =
        (steps as AST.WorkflowSequenceExpr).steps?.[1] ??
        (steps as unknown as { right: AST.WorkflowExpression }).right;
      expect((right as AST.WorkflowApprovalExpr).decider).not.toBeNull();
    }
  });
});

describe('JSON and YAML write each decider, and read it back unchanged', () => {
  it.each([
    ['JSON', generateJSON, 'export.json'],
    ['YAML', generateYAML, 'export.yaml'],
  ] as const)('%s is a fixed point', (_label, generate, file) => {
    const program = programOf(SOURCE);
    const document = generate(program);
    const reread = parseSource(document, { file });
    if (!reread.ok) throw new Error('parseSource() is expected to return Ok');
    expect(reread.value.errors.map((e) => e.message)).toEqual([]);
    expect(shape(approvalOf(reread.value.program))).toEqual(
      shape(approvalOf(program))
    );
    expect(generate(reread.value.program)).toBe(document);
  });

  it('spells them role:, agent: and requester: true', () => {
    expect(approvalToPlain(approvalOf(programOf(SOURCE)))).toEqual({
      default_within: '15m',
      role: 'release-manager',
      entries: [
        { capability: 'Deploy', within: '5m' },
        { capability: 'Notify', agent: 'SafetyReviewer' },
        { capability: 'Search', requester: true },
        { handover: 'gaining', within: '2m', role: 'security' },
      ],
    });
  });

  it.each([
    [
      'requester: false',
      '{ capability: Deploy, requester: false }',
      'must be true',
    ],
    [
      'agent: 3',
      '{ capability: Deploy, agent: 3 }',
      'the name of the persona that decides',
    ],
    [
      'two deciders',
      '{ capability: Deploy, agent: Reviewer, role: ops }',
      'carries at most one decider',
    ],
  ])('a document refuses %s', (_label, entry, expected) => {
    const result = parseSource(
      `name: Operator\nintent: x\napproval:\n  entries:\n    - ${entry}\n`,
      { file: 'bad.yaml' }
    );
    if (!result.ok) throw new Error('parseSource() is expected to return Ok');
    expect(result.value.errors.map((e) => e.message).join('\n')).toContain(
      expected
    );
  });
});
