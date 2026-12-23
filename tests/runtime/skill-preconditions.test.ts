/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — every place an effective value is fixed re-checks the comparisons
 * (ADR-046 D7, D8)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A guarantee checked at compile time and dropped at swap time is no guarantee
 * (the E_SEMANTIC_033 lesson). A persona's comparisons — its own, its
 * ancestors', and each composed skill's precondition on it — are judged by
 * `Runtime.load` of an AST nobody analysed, by a hot swap, and by every path
 * that changes a value afterwards: `configure`, a session setting carried
 * across a swap, a snapshot restore, a command applied to several personas,
 * and a host's `createPersona`. `explain` lists each as applied, with its
 * source skill; the prompt says nothing of them.
 *
 * The persona-level comparison was silently dropped on every one of these
 * paths before (`case 'ExprConstraint': break;`): the same root cause, judged
 * here by the same tests.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { generate } from '../../src/codegen';
import { parseCommand } from '../../src/commands';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import {
  createPersona,
  createRuntime,
  type PersonaSwap,
  type RuntimeEvent,
} from '../../src/runtime';
import { WorkflowConfigurationError } from '../../src/runtime/workflow/errors';
import { createAuditLog } from '../../src/audit/log';
import { MemorySink } from '../audit/helpers';
import {
  parseAnalysed,
  parseSourceAnalysed,
  itByHost,
  hostVouched,
} from '../helpers/analysed';

function program(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

function personaOf(source: string): AST.PersonaDeclaration {
  const decl = program(source).statements.find(
    (statement): statement is AST.PersonaDeclaration =>
      statement.kind === 'PersonaDeclaration'
  );
  if (!decl) throw new Error('no persona declared');
  return decl;
}

function runtimeWith() {
  const runtime = createRuntime();
  const provider = new ScriptedProvider({
    script: { '*': Array.from({ length: 10 }, () => ({ content: 'ok' })) },
  });
  runtime.setDefaultProvider(provider);
  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  return { runtime, events, provider };
}

function refusalOf(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(WorkflowConfigurationError);
    return (error as Error).message;
  }
  throw new Error('expected a refusal');
}

const BOUNDED = `skill Bounded {
  instructions: "Answer within a short budget"
  constraints { max_tokens <= 8000 }
}
`;

describe('Runtime.load of an AST nobody analysed', () => {
  itByHost('refuses the persona at 9000 and loads the one at 5000 (D3)', () => {
    const { runtime } = runtimeWith();
    expect(
      refusalOf(() =>
        runtime.load(
          program(`${BOUNDED}
persona Wide requires(Bounded) { max_tokens: 9000 }`),
          hostVouched()
        )
      )
    ).toBe(
      'Persona "Wide" cannot compose skill "Bounded" through requires(Bounded): its precondition max_tokens <= 8000 is not met — max_tokens is 9000. ' +
        'Set max_tokens on "Wide" to a value that satisfies it, or stop requiring "Bounded" (E_SEMANTIC_159).'
    );

    const ok = runtimeWith().runtime;
    ok.load(
      program(`${BOUNDED}
persona Narrow requires(Bounded) { max_tokens: 5000 }`),
      hostVouched()
    );
    expect(ok.getPersona('Narrow')!.getState().config.comparisons).toEqual([
      {
        field: 'max_tokens',
        op: '<=',
        value: 8000,
        skill: 'Bounded',
        via: null,
      },
    ]);
  });

  itByHost('names an inherited attachment path (D4)', () => {
    expect(
      refusalOf(() =>
        runtimeWith().runtime.load(
          program(`${BOUNDED}
persona Base requires(Bounded) { max_tokens: 4000 }
persona Child extends Base { max_tokens: 9000 }`),
          hostVouched()
        )
      )
    ).toContain(
      'cannot compose skill "Bounded" through requires(Bounded) inherited from Base'
    );
  });

  itByHost('fails closed on a value the persona does not declare (D5)', () => {
    expect(
      refusalOf(() =>
        runtimeWith().runtime.load(
          program(`${BOUNDED}
persona Silent requires(Bounded) { intent: "x" }`),
          hostVouched()
        )
      )
    ).toContain(
      'needs "Silent" to declare max_tokens, and it declares none — the runtime default is not a declaration'
    );
  });

  itByHost(
    'refuses a skill whose comparison no persona can be held to (D2)',
    () => {
      expect(
        refusalOf(() =>
          runtimeWith().runtime.load(
            program(
              `skill Odd { instructions: "x" constraints { colour == "red" } }`
            ),
            hostVouched()
          )
        )
      ).toContain('(field, E_TYPE_004)');
      expect(
        refusalOf(() =>
          runtimeWith().runtime.load(
            program(
              `skill Odd { instructions: "x" constraints { intent matches "a" } }`
            ),
            hostVouched()
          )
        )
      ).toContain('(operator, E_SEMANTIC_160)');
    }
  );

  itByHost('judges each variant on its own (ADR-043)', () => {
    expect(
      refusalOf(() =>
        runtimeWith().runtime.load(
          program(`
enum Style { Formal = "formal", Casual = "casual" }
skill Strict { instructions: "x" constraints { tone == "formal" } }
persona Writer requires(Strict) {
  param style: Style = Style.Formal
  tone: style
  intent: "Write"
}`),
          hostVouched()
        )
      )
    ).toContain(
      'Persona "Writer[style=Casual]" cannot compose skill "Strict" through requires(Strict): its precondition tone == "formal" is not met — tone is "casual"'
    );
  });

  itByHost(
    'sibling: a persona’s own violated comparison is refused, no longer dropped',
    () => {
      expect(
        refusalOf(() =>
          runtimeWith().runtime.load(
            program(`persona P {
  max_tokens: 9000
  constraints { max_tokens <= 8000 }
}`),
            hostVouched()
          )
        )
      ).toBe(
        'Persona "P": constraint max_tokens <= 8000 (its own constraints) is violated — max_tokens is 9000. Change max_tokens or relax the constraint (E_SEMANTIC_013).'
      );
    }
  );

  itByHost(
    'sibling: an inherited bound is held against the child’s value',
    () => {
      expect(
        refusalOf(() =>
          runtimeWith().runtime.load(
            program(`
persona Base { max_tokens: 4000 constraints { max_tokens <= 8000 } }
persona Child extends Base { max_tokens: 9000 }`),
            hostVouched()
          )
        )
      ).toContain(
        'Persona "Child": constraint max_tokens <= 8000 (constraints inherited from Base) is violated'
      );
    }
  );
});

describe('hot swap (ADR-008) re-judges the new declaration', () => {
  it('refuses a swap that breaks a skill precondition; the old persona stays', () => {
    const { runtime } = runtimeWith();
    runtime.load(
      program(`${BOUNDED}
persona P requires(Bounded) { max_tokens: 4000 }`)
    );
    // A declaration the analysis accepted — against the looser `Bounded` of
    // its own file — swapped into a runtime that holds the stricter one: the
    // swap, not the analysis, refuses it. ADR-080 D2 requires an analysed
    // declaration, and the swap's own re-judgement stays reachable with one.
    const result = runtime.replacePersona(
      personaOf(
        'skill Bounded { instructions: "x" constraints { max_tokens <= 10000 } }\n' +
          'persona P requires(Bounded) { max_tokens: 9000 }'
      )
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain('(E_SEMANTIC_159)');
    expect(runtime.getPersona('P')!.getState().config.maxTokens).toBe(4000);
  });

  itByHost(
    'refuses a reload that breaks a persona’s own comparison (sibling)',
    () => {
      const { runtime } = runtimeWith();
      runtime.load(
        program(
          `persona P { max_tokens: 4000 constraints { max_tokens <= 8000 } }`
        ),
        hostVouched()
      );
      expect(
        refusalOf(() =>
          runtime.load(
            program(
              `persona P { max_tokens: 9000 constraints { max_tokens <= 8000 } }`
            ),
            hostVouched()
          )
        )
      ).toContain('(E_SEMANTIC_013)');
      expect(runtime.getPersona('P')!.getState().config.maxTokens).toBe(4000);
    }
  );

  it('a skill re-declared by a later load is judged against every persona composing it', () => {
    const { runtime } = runtimeWith();
    runtime.load(
      program(`${BOUNDED}
persona P requires(Bounded) { max_tokens: 4000 }`)
    );
    expect(
      refusalOf(() =>
        runtime.load(
          program(
            `skill Bounded { instructions: "tighter" constraints { max_tokens <= 2000 } }`
          )
        )
      )
    ).toContain(
      'its precondition max_tokens <= 2000 is not met — max_tokens is 4000'
    );
    // Refused whole: the registry and the persona both keep the old skill.
    expect(runtime.getSkillFragment('Bounded')!.preconditions[0]!.value).toBe(
      8000
    );
    const kept = runtime.getPersona('P')!.getState().config;
    expect(kept.fragmentInstructions).toEqual([
      { from: 'Bounded', text: 'Answer within a short budget' },
    ]);

    runtime.load(
      program(
        `skill Bounded { instructions: "tighter" constraints { max_tokens <= 5000 } }`
      )
    );
    const rebuilt = runtime.getPersona('P')!.getState().config;
    expect(rebuilt.fragmentInstructions).toEqual([
      { from: 'Bounded', text: 'tighter' },
    ]);
    expect(rebuilt.comparisons.map((c) => c.value)).toEqual([5000]);
  });

  it('drops a session setting the new declaration’s precondition refuses', () => {
    const { runtime, events } = runtimeWith();
    runtime.load(
      program(`skill Calm { instructions: "x" }
persona P requires(Calm) { tone: formal }`)
    );
    runtime.getPersona('P')!.configure({ tone: 'casual' });

    const result = runtime.replacePersona(
      personaOf(`persona P requires(Strict) { tone: formal }`)
    );
    // `Strict` is not loaded yet: the swap is refused for the missing skill.
    expect(result.ok).toBe(false);

    runtime.load(
      program(`skill Strict { instructions: "x" constraints { tone == "formal" } }
persona P requires(Strict) { tone: formal }`)
    );
    const swap = events.find(
      (event): event is RuntimeEvent & PersonaSwap =>
        event.type === 'persona:swapped'
    )!;
    expect(swap.overridden).toEqual(['tone']);
    expect(swap.preserved).toEqual([]);
    expect(runtime.getPersona('P')!.getState().config.tone).toBe('formal');
  });
});

describe('a value changed after the build is judged too', () => {
  function loaded() {
    const { runtime } = runtimeWith();
    runtime.load(
      program(`${BOUNDED}
skill Strict { instructions: "x" constraints { tone == "formal" } }
persona Own { max_tokens: 4000 constraints { max_tokens <= 8000 } }
persona Free { tone: formal }
persona Hosted requires(Bounded, Strict) { max_tokens: 4000 tone: formal }`)
    );
    return runtime;
  }

  it('configure refuses a value that breaks a skill precondition', () => {
    const persona = loaded().getPersona('Hosted')!;
    expect(refusalOf(() => persona.configure({ maxTokens: 9000 }))).toBe(
      'Persona "Hosted": max_tokens 9000 breaks the precondition max_tokens <= 8000 of skill "Bounded" (requires(Bounded)), so it is not applied (E_SEMANTIC_159). ' +
        "Choose a value that satisfies it; the precondition is the file's, and only a different file lifts it."
    );
    expect(persona.getState().config.maxTokens).toBe(4000);
    persona.configure({ maxTokens: 7000 });
    expect(persona.getState().config.maxTokens).toBe(7000);
  });

  it('sibling: configure refuses a value that breaks the persona’s own comparison', () => {
    const persona = loaded().getPersona('Own')!;
    expect(refusalOf(() => persona.configure({ maxTokens: 9000 }))).toContain(
      'breaks the constraint max_tokens <= 8000 (its own constraints), so it is not applied (E_SEMANTIC_013)'
    );
    expect(persona.getState().config.maxTokens).toBe(4000);
  });

  it('configure cannot replace the comparisons themselves', () => {
    const persona = loaded().getPersona('Hosted')!;
    expect(refusalOf(() => persona.configure({ comparisons: [] }))).toContain(
      'comparisons are declared in the file and cannot be configured (ADR-046)'
    );
    expect(persona.getState().config.comparisons).toHaveLength(2);
  });

  it('a snapshot restore that breaks a precondition is refused, the instance untouched', () => {
    const persona = loaded().getPersona('Hosted')!;
    const before = persona.getState();
    const outcome = persona.restore({
      state: { ...before, config: { ...before.config, tone: 'casual' } },
      shortTermMemory: [],
      contextData: {},
      factsData: {},
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error.message).toContain('(E_SEMANTIC_159)');
    expect(persona.getState()).toBe(before);
  });

  it('a restore brings back only what a session may set; the rest is the file’s', () => {
    const persona = loaded().getPersona('Hosted')!;
    const before = persona.getState();
    const outcome = persona.restore({
      state: {
        ...before,
        config: {
          ...before.config,
          maxTokens: 9000,
          capabilityRounds: 100000,
          constraints: [],
          fragmentInstructions: [],
          composedFrom: [],
          verbosity: 'detailed',
        },
      },
      shortTermMemory: [],
      contextData: {},
      factsData: {},
    });
    expect(outcome.ok).toBe(true);
    const after = persona.getState().config;
    expect(after.maxTokens).toBe(4000);
    expect(after.capabilityRounds).toBe(before.config.capabilityRounds);
    expect(after.fragmentInstructions).toEqual(
      before.config.fragmentInstructions
    );
    expect(after.composedFrom).toEqual(before.config.composedFrom);
    expect(after.verbosity).toBe('detailed');
  });

  it('a restore cannot bring other comparisons in with the snapshot', () => {
    const persona = loaded().getPersona('Hosted')!;
    const before = persona.getState();
    const outcome = persona.restore({
      state: { ...before, config: { ...before.config, comparisons: [] } },
      shortTermMemory: [],
      contextData: {},
      factsData: {},
    });
    expect(outcome.ok).toBe(true);
    expect(persona.getState().config.comparisons).toEqual(
      before.config.comparisons
    );
  });

  it('a command applied to several personas is refused whole', async () => {
    const runtime = loaded();
    runtime.activate('Free');
    runtime.activate('Hosted');
    const command = parseCommand('/persona tone=casual');
    if (!command.ok) throw new Error('command');
    const result = await runtime.execute(command.value);
    expect(result.ok).toBe(false);
    expect(result.summary).toContain(
      'tone "casual" breaks the precondition tone == "formal" of skill "Strict"'
    );
    // Neither changed: `Free` comes first and would have been configured
    // before `Hosted` refused, had the command not asked every persona first.
    expect(runtime.getPersona('Free')!.getState().config.tone).toBe('formal');
    expect(runtime.getPersona('Hosted')!.getState().config.tone).toBe('formal');
  });

  it('createPersona refuses a configuration its own comparisons break', () => {
    expect(
      refusalOf(() =>
        createPersona('id', 'Hand', {
          maxTokens: 9000,
          comparisons: [
            {
              field: 'max_tokens',
              op: '<=',
              value: 8000,
              skill: null,
              via: null,
            },
          ],
        })
      )
    ).toContain('(E_SEMANTIC_013)');
  });
});

describe('D8 — explain lists each comparison as applied; the prompt says nothing', () => {
  it('names the source skill and the path', async () => {
    const { runtime } = runtimeWith();
    runtime.load(
      program(`${BOUNDED}
persona Base requires(Bounded) {
  max_tokens: 4000
  constraints { temperature <= 0.5 }
  temperature: 0.2
}
persona Child extends Base { max_tokens: 6000 }`)
    );
    const command = parseCommand('/persona explain Child');
    if (!command.ok) throw new Error('command');
    const result = await runtime.execute(command.value);
    const lines = result.summary.split('\n');
    const at = lines.indexOf('  compared at load and at every change:');
    expect(at).toBeGreaterThan(0);
    expect(lines.slice(at + 1, at + 3)).toEqual([
      '    ✓ temperature <= 0.5 — constraints inherited from Base — applied; now 0.2',
      '    ✓ max_tokens <= 8000 — precondition of the Bounded skill, through requires(Bounded) inherited from Base — applied; now 6000',
    ]);
    expect(result.data).toMatchObject({
      comparisons: [
        { rule: 'temperature <= 0.5', skill: null, via: 'Base', applied: true },
        {
          rule: 'max_tokens <= 8000',
          skill: 'Bounded',
          via: 'Base',
          applied: true,
        },
      ],
    });
  });

  it('the compiled prompt and the executed one carry no precondition', async () => {
    const source = `${BOUNDED}
persona P requires(Bounded) { intent: "Summarise" max_tokens: 4000 }`;
    const compiled = generate(program(source), { target: 'prompt' });
    expect(compiled).toContain('Answer within a short budget');
    expect(compiled).not.toContain('8000');
    const { runtime, provider } = runtimeWith();
    runtime.load(program(source));
    runtime.activate('P');
    await runtime.send('P', 'hello');
    const executed = provider.requests[0]!.systemPrompt ?? '';
    expect(executed).toContain('Answer within a short budget');
    expect(executed).not.toContain('8000');
  });
});

describe('the five targets', () => {
  const SOURCE = `${BOUNDED}
persona P requires(Bounded) {
  intent: "Summarise"
  max_tokens: 4000
  constraints { max_tokens >= 1000 }
}`;

  it('TypeScript writes the comparisons the generated persona is built with', () => {
    const ts = generate(program(SOURCE), { target: 'typescript' });
    expect(ts).toContain(
      'comparisons: [{"field":"max_tokens","op":">=","value":1000,"skill":null,"via":null},{"field":"max_tokens","op":"<=","value":8000,"skill":"Bounded","via":null}],'
    );
  });

  it('Markdown documents each, with its source', () => {
    const md = generate(program(SOURCE), { target: 'markdown' });
    expect(md).toContain(
      '- `max_tokens >= 1000` — checked at load and at every change'
    );
    expect(md).toContain(
      '- `max_tokens <= 8000` — checked at load and at every change _(precondition of skill Bounded, through requires(Bounded))_'
    );
  });

  it('a target refuses a program whose persona breaks a precondition', () => {
    const broken = `${BOUNDED}
persona P requires(Bounded) { intent: "x" max_tokens: 9000 }`;
    for (const target of ['prompt', 'typescript', 'markdown'] as const) {
      expect(() => generate(program(broken), { target })).toThrow(
        /E_SEMANTIC_159/
      );
    }
  });

  itByHost.each(['json', 'yaml'] as const)(
    '%s: read → write → read is a fixed point, and the precondition still refuses',
    (format) => {
      const once = generate(program(SOURCE), { target: format });
      const reread = parseSourceAnalysed(once, { format });
      if (!reread.ok) throw new Error('read');
      expect(reread.value.errors.map((e) => e.message)).toEqual([]);
      const twice = generate(reread.value.program, { target: format });
      expect(twice).toBe(once);

      const { runtime } = runtimeWith();
      runtime.load(reread.value.program, hostVouched());
      expect(
        runtime.getPersona('P')!.getState().config.comparisons
      ).toHaveLength(2);

      const violating = parseSourceAnalysed(once.replace('4000', '9000'), {
        format,
      });
      if (!violating.ok) throw new Error('read');
      expect(
        refusalOf(() =>
          runtimeWith().runtime.load(violating.value.program, hostVouched())
        )
      ).toContain('(E_SEMANTIC_159)');
    }
  );
});

describe('the judged value is the applied value, and a refused load changes nothing', () => {
  itByHost(
    'a child’s second spelling overrides the parent’s first, and is what is judged',
    () => {
      const source = `${BOUNDED}
persona Base { max_tokens: 4000 }
persona Child extends Base requires(Bounded) { maxTokens: 9000 }`;
      expect(
        refusalOf(() =>
          runtimeWith().runtime.load(program(source), hostVouched())
        )
      ).toContain(
        'its precondition max_tokens <= 8000 is not met — max_tokens is 9000'
      );
      const { runtime } = runtimeWith();
      runtime.load(
        program(`persona Base { max_tokens: 4000 }
persona Child extends Base { maxTokens: 9000 }`),
        hostVouched()
      );
      expect(runtime.getPersona('Child')!.getState().config.maxTokens).toBe(
        9000
      );
    }
  );

  itByHost(
    'a value the runtime does not apply is not judged as if it were',
    () => {
      expect(
        refusalOf(() =>
          runtimeWith().runtime.load(
            program(`${BOUNDED}
persona P requires(Bounded) { max_tokens: (4000) }`),
            hostVouched()
          )
        )
      ).toContain('(E_SEMANTIC_160)');
    }
  );

  it('a refused load leaves the skill registry exactly as it was', () => {
    const { runtime } = runtimeWith();
    runtime.load(program('skill S { instructions: "s1" }'));
    refusalOf(() =>
      runtime.load(
        program(`skill S { instructions: "s2" }
skill T { instructions: "t" constraints { max_tokens <= 10 } }
persona Q requires(T) { max_tokens: 99 }`),
        hostVouched()
      )
    );
    expect(runtime.getSkillFragment('S')!.instructions).toBe('s1');
    expect(runtime.getSkillFragment('T')).toBeNull();

    refusalOf(() =>
      runtime.load(
        program(`skill S { instructions: "s3" }
skill Odd { instructions: "x" constraints { colour == "red" } }`),
        hostVouched()
      )
    );
    expect(runtime.getSkillFragment('S')!.instructions).toBe('s1');
    expect(runtime.getSkillFragment('Odd')).toBeNull();
  });

  it('a re-declared skill rebuilds its composers in every module, or none', () => {
    const { runtime } = runtimeWith();
    runtime.load(
      program(`skill Bounded { instructions: "old" constraints { max_tokens <= 8000 } }
persona A requires(Bounded) { max_tokens: 3000 }
module N { persona B requires(Bounded) { max_tokens: 4000 } }`)
    );
    expect(
      refusalOf(() =>
        runtime.load(
          program(
            `skill Bounded { instructions: "new" constraints { max_tokens <= 3500 } }`
          )
        )
      )
    ).toContain('Persona "N::B" cannot compose skill "Bounded"');
    // `A` satisfies the new bound, and is not rebuilt either: the refusal
    // came before anything was installed.
    expect(
      runtime.getPersona('A')!.getState().config.fragmentInstructions
    ).toEqual([{ from: 'Bounded', text: 'old' }]);
    expect(runtime.getSkillFragment('Bounded')!.instructions).toBe('old');
  });

  it('a rebuild the load would refuse is refused before the program loads anything', () => {
    const { runtime } = runtimeWith();
    runtime.load(
      program(`${BOUNDED}
persona A requires(Bounded) { max_tokens: 4000 }`)
    );
    refusalOf(() =>
      runtime.load(
        program(`skill Bounded { instructions: "x" constraints { max_tokens <= 100 } }
persona Newcomer { intent: "arrives with the refused file" }`)
      )
    );
    expect(runtime.getPersona('Newcomer')).toBeUndefined();
  });

  it('a skill a later load adds in a module rebuilds the persona it now shadows for (ADR-041)', () => {
    const { runtime } = runtimeWith();
    runtime.load(
      program(`skill Careful { instructions: "top" }
module M { persona P requires(Careful) { max_tokens: 4000 } }`)
    );
    expect(
      refusalOf(() =>
        runtime.load(
          program(
            `module M { skill Careful { instructions: "inner" constraints { max_tokens <= 2000 } } }`
          )
        )
      )
    ).toContain('Persona "M::P" cannot compose skill "M::Careful"');
    expect(runtime.getSkillFragment('M::Careful')).toBeNull();

    runtime.load(
      program(`module M { skill Careful { instructions: "inner" } }`)
    );
    expect(runtime.getPersona('M::P')!.getState().config.composedFrom).toEqual([
      'M::Careful',
    ]);
  });

  it('a refused text is never repeated in the refusal, only its length', () => {
    const { runtime } = runtimeWith();
    runtime.load(
      program(`skill Exact { instructions: "x" constraints { intent == "Review" } }
persona P requires(Exact) { intent: "Review" }`)
    );
    const message = refusalOf(() =>
      runtime.getPersona('P')!.configure({ intent: 'TopSecretCo account' })
    );
    expect(message).toContain('intent a text of 19 characters breaks');
    expect(message).not.toContain('TopSecretCo');
  });

  it('createPersona with a comparison on a setting it does not state is refused', () => {
    expect(
      refusalOf(() =>
        createPersona('id', 'Hand', {
          comparisons: [
            {
              field: 'max_tokens',
              op: '<=',
              value: 8000,
              skill: 'Bounded',
              via: null,
            },
          ],
        })
      )
    ).toContain('states no max_tokens: the default is not a declaration');
  });
});

describe('second review round', () => {
  itByHost.each([
    ['temperature: (0.1)', 'temperature <= 0.2'],
    ['temperature: +0.1', 'temperature <= 0.2'],
    ['temperature: -0.1', 'temperature <= 0.2'],
    ['prompt_cache: !false', 'prompt_cache == true'],
    ['intent: ("Review")', 'intent == "Review"'],
  ])(
    'a value the runtime would not apply (%s) is not judged as applied',
    (value, rule) => {
      expect(
        refusalOf(() =>
          runtimeWith().runtime.load(
            program(`skill Det { instructions: "x" constraints { ${rule} } }
persona P requires(Det) { ${value} }`),
            hostVouched()
          )
        )
      ).toContain('(E_SEMANTIC_160)');
    }
  );

  it('the snapshot command asks every persona before restoring any', async () => {
    const { runtime } = runtimeWith();
    runtime.load(
      program(`skill Strict { instructions: "x" }
persona Free { tone: formal }
persona Hosted requires(Strict) { tone: formal }`)
    );
    runtime.activate('Free');
    runtime.activate('Hosted');
    const run = async (line: string) => {
      const command = parseCommand(line);
      if (!command.ok) throw new Error(line);
      return runtime.execute(command.value);
    };
    expect((await run('/persona tone=casual')).ok).toBe(true);
    expect((await run('/persona snapshot save casual')).ok).toBe(true);
    expect((await run('/persona tone=formal')).ok).toBe(true);
    runtime.load(
      program(
        `skill Strict { instructions: "x" constraints { tone == "formal" } }`
      )
    );

    const restored = await run('/persona snapshot load casual');
    expect(restored.ok).toBe(false);
    expect(restored.summary).toContain(
      'breaks the precondition tone == "formal" of skill "Strict"'
    );
    // `Free` comes first in the snapshot and would have been restored to
    // casual before `Hosted` refused, had the command not asked both first.
    expect(runtime.getPersona('Free')!.getState().config.tone).toBe('formal');
  });

  itByHost('tier is no precondition field, and configure refuses it', () => {
    expect(
      refusalOf(() =>
        runtimeWith().runtime.load(
          program(
            `skill Odd { instructions: "x" constraints { tier == deep } }`
          ),
          hostVouched()
        )
      )
    ).toContain('(field, E_TYPE_004)');
    const { runtime } = runtimeWith();
    runtime.load(program('persona P { tier: fast }'), hostVouched());
    expect(
      refusalOf(() => runtime.getPersona('P')!.configure({ tier: 'deep' }))
    ).toContain('tier is declared in the file and resolved to a model at load');
    expect(runtime.getPersona('P')!.getState().config.tier).toBe('fast');
  });
});

describe('third review round', () => {
  it('a load refused by a later persona installs nothing, and reports no swap', () => {
    const { runtime, events } = runtimeWith();
    runtime.load(
      program(`skill S { instructions: "strict" constraints { max_tokens <= 100 } }
persona Base requires(S) { max_tokens: 50 }`)
    );
    events.length = 0;
    refusalOf(() =>
      runtime.load(
        program(`skill S { instructions: "loose" }
skill N { instructions: "n" constraints { max_tokens <= 10 } }
persona Base requires(S, N) { max_tokens: 5 }
persona Q requires(N) { max_tokens: 5000 }`),
        hostVouched()
      )
    );
    const base = runtime.getPersona('Base')!.getState().config;
    expect(base.maxTokens).toBe(50);
    expect(base.composedFrom).toEqual(['S']);
    expect(base.fragmentInstructions).toEqual([{ from: 'S', text: 'strict' }]);
    expect(runtime.getPersona('Q')).toBeUndefined();
    expect(runtime.getSkillFragment('N')).toBeNull();
    expect(events.some((event) => event.type === 'persona:swapped')).toBe(
      false
    );
    expect(
      refusalOf(() =>
        runtime.getPersona('Base')!.configure({ maxTokens: 9999 })
      )
    ).toContain('(E_SEMANTIC_159)');
  });

  it('a persona composing a declared skill is not rebuilt by an unrelated load', () => {
    const { runtime, events } = runtimeWith();
    runtime.load(
      program(
        'skill H { instructions: "h" }\npersona P requires(H) { max_tokens: 10 }'
      )
    );
    events.length = 0;
    runtime.load(program('persona Z { intent: "z" }'));
    runtime.load(program('persona Y { intent: "y" }'));
    expect(events.some((event) => event.type === 'persona:swapped')).toBe(
      false
    );
  });

  it('RuntimeConfig.skills is removed, and refused rather than ignored (ADR-053 A1)', () => {
    expect(() =>
      createRuntime({ skills: new Map() } as unknown as Parameters<
        typeof createRuntime
      >[0])
    ).toThrow('RuntimeConfig.skills was removed');
  });

  it('the snapshot command judges what restore applies, not the file’s keys', async () => {
    const { runtime } = runtimeWith();
    runtime.load(
      program(`skill Strict { instructions: "x" }
persona Hosted requires(Strict) { max_tokens: 9000 }`)
    );
    runtime.activate('Hosted');
    const run = async (line: string) => {
      const command = parseCommand(line);
      if (!command.ok) throw new Error(line);
      return runtime.execute(command.value);
    };
    expect((await run('/persona snapshot save wide')).ok).toBe(true);
    runtime.load(
      program(`skill Strict { instructions: "x" constraints { max_tokens <= 8500 } }
persona Hosted requires(Strict) { max_tokens: 8000 }`)
    );
    // The snapshot's 9000 is a file value: restore keeps the file's 8000.
    expect((await run('/persona snapshot load wide')).ok).toBe(true);
    expect(runtime.getPersona('Hosted')!.getState().config.maxTokens).toBe(
      8000
    );
  });
});

describe('Runtime.load is transactional past its personas (ROADMAP P1, decided 2026-12-18)', () => {
  it('a team refused after the personas installed leaves neither them nor the skill they composed', () => {
    const { runtime, events } = runtimeWith();
    expect(
      refusalOf(() =>
        runtime.load(
          program(`skill S { instructions: "s" }
persona New requires(S) { intent: "n" }
team T { members: [New] merge: custom(Nope) }`)
        )
      )
    ).toContain('Team "T"');
    // Once pinned as the residual: the persona stayed, with its skill.
    expect(runtime.getPersona('New')).toBeUndefined();
    expect(runtime.getSkillFragment('S')).toBeNull();
    expect(events).toEqual([]);
  });
});

describe('a load refused before it installs leaves the runtime as it was', () => {
  const FAIL = `skill T { instructions: "t" constraints { max_tokens <= 10 } }
persona Q requires(T) { max_tokens: 99 }`;

  function withHandlers(names: readonly string[], calls: string[] = []) {
    const runtime = createRuntime({
      capabilities: new Map(
        names.map((name) => [
          name,
          async () => {
            calls.push(name);
            return { ok: true };
          },
        ])
      ),
    });
    runtime.setDefaultProvider(
      new ScriptedProvider({ script: { '*': [{ content: 'ok' }] } })
    );
    return runtime;
  }

  it('a capability shape and a capability only the refused file declared', () => {
    const runtime = withHandlers(['lookup', 'fresh']);
    runtime.load(
      program(`fn lookup(q: String) -> { ok: Bool }
persona A { intent: "a" capabilities: [lookup] }`)
    );
    const before = runtime.getCapabilityDeclaration('lookup');
    refusalOf(() =>
      runtime.load(
        program(`fn lookup(n: Number, extra: String) -> { ok: Bool }
fn fresh(q: String) -> { ok: Bool }
${FAIL}`),
        hostVouched()
      )
    );
    expect(runtime.getCapabilityDeclaration('lookup')).toBe(before);
    expect(runtime.getCapabilityDeclaration('fresh')).toBeNull();
  });

  it('an interface and its fns', () => {
    const runtime = withHandlers(['Searchable::search', 'Searchable::find']);
    runtime.load(
      program(`interface Searchable { fn search(q: String) -> { ok: Bool } }
persona L implements Searchable { intent: "l" }`)
    );
    refusalOf(() =>
      runtime.load(
        program(`interface Searchable { fn find(q: Number) -> { ok: Bool } }
${FAIL}`),
        hostVouched()
      )
    );
    expect(
      runtime.getCapabilityDeclaration('Searchable::search')
    ).not.toBeNull();
    expect(runtime.getCapabilityDeclaration('Searchable::find')).toBeNull();
  });

  itByHost(
    'a parent: a later child inherits the installed one, not the refused one',
    () => {
      const { runtime } = runtimeWith();
      runtime.load(
        program(`skill S { instructions: "s" constraints { max_tokens <= 100 } }
persona Base requires(S) { max_tokens: 50 }`),
        hostVouched()
      );
      refusalOf(() =>
        runtime.load(
          program(`persona Base { max_tokens: 9000 }\n${FAIL}`),
          hostVouched()
        )
      );
      runtime.load(
        program('persona Child extends Base { intent: "c" }'),
        hostVouched()
      );
      const child = runtime.getPersona('Child')!.getState().config;
      expect(child.maxTokens).toBe(50);
      expect(child.composedFrom).toEqual(['S']);
      expect(child.comparisons.map((c) => c.value)).toEqual([100]);
      // A persona only the refused file declared is no parent either.
      refusalOf(() =>
        runtime.load(
          program(`persona Ghost { intent: "g" }\n${FAIL}`),
          hostVouched()
        )
      );
      expect(
        refusalOf(() =>
          runtime.load(
            program('persona Kid extends Ghost { intent: "k" }'),
            hostVouched()
          )
        )
      ).toContain('"Ghost", which is not declared');
    }
  );

  it('hooks: a dry build binds none', async () => {
    const calls: string[] = [];
    const runtime = withHandlers(['seen', 'said'], calls);
    const CAPS = `capability seen { input { persona: String } output { ok: Bool } }
capability said { input { persona: String } output { ok: Bool } }`;
    runtime.load(
      program(`${CAPS}
persona W { intent: "w" capabilities: [seen, said] @onActivate(seen) }`)
    );
    refusalOf(() =>
      runtime.load(
        program(`${CAPS}
persona W { intent: "w" capabilities: [seen, said] @onActivate(said) }
persona R requires(Missing) { intent: "r" }`),
        hostVouched()
      )
    );
    runtime.activate('W');
    await runtime.settleHooks();
    expect(calls).toEqual(['seen']);
  });

  it('a refusal after installing reports the refusal alone: nothing was applied', () => {
    const { runtime } = runtimeWith();
    const message = refusalOf(() =>
      runtime.load(
        program(`skill S { instructions: "s" }
persona New requires(S) { intent: "n" }
team T { members: [New] merge: custom(Nope) }`)
      )
    );
    expect(message).not.toContain('partly applied');
    expect(runtime.hasPersona('New')).toBe(false);
  });
});

describe('a build tried and discarded writes nothing the running persona reads', () => {
  // The audit policy is read at every invocation by persona name; its map is
  // private, and read here only to pin that a discarded build leaves it.
  const policies = (runtime: ReturnType<typeof createRuntime>) =>
    [
      ...(
        runtime as unknown as { auditPolicies: Map<string, { level: string }> }
      ).auditPolicies.entries(),
    ].map(([name, policy]) => [name, policy.level]);

  function audited() {
    const runtime = createRuntime({
      audit: createAuditLog({ sink: new MemorySink() }),
    });
    runtime.load(
      program(
        'persona W { intent: "w" audit: { auditability: { audit_level: "full" } } }'
      )
    );
    return runtime;
  }

  it('a refused load leaves the running persona’s audit policy', () => {
    const runtime = audited();
    refusalOf(() =>
      runtime.load(
        program(`persona W { intent: "w" }
persona N { intent: "n" audit: { auditability: { audit_level: "full" } } }
persona R requires(Missing) { intent: "r" }`),
        hostVouched()
      )
    );
    expect(policies(runtime)).toEqual([['W', 'full']]);
  });

  it('a dry run that is never applied leaves it too', () => {
    const runtime = audited();
    expect(
      runtime.canReplacePersonas([personaOf('persona W { intent: "w" }')]).ok
    ).toBe(true);
    expect(policies(runtime)).toEqual([['W', 'full']]);
  });

  itByHost(
    'a refusal after installing leaves the persona it would have rebuilt as it was',
    () => {
      const { runtime } = runtimeWith();
      runtime.load(
        program(`skill S { instructions: "s" constraints { max_tokens <= 100 } }
persona P requires(S) { max_tokens: 50 }`),
        hostVouched()
      );
      const p = runtime.getPersona('P')!;
      const fragment = runtime.getSkillFragment('S');
      const message = refusalOf(() =>
        runtime.load(
          program(`skill S { instructions: "s" constraints { max_tokens <= 60 } }
team T { members: [P] merge: custom(Nope) }`),
          hostVouched()
        )
      );
      expect(message).not.toContain('partly applied');
      // Not rebuilt against the refused skill: the same instance, its bound.
      expect(runtime.getPersona('P')).toBe(p);
      expect(p.getState().config.comparisons.map((c) => c.value)).toEqual([
        100,
      ]);
      expect(runtime.getSkillFragment('S')).toBe(fragment);
    }
  );
});

describe('L1 (decided 2026-12-10): an undecidable own value is carried, and every value set later is judged', () => {
  const SOURCE = `persona P {
  max_tokens: 4000 + 4000
  tone: ("formal")
  constraints {
    max_tokens <= 8000
    tone == "formal"
  }
}`;

  itByHost('loads — no refusal — and carries both comparisons', () => {
    const { runtime } = runtimeWith();
    runtime.load(program(SOURCE), hostVouched());
    expect(
      runtime
        .getPersona('P')!
        .getState()
        .config.comparisons.map((c) => `${c.field} ${c.op} ${String(c.value)}`)
    ).toEqual(['max_tokens <= 8000', 'tone == formal']);
  });

  itByHost(
    'configure judges the value it sets against the literal bound',
    () => {
      const { runtime } = runtimeWith();
      runtime.load(program(SOURCE), hostVouched());
      const persona = runtime.getPersona('P')!;
      expect(
        refusalOf(() => persona.configure({ maxTokens: 50000 }))
      ).toContain(
        'max_tokens 50000 breaks the constraint max_tokens <= 8000 (its own constraints), so it is not applied (E_SEMANTIC_013)'
      );
      persona.configure({ maxTokens: 7000 });
      expect(persona.getState().config.maxTokens).toBe(7000);
    }
  );

  itByHost('a snapshot restore of a session value it breaks is refused', () => {
    const { runtime } = runtimeWith();
    runtime.load(program(SOURCE), hostVouched());
    const persona = runtime.getPersona('P')!;
    const before = persona.getState();
    const outcome = persona.restore({
      state: { ...before, config: { ...before.config, tone: 'casual' } },
      shortTermMemory: [],
      contextData: {},
      factsData: {},
    });
    expect(outcome.ok).toBe(false);
    expect(persona.getState()).toBe(before);
  });

  itByHost(
    'a session value carried across a swap that breaks it is dropped',
    () => {
      const { runtime, events } = runtimeWith();
      runtime.load(program('persona P { intent: "p" }'), hostVouched());
      runtime.getPersona('P')!.configure({ tone: 'casual' });
      runtime.load(program(SOURCE), hostVouched());
      const swap = events.find(
        (event): event is RuntimeEvent & PersonaSwap =>
          event.type === 'persona:swapped'
      )!;
      expect(swap.overridden).toContain('tone');
      expect(runtime.getPersona('P')!.getState().config.tone).toBe('formal');
    }
  );

  itByHost(
    'explain says the declared value was not verified, and that later values are',
    async () => {
      const { runtime } = runtimeWith();
      runtime.load(
        program(`persona P {
  max_tokens: 9000 + 1
  constraints { max_tokens <= 2000 }
}`),
        hostVouched()
      );
      const command = parseCommand('/persona explain P');
      if (!command.ok) throw new Error('command');
      const result = await runtime.execute(command.value);
      // Nothing applies `9000 + 1`: the persona runs at the default, which the
      // bound would refuse — and `explain` says so rather than "applied".
      expect(result.summary).toContain(
        '    ⚠ max_tokens <= 2000 — its own constraints — the declared value is not a constant and was not verified (E_SEMANTIC_014); enforced on every value set at run time; now 4096'
      );
      expect(result.data).toMatchObject({
        comparisons: [{ rule: 'max_tokens <= 2000', holdsNow: false }],
      });
    }
  );
});
