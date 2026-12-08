/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a path in a value, `Review::Channel.Email` (ADR-041 Addendum A, P1–P7)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Before the addendum an expression read no `::`: an enum exported by a module
 * had a type outside it (`Review::Channel`) and no value. The form is decided
 * by its tokens — `name (:: name)+ . name` — which no position accepted
 * before: an expression has no `::`, a workflow step no `.`. P3 measured, on
 * 2026-12-08 before the change, that a loop bound followed by `:: B` parses as
 * the composition with 0 errors; it must stay so. `parse()` answers ok with
 * its diagnostics, so `value.errors` is what is read.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';

const AB = 'persona A { intent: "a" }\npersona B { intent: "b" }\n';

function parsed(source: string): {
  program: AST.Program;
  errors: { code: string; text: string; message: string }[];
} {
  const result = parse(source);
  if (!result.ok) throw new Error('parse() is expected to return Ok');
  return {
    program: result.value.program,
    errors: result.value.errors.map((error) => ({
      code: error.code,
      text: source.slice(error.span!.start.offset, error.span!.end.offset),
      message: error.message,
    })),
  };
}

function workflow(program: AST.Program): AST.WorkflowDeclaration {
  return program.statements.find(
    (s): s is AST.WorkflowDeclaration => s.kind === 'WorkflowDeclaration'
  )!;
}

function stepsOf(program: AST.Program): AST.WorkflowExpression {
  return workflow(program).body.members.find(
    (m): m is AST.WorkflowStepsDeclaration =>
      m.kind === 'WorkflowStepsDeclaration'
  )!.steps;
}

function whenOf(program: AST.Program): AST.Expression {
  return workflow(program).body.members.find(
    (m): m is AST.WorkflowConditionDeclaration =>
      m.kind === 'WorkflowConditionDeclaration'
  )!.condition;
}

function textOf(source: string, node: { span: AST.ASTNode['span'] }): string {
  return source.slice(node.span.start.offset, node.span.end.offset);
}

/** The member a value path parses to, with the parts of its path. */
function pathMember(expression: AST.Expression): {
  parts: string[];
  property: string;
  member: AST.MemberExpression;
} {
  expect(expression.kind).toBe('MemberExpression');
  const member = expression as AST.MemberExpression;
  expect(member.object.kind).toBe('QualifiedIdentifier');
  expect(member.optional).toBe(false);
  return {
    parts: (member.object as AST.QualifiedIdentifier).parts.map((p) => p.name),
    property: member.property.name,
    member,
  };
}

describe('P1 — a path in a `when:` is a member of a qualified identifier', () => {
  const source = `${AB}workflow W { when: input.c == Review::Channel.Email steps: A }`;
  const { program, errors } = parsed(source);

  it('parses with no error', () => {
    expect(errors).toEqual([]);
  });

  it('is MemberExpression { object: QualifiedIdentifier [Review, Channel], property: Email }', () => {
    const when = whenOf(program) as AST.BinaryExpression;
    const { parts, property, member } = pathMember(when.right);
    expect(parts).toEqual(['Review', 'Channel']);
    expect(property).toBe('Email');
    expect(textOf(source, member)).toBe('Review::Channel.Email');
    const path = member.object as AST.QualifiedIdentifier;
    expect(textOf(source, path)).toBe('Review::Channel');
    expect(path.parts.map((part) => textOf(source, part))).toEqual([
      'Review',
      'Channel',
    ]);
    expect(textOf(source, member.property)).toBe('Email');
  });
});

describe('P2 — a path through nested modules', () => {
  it('Outer::Inner::Channel.Email has three parts', () => {
    const { program, errors } = parsed(
      `${AB}workflow W { when: input == Outer::Inner::Channel.Email steps: A }`
    );
    expect(errors).toEqual([]);
    const when = whenOf(program) as AST.BinaryExpression;
    expect(pathMember(when.right).parts).toEqual(['Outer', 'Inner', 'Channel']);
  });
});

describe('P3 — after a loop bound, `::` stays the composition operator', () => {
  it.each([
    ['while input.ready', 'while', 'MemberExpression'],
    ['until iteration > 2', 'until', 'BinaryExpression'],
    ['for x in input.items', 'for', 'MemberExpression'],
    ['while ready', 'while', 'Identifier'],
  ])(
    'loop A %s :: B is WorkflowComposeExpr[WorkflowLoopExpr, B], 0 error',
    (bound, loopType, boundKind) => {
      const source = `${AB}workflow W { steps: loop A ${bound} :: B }`;
      const { program, errors } = parsed(source);
      expect(errors).toEqual([]);
      const steps = stepsOf(program) as AST.WorkflowComposeExpr;
      expect(steps.kind).toBe('WorkflowComposeExpr');
      expect(steps.workflows).toHaveLength(2);
      const [loop, b] = steps.workflows as [
        AST.WorkflowLoopExpr,
        AST.WorkflowPersonaRef,
      ];
      expect(loop.kind).toBe('WorkflowLoopExpr');
      expect(loop.loopType).toBe(loopType);
      expect((loop.condition ?? loop.iterable)!.kind).toBe(boundKind);
      expect(textOf(source, (loop.condition ?? loop.iterable)!)).toBe(
        bound.replace(/^(while|until|for x in) /, '')
      );
      expect(b.kind).toBe('WorkflowPersonaRef');
      expect(textOf(source, b)).toBe('B');
    }
  );
});

describe('P4 — a value path and the composition on one line', () => {
  it('loop A while input.c == Review::Channel.Email :: B', () => {
    const source = `${AB}workflow W { steps: loop A while input.c == Review::Channel.Email :: B }`;
    const { program, errors } = parsed(source);
    expect(errors).toEqual([]);
    const steps = stepsOf(program) as AST.WorkflowComposeExpr;
    expect(steps.kind).toBe('WorkflowComposeExpr');
    const [loop, b] = steps.workflows as [
      AST.WorkflowLoopExpr,
      AST.WorkflowPersonaRef,
    ];
    const condition = loop.condition as AST.BinaryExpression;
    expect(condition.kind).toBe('BinaryExpression');
    expect(pathMember(condition.right).parts).toEqual(['Review', 'Channel']);
    expect(textOf(source, b)).toBe('B');
  });
});

describe('P5 — an `if` condition and a `when:` written next to steps', () => {
  it('both read, 0 error', () => {
    const source = `${AB}workflow W {\n steps: if input.c == Review::Channel.Email then A else B\n when: input.c != Review::Channel.Sms\n}`;
    const { program, errors } = parsed(source);
    expect(errors).toEqual([]);
    const steps = stepsOf(program) as AST.WorkflowConditionalExpr;
    expect(steps.kind).toBe('WorkflowConditionalExpr');
    expect(
      pathMember((steps.condition as AST.BinaryExpression).right).property
    ).toBe('Email');
    expect(textOf(source, steps.else!)).toBe('B');
    expect(
      pathMember((whenOf(program) as AST.BinaryExpression).right).property
    ).toBe('Sms');
  });
});

describe('P6 — a path is a primary: postfix forms apply after the member', () => {
  function value(text: string): AST.Expression {
    const { program, errors } = parsed(
      `${AB}workflow W { when: ${text} steps: A }`
    );
    expect(errors).toEqual([]);
    return whenOf(program);
  }

  it('Review::Channel.Email.length reads `length` of the member', () => {
    const outer = value('Review::Channel.Email.length') as AST.MemberExpression;
    expect(outer.kind).toBe('MemberExpression');
    expect(outer.property.name).toBe('length');
    expect(pathMember(outer.object as AST.Expression).property).toBe('Email');
  });

  it('[Review::Channel.Email][0] indexes a list holding the member', () => {
    const index = value('[Review::Channel.Email][0]') as AST.IndexExpression;
    expect(index.kind).toBe('IndexExpression');
    const list = index.object as AST.ArrayExpression;
    expect(pathMember(list.elements[0] as AST.Expression).parts).toEqual([
      'Review',
      'Channel',
    ]);
  });

  it('f(Review::Channel.Email) passes the member as an argument', () => {
    const call = value('isNull(Review::Channel.Email)') as AST.CallExpression;
    expect(call.kind).toBe('CallExpression');
    expect(pathMember(call.arguments[0]!).property).toBe('Email');
  });

  it('is a value after a colon, not a type: a persona property holds it', () => {
    const source = 'persona P { intent: "p"\n channel: Review::Channel.Email }';
    const { program, errors } = parsed(source);
    expect(errors).toEqual([]);
    const persona = program.statements[0] as AST.PersonaDeclaration;
    const property = persona.body.members.find(
      (m): m is AST.PropertyDeclaration =>
        m.kind === 'PropertyDeclaration' && m.name.name === 'channel'
    )!;
    expect(property.type).toBeNull();
    expect(pathMember(property.initializer!).property).toBe('Email');
  });

  it('and inside a list value after a colon', () => {
    const { program, errors } = parsed(
      'persona P { intent: "p"\n channels: [Review::Channel.Email, Review::Channel.Sms] }'
    );
    expect(errors).toEqual([]);
    const persona = program.statements[0] as AST.PersonaDeclaration;
    const property = persona.body.members.find(
      (m): m is AST.PropertyDeclaration =>
        m.kind === 'PropertyDeclaration' && m.name.name === 'channels'
    )!;
    expect(property.type).toBeNull();
    expect(
      (property.initializer as AST.ArrayExpression).elements.map(
        (e) => pathMember(e as AST.Expression).property
      )
    ).toEqual(['Email', 'Sms']);
  });
});

describe('P7 — a path with no member is a value (ADR-042 D3), refused when it names no constant', () => {
  // ADR-042 amends ADR-041 A3: `Brand::Company` names a constant, so a path
  // with no `.member` is a `PathExpression` everywhere but at the root of a
  // loop bound. `Review::Channel` names an enum, not a value: the analyzer
  // refuses it at the path (E_TYPE_004), where the parser used to.
  const REVIEW = 'module Review { export enum Channel { Email, Sms } }\n';

  it.each([
    [
      'in a `when:`',
      `${REVIEW}${AB}workflow W { when: input == Review::Channel steps: A }`,
    ],
    [
      'inside a grouping of a loop bound',
      `${REVIEW}${AB}workflow W { steps: loop A while (Review::Channel) :: B }`,
    ],
    [
      'inside a list of a loop bound',
      `${REVIEW}${AB}workflow W { steps: loop A while input == [Review::Channel] :: B }`,
    ],
    [
      'inside the arguments of a call in a loop bound',
      `${REVIEW}${AB}workflow W { steps: loop A while isNull(Review::Channel) :: B }`,
    ],
    [
      'read with ?.',
      `${REVIEW}${AB}workflow W { when: input == Review::Channel?.Email steps: A }`,
    ],
    [
      'in an object value of a property',
      `${REVIEW}persona P { intent: "p"\n pick: { label: "x", c: Review::Channel } }`,
    ],
  ])('%s', (_where, source) => {
    const { program, errors } = parsed(source);
    expect(errors).toEqual([]);
    const analysis = analyze(program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    const refused = analysis.value.errors.filter(
      (error) => error.code === 'E_TYPE_004'
    );
    expect(
      refused.map((error) =>
        source.slice(error.span!.start.offset, error.span!.end.offset)
      )
    ).toEqual(['Review::Channel']);
    expect(refused[0]!.message).toContain('is an enum, not a constant');
    expect(refused[0]!.message).toContain('Review::Channel.Email');
  });

  it('a persona property written `name: Review::Channel` is a value now (ADR-042 D3)', () => {
    // `:` then a qualified name in a persona body, with no `=`, used to be a
    // typed property with no value — refused (E_SEMANTIC_007). It is read
    // as the value it was meant to be.
    const { program, errors } = parsed(
      'persona P { intent: "p"\n channel: Review::Channel }'
    );
    expect(errors).toEqual([]);
    const persona = program.statements[0] as AST.PersonaDeclaration;
    const property = persona.body.members.find(
      (m): m is AST.PropertyDeclaration =>
        m.kind === 'PropertyDeclaration' && m.name.name === 'channel'
    )!;
    expect(property.type).toBeNull();
    expect(property.initializer?.kind).toBe('PathExpression');
  });

  it('in an interface body `key: Review::Channel` stays a type', () => {
    const { program, errors } = parsed(
      'interface I { channel: Review::Channel }'
    );
    expect(errors).toEqual([]);
    const iface = program.statements[0] as AST.InterfaceDeclaration;
    const member = iface.members[0] as AST.PropertySignature;
    expect(member.type.kind).toBe('TypeReference');
  });

  it('a keyword opening a workflow step does not continue a path', () => {
    const { program, errors } = parsed(
      `${AB}workflow W { steps: loop A while ready :: if input then B else A }`
    );
    expect(errors).toEqual([]);
    expect(stepsOf(program).kind).toBe('WorkflowComposeExpr');
  });
});
