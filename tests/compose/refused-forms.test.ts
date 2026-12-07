/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * ADR-039 — five refused forms, and every consumer past the analyzer fails
 *           closed on them
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The analyzer refuses a decorator, type parameters outside a `type` alias, a
 * nested persona, `#Name` and `skills { @lib::x }`. That holds only for an AST
 * that went through `analyze()`. `Runtime.load` and every target take an AST,
 * and one built by hand — or read past the parser by a future entry point —
 * would otherwise be run or emitted with the form silently dropped: the very
 * defect the refusal ends. So each consumer asks the same walk the analyzer
 * asks, and throws.
 *
 * The three forms the parser now refuses itself are no longer in the AST's
 * types; they are spliced in here through `unknown`, which is what a hand-built
 * AST is.
 */

import type * as AST from '../../src/ast';
import {
  collectGenerationContext,
  generate,
  generatePrompt,
  generateTeamPrompt,
} from '../../src/codegen';
import {
  decoratorRefusal,
  findRefusedForms,
} from '../../src/compose/refused-forms';
import { programAsLoaded } from '../../src/compose/loaded-program';
import { personaToNative } from '../../src/loader/writer';
import { parse } from '../../src/parser';
import { createRuntime } from '../../src/runtime';
import { WorkflowConfigurationError } from '../../src/runtime/workflow/errors';
import { analyze } from '../../src/semantic';
import { ErrorCode } from '../../src/types';

function programOf(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

const SPAN = {
  start: { line: 1, column: 1, offset: 0 },
  end: { line: 1, column: 2, offset: 1 },
};
const ident = (name: string) => ({ kind: 'Identifier', name, span: SPAN });

/** `persona Outer { intent: "o" }` with `extra` appended to its members. */
function outerWith(extra: unknown): AST.Program {
  const program = programOf('persona Outer { intent: "o" }');
  const outer = program.statements[0] as AST.PersonaDeclaration;
  const spliced = {
    ...outer,
    body: {
      ...outer.body,
      members: [...outer.body.members, extra] as unknown as AST.PersonaMember[],
    },
  };
  return { ...program, statements: [spliced] };
}

/** One hand-built AST per refused form, and the code each must produce. */
function cases(): (readonly [string, AST.Program, string])[] {
  return [
    [
      'a decorator',
      programOf('@deprecated persona Outer { intent: "o" }'),
      ErrorCode.SEMANTIC_DECORATOR_REFUSED,
    ],
    [
      'type parameters',
      programOf('persona Outer<T> { intent: "o" }'),
      ErrorCode.SEMANTIC_TYPE_PARAMETERS_REFUSED,
    ],
    [
      'type arguments on extends',
      programOf(
        'persona A { intent: "a" }\npersona Outer extends A<String> { intent: "o" }'
      ),
      ErrorCode.SEMANTIC_TYPE_PARAMETERS_REFUSED,
    ],
    [
      'a nested persona',
      outerWith(programOf('persona Inner { intent: "i" }').statements[0]),
      ErrorCode.SEMANTIC_NESTED_PERSONA_REFUSED,
    ],
    [
      'a #Name value',
      outerWith({
        kind: 'PropertyDeclaration',
        decorators: [],
        modifiers: [],
        name: ident('backup'),
        optional: false,
        type: null,
        initializer: {
          kind: 'PersonaLiteralExpression',
          id: ident('Outer'),
          span: SPAN,
        },
        span: SPAN,
      }),
      ErrorCode.SEMANTIC_PERSONA_LITERAL_REFUSED,
    ],
    [
      'a skills @ref',
      outerWith({
        kind: 'SkillBlock',
        items: [
          {
            kind: 'RefSkill',
            ref: {
              kind: 'QualifiedIdentifier',
              parts: [ident('lib'), ident('review')],
              span: SPAN,
            },
            span: SPAN,
          },
        ],
        span: SPAN,
      }),
      ErrorCode.SEMANTIC_SKILL_REFERENCE_REFUSED,
    ],
  ];
}

describe('the walk finds each form, and nothing else', () => {
  it.each(cases())('%s', (_name, program, code) => {
    expect(findRefusedForms(program).map((form) => form.code)).toEqual([code]);
  });

  it('finds nothing in a program that uses only what PCL accepts', () => {
    const program = programOf(`type Box<T> = { item: T }
type Wrapped = Box<String>
persona A { intent: "a"  @onActivate(Notify) }
export persona B extends A { intent: "b" }
module m { persona C { intent: "c" } }
capability Notify {
  input { channel: String }
  output { ok: Bool }
}`);
    expect(findRefusedForms(program)).toEqual([]);
  });

  it('does not report a persona inside a { } block a second time', () => {
    // The block is refused whole (E_SEMANTIC_063); the persona in it is not
    // nested in a persona, and reporting it would be a cascade.
    const program = programOf('{ persona A { intent: "x" } }');
    expect(findRefusedForms(program)).toEqual([]);
  });

  it('names the outer persona of a nested one', () => {
    const [form] = findRefusedForms(cases()[3]![1]);
    expect(form!.message).toBe(
      'a persona cannot be declared inside another persona (persona Inner inside persona Outer)'
    );
  });
});

describe('the walk cannot be blinded by the shape of a hand-built AST', () => {
  it('G4: judges a shared node at every position, not only the first', () => {
    // One object, top-level *and* a member of another persona's body. With a
    // global "seen" set it was judged once, at its legal top-level position,
    // and the nested position went unreported.
    const program = programOf(
      'persona P { intent: "p" }\npersona Q { intent: "q" }'
    );
    const [p, q] = program.statements as AST.PersonaDeclaration[];
    const shared = {
      ...program,
      statements: [
        p!,
        {
          ...q!,
          body: {
            ...q!.body,
            members: [...q!.body.members, p] as unknown as AST.PersonaMember[],
          },
        },
      ],
    };

    expect(findRefusedForms(shared).map((f) => [f.code, f.message])).toEqual([
      [
        ErrorCode.SEMANTIC_NESTED_PERSONA_REFUSED,
        'a persona cannot be declared inside another persona (persona P inside persona Q)',
      ],
    ]);
    expect(() => createRuntime().load(shared)).toThrow(
      ErrorCode.SEMANTIC_NESTED_PERSONA_REFUSED
    );
  });

  it('G4: still ends on a cycle, and still reports the cyclic position', () => {
    const program = programOf('persona P { intent: "p" }');
    const p = program.statements[0] as AST.PersonaDeclaration;
    (p.body.members as unknown[]).push(p);
    expect(findRefusedForms(program).map((f) => f.code)).toEqual([
      ErrorCode.SEMANTIC_NESTED_PERSONA_REFUSED,
    ]);
  });

  it('G5: sees a non-enumerable decorators property', () => {
    const program = programOf('persona P { intent: "p" }');
    const decorated = programOf('@hidden persona X { intent: "x" }');
    const [decorator] = (decorated.statements[0] as AST.PersonaDeclaration)
      .decorators;
    const p = program.statements[0] as AST.PersonaDeclaration;
    Object.defineProperty(p, 'decorators', {
      value: [decorator],
      enumerable: false,
    });

    expect(findRefusedForms(program).map((f) => f.code)).toEqual([
      ErrorCode.SEMANTIC_DECORATOR_REFUSED,
    ]);
    expect(() => generate(program, { target: 'json' })).toThrow(
      ErrorCode.SEMANTIC_DECORATOR_REFUSED
    );
  });

  it('G5: sees a nested persona behind a non-enumerable members property', () => {
    const program = programOf('persona P { intent: "p" }');
    const inner = programOf('persona Inner { intent: "i" }').statements[0];
    const p = program.statements[0] as AST.PersonaDeclaration;
    Object.defineProperty(p.body, 'members', {
      value: [...p.body.members, inner],
      enumerable: false,
    });

    expect(findRefusedForms(program).map((f) => f.code)).toEqual([
      ErrorCode.SEMANTIC_NESTED_PERSONA_REFUSED,
    ]);
    expect(() => createRuntime().load(program)).toThrow(
      ErrorCode.SEMANTIC_NESTED_PERSONA_REFUSED
    );
  });
});

describe('analyze() refuses them in an AST it did not parse', () => {
  it.each(cases())('%s', (_name, program, code) => {
    const analysis = analyze(program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    expect(analysis.value.errors.map((error) => error.code)).toContain(code);
  });
});

describe('every consumer past the analyzer fails closed', () => {
  it.each(cases())('Runtime.load: %s', (_name, program, code) => {
    const runtime = createRuntime();
    let thrown: unknown;
    try {
      runtime.load(program);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(WorkflowConfigurationError);
    expect((thrown as Error).message).toContain(code);
    // Nothing was loaded: a refusal is whole, never partial.
    expect(runtime.getPersonaDeclaration('Outer')).toBeUndefined();
  });

  it.each(
    cases().flatMap(([name, program, code]) =>
      (['prompt', 'json', 'yaml', 'typescript', 'markdown'] as const).map(
        (target) => [`${target}: ${name}`, program, code, target] as const
      )
    )
  )('generate %s', (_name, program, code, target) => {
    expect(() => generate(program, { target })).toThrow(code);
  });

  it.each(cases())('collectGenerationContext: %s', (_name, program, code) => {
    expect(() => collectGenerationContext(program)).toThrow(code);
  });

  it.each(cases())('programAsLoaded: %s', (_name, program, code) => {
    expect(() => programAsLoaded(program)).toThrow(code);
  });

  it.each(cases())(
    'generatePrompt on the one persona: %s',
    (_name, program, code) => {
      const persona = program.statements.find(
        (s) =>
          s.kind === 'PersonaDeclaration' &&
          (s as AST.PersonaDeclaration).id.name === 'Outer'
      ) as AST.PersonaDeclaration;
      expect(() => generatePrompt(persona)).toThrow(code);
      expect(() =>
        generateTeamPrompt(
          programOf('team T { members: [Outer] }')
            .statements[0] as AST.TeamDeclaration,
          new Map([['Outer', persona]])
        )
      ).toThrow(code);
    }
  );

  it.each(cases())(
    'personaToNative (document writer): %s',
    (_name, program, code) => {
      const persona = program.statements.find(
        (s) =>
          s.kind === 'PersonaDeclaration' &&
          (s as AST.PersonaDeclaration).id.name === 'Outer'
      ) as AST.PersonaDeclaration;
      expect(() => personaToNative(persona)).toThrow(code);
    }
  );

  it('lets a clean program through every consumer', () => {
    const program = programOf(
      'type Box<T> = { item: T }\npersona Outer { intent: "o" }'
    );
    const runtime = createRuntime();
    expect(() => runtime.load(program)).not.toThrow();
    for (const target of [
      'prompt',
      'json',
      'yaml',
      'typescript',
      'markdown',
    ] as const) {
      expect(() => generate(program, { target })).not.toThrow();
    }
    const persona = program.statements[1] as AST.PersonaDeclaration;
    expect(() => personaToNative(persona)).not.toThrow();
  });
});

describe('a decorator a typo away from a hook is pointed at the hook', () => {
  it.each([
    ['onActivte', 'did you mean @onActivate(...)?'],
    ['onComplet', 'did you mean @onComplete(...)?'],
    ['beforeMerg', 'did you mean @beforeMerge(...)?'],
  ])('@%s', (name, suggestion) => {
    expect(decoratorRefusal(name, SPAN).suggestion).toContain(suggestion);
  });

  it('says what to do with a decorator that is no hook at all', () => {
    expect(decoratorRefusal('deprecated', SPAN).suggestion).toMatch(
      /^Remove @deprecated\./
    );
  });

  it('says a hook is a member of its own when the exact name is used', () => {
    expect(decoratorRefusal('onActivate', SPAN).suggestion).toContain(
      'a hook is a member of its own'
    );
  });
});
