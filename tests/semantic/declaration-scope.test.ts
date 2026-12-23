/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — one name per declaration, `export` crosses the unit that holds it (ADR-041)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Measured on 2026-12-07 before this ADR: from outside a module nothing
 * resolved, exported or not (`members: [Review::Critic]` was E_TYPE_002);
 * `export` inside a module was read by nobody; a module declared twice, or
 * sharing a persona's name, passed with no diagnostic. Each refusal below is
 * asserted by its code and the text its span covers — `analyze()` answers ok
 * with its diagnostics, so `value.errors` is what is read.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { resolveNamedValues } from '../../src/compose/named-values';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import type { PCLError } from '../../src/types';

interface Finding {
  readonly code: string;
  readonly text: string;
  readonly message: string;
}

function findings(source: string, phase: 'parse' | 'all' = 'all'): Finding[] {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  const errors: PCLError[] = [...parsed.value.errors];
  if (phase === 'all') {
    const analysis = analyze(parsed.value.program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    errors.push(...analysis.value.errors);
  }
  return errors.map((error) => ({
    code: error.code,
    text: source.slice(error.span!.start.offset, error.span!.end.offset),
    message: error.message,
  }));
}

function codes(source: string): string[] {
  return findings(source).map((finding) => `${finding.code} ${finding.text}`);
}

const REVIEW_EXPORTED = `
module Review {
  export persona Critic { intent: "Find the weak argument" }
  export skill Careful { instructions: "Check twice." }
  export type Report = { verdict: String }
  persona Judge { intent: "Weigh" }
}
`;

const REVIEW_PRIVATE = `
module Review {
  persona Critic { intent: "Find the weak argument" }
  skill Careful { instructions: "Check twice." }
  type Report = { verdict: String }
  persona Judge { intent: "Weigh" }
}
`;

/** Every reference position ADR-041 D3 lists, naming a member of Review. */
const POSITIONS: readonly (readonly [string, string])[] = [
  ['a team member', 'team T { members: [Review::Critic] }'],
  ['extends', 'persona P extends Review::Critic { intent: "p" }'],
  ['a workflow step', 'workflow W { steps: Review::Critic }'],
  [
    'a router target',
    'persona Top { intent: "t" }\nrouter R { rules: [ { topic: "x", route: Review::Critic } ] fallback: Top }',
  ],
  ['requires(...)', 'persona P requires(Review::Careful) { intent: "p" }'],
  [
    'a type reference',
    'workflow W { input: Review::Report steps: Review::Critic }',
  ],
];

describe('scenario 1 — an exported member is named by its path from outside', () => {
  it.each(POSITIONS)('%s resolves, with no diagnostic', (_position, use) => {
    expect(codes(`${REVIEW_EXPORTED}\n${use}`)).toEqual([]);
  });

  it('a fuse judge resolves too', () => {
    expect(
      codes(`${REVIEW_EXPORTED}
module Panel { export persona Judge { intent: "judge" } }
persona Fused {
  intent: "f"
  providers { anthropic openai fuse: judge(Panel::Judge) }
}`)
    ).not.toContain(
      expect.stringMatching(/E_SEMANTIC_137|E_TYPE_002|E_SEMANTIC_040/)
    );
  });
});

describe('scenario 2 — a member that is not exported is E_SEMANTIC_137 at the path', () => {
  it.each(POSITIONS)('%s', (_position, use) => {
    const found = findings(`${REVIEW_PRIVATE}\n${use}`);
    const paths = found.filter((f) => f.code === 'E_SEMANTIC_137');
    expect(paths.length).toBeGreaterThan(0);
    for (const finding of paths) {
      expect(finding.text).toMatch(/^Review::(Critic|Careful|Report)$/);
      expect(finding.message).toContain(
        'is declared in module Review but not exported'
      );
      expect(finding.message).toContain(
        'Write `export` before its declaration'
      );
    }
    // The position does not repeat the refusal as an unknown name.
    expect(found.map((f) => f.code)).not.toContain('E_TYPE_002');
    expect(found.map((f) => f.code)).not.toContain('E_SEMANTIC_031');
  });
});

describe('scenario 3 — a name the module does not declare', () => {
  it('is E_SEMANTIC_137, listing what the module exports', () => {
    const found = findings(
      `${REVIEW_EXPORTED}\nteam T { members: [Review::Ghost] }`
    );
    expect(found.map((f) => `${f.code} ${f.text}`)).toEqual([
      'E_SEMANTIC_137 Review::Ghost',
    ]);
    expect(found[0]!.message).toContain("module Review declares no 'Ghost'");
    expect(found[0]!.message).toContain('It exports: Critic, Careful, Report');
  });
});

describe('scenario 4 — a path goes through modules only', () => {
  it('Critic::X, where Critic is a persona, is E_SEMANTIC_137 at Critic', () => {
    const found = findings(
      'persona Critic { intent: "c" }\nteam T { members: [Critic::X] }'
    );
    expect(found.map((f) => `${f.code} ${f.text}`)).toEqual([
      'E_SEMANTIC_137 Critic',
    ]);
    expect(found[0]!.message).toContain("'Critic' is a persona, not a module");
  });
});

describe('scenario 5 — a bare name never reaches into a module', () => {
  it('is the position’s unknown name, and the suggestion writes the path', () => {
    const found = findings(`${REVIEW_EXPORTED}\nteam T { members: [Critic] }`);
    expect(found.map((f) => `${f.code} ${f.text}`)).toEqual([
      'E_TYPE_002 Critic',
    ]);
    expect(found[0]!.message).toContain(
      "'Critic' is declared in module Review: write Review::Critic"
    );
  });

  it('adds that the member must be exported when it is not', () => {
    const found = findings(`${REVIEW_PRIVATE}\nteam T { members: [Judge] }`);
    expect(found[0]!.message).toContain(
      'write Review::Judge, and export it from Review'
    );
  });

  it('lists every module that declares it', () => {
    const found = findings(`
module A { export persona X { intent: "a" } }
module B { export persona X { intent: "b" } }
persona P extends X { intent: "p" }`);
    expect(found.map((f) => f.code)).toEqual(['E_SEMANTIC_031']);
    expect(found[0]!.message).toContain('write one of A::X, B::X');
  });
});

describe('scenario 6 — nested modules', () => {
  it('A::B::X resolves when every segment is exported', () => {
    expect(
      codes(`module A { export module B { export persona X { intent: "x" } } }
team T { members: [A::B::X] }`)
    ).toEqual([]);
  });

  it('a module that is not exported stops the path at its own segment', () => {
    const found =
      findings(`module A { module B { export persona X { intent: "x" } } }
team T { members: [A::B::X] }`);
    expect(found.map((f) => `${f.code} ${f.text}`)).toEqual([
      'E_SEMANTIC_137 A::B',
    ]);
    expect(found[0]!.message).toContain(
      "'B' is declared in module A but not exported"
    );
  });

  it('inside A, B::X needs only X exported', () => {
    expect(
      codes(`module A {
  module B { export persona X { intent: "x" } }
  team T { members: [B::X] }
}`)
    ).toEqual([]);
  });

  it('inside B, A::B::Y reaches a member B does not export', () => {
    expect(
      codes(`module A {
  export module B {
    persona Y { intent: "y" }
    team T { members: [A::B::Y] }
  }
}`)
    ).toEqual([]);
  });
});

describe('scenario 7 — a sibling module', () => {
  it('names an exported member of its sibling by path', () => {
    expect(
      codes(`module A { export persona X { intent: "x" } }
module B { team T { members: [A::X] } }`)
    ).toEqual([]);
  });
});

describe('scenario 8 — an inner declaration shadows an outer one', () => {
  it('accepts it: the two run under different names', () => {
    expect(
      codes(`persona Critic { intent: "top" }
module Review {
  persona Critic { intent: "inner" }
  team T { members: [Critic] }
}`)
    ).toEqual([]);
  });
});

describe('scenario 9 — one name, one declaration per scope, a module included', () => {
  it('refuses a module declared twice, at the second name', () => {
    const found = findings(`module A { persona X { intent: "x" } }
module A { persona Y { intent: "y" } }`);
    expect(found.map((f) => `${f.code} ${f.text}`)).toEqual([
      'E_SEMANTIC_104 A',
    ]);
    expect(found[0]!.message).toContain('module A is declared twice');
    expect(found[0]!.message).toContain('A module is not reopened');
  });

  it('refuses a module sharing its name with a persona', () => {
    const found = findings(`persona Review { intent: "r" }
module Review { persona X { intent: "x" } }`);
    expect(found.map((f) => `${f.code} ${f.text}`)).toEqual([
      'E_SEMANTIC_104 Review',
    ]);
    expect(found[0]!.message).toContain('shares its name with persona Review');
  });

  it('refuses the persona when the module comes first', () => {
    expect(
      findings(`module Review { persona X { intent: "x" } }
persona Review { intent: "r" }`).map((f) => f.code)
    ).toEqual(['E_SEMANTIC_104']);
  });

  it('refuses two members of one name in a module, unchanged', () => {
    expect(
      findings(
        'module A { persona X { intent: "x" } persona X { intent: "y" } }'
      ).map((f) => f.code)
    ).toEqual(['E_SEMANTIC_104']);
  });
});

describe('scenario 10 — a module name is one identifier (E_SEMANTIC_136)', () => {
  it('is refused by the parser at the name, with the nested spelling', () => {
    const found = findings('module a::b { }', 'parse');
    expect(found.map((f) => `${f.code} ${f.text}`)).toEqual([
      'E_SEMANTIC_136 a::b',
    ]);
    expect(found[0]!.message).toContain('module a { export module b { … } }');
  });

  it('still analyses the body', () => {
    const found = findings('module a::b { team T { members: [Ghost] } }');
    expect(found.map((f) => `${f.code} ${f.text}`)).toEqual([
      'E_SEMANTIC_136 a::b',
      'E_TYPE_002 Ghost',
    ]);
  });
});

describe('scenario 11 — `import` is a statement of the file', () => {
  it('is E_SEMANTIC_114 inside a module', () => {
    const found = findings(
      'module M { import { X } from "./x.pcl" persona P { intent: "p" } }'
    );
    expect(found.map((f) => f.code)).toEqual(['E_SEMANTIC_114']);
    expect(found[0]!.text).toBe('import { X } from "./x.pcl"');
    expect(found[0]!.message).toContain(
      'an import is written at the top of the file'
    );
  });
});

describe('scenario 12 — `::` in a workflow (D6)', () => {
  it('between two personas is the composition, unchanged', () => {
    expect(
      codes(`persona A { intent: "a" }
persona B { intent: "b" }
workflow W { steps: A :: B }`)
    ).toEqual([]);
  });

  it('whose head is a module is a path, never a composition', () => {
    // As a composition, `A` would be reported: it is a module, not a step.
    expect(
      codes(`module A { export persona B { intent: "b" } }
workflow W { steps: A::B }`)
    ).toEqual([]);
  });

  it('whose head is a module refuses a member that is not exported', () => {
    expect(
      codes(`module A { persona B { intent: "b" } }
workflow W { steps: A::B }`)
    ).toEqual(['E_SEMANTIC_137 A::B']);
  });
});

describe('scenario 13 — no re-export', () => {
  it('export { Top } in a module, Top declared outside, is E_TYPE_002', () => {
    expect(
      codes(`persona Top { intent: "t" }
module M { export { Top } }`)
    ).toEqual(['E_TYPE_002 Top']);
  });
});

describe('route(…), a weights key and agent(…) take a path too (D3)', () => {
  const desk = (exported: boolean) => `
module Review {
  ${exported ? 'export ' : ''}router Desk { rules: [ { topic: "x", route: Critic } ] fallback: Judge }
  ${exported ? 'export ' : ''}persona Critic { intent: "c" }
  ${exported ? 'export ' : ''}persona Judge { intent: "Decide whether to proceed" }
}
`;
  const USES: readonly (readonly [string, string, string])[] = [
    [
      'route(…)',
      'workflow W { request { topic: String } steps: route(Review::Desk) }',
      'Review::Desk',
    ],
    [
      'a weights key',
      'persona Top { intent: "t" }\nteam T { members: [Top, Review::Critic] merge: weighted weights { Top: 0.5 Review::Critic: 0.5 } }',
      'Review::Critic',
    ],
    [
      'agent(…)',
      'persona Doer { intent: "d" }\nworkflow W { steps: Doer -> approval("ship it", 30m, agent(Review::Judge)) }',
      'Review::Judge',
    ],
  ];

  it.each(USES)('%s resolves an exported member', (_position, use) => {
    expect(codes(`${desk(true)}${use}`)).toEqual([]);
  });

  it.each(USES)(
    '%s refuses one the module does not export',
    (_position, use, path) => {
      const found = findings(`${desk(false)}${use}`).filter(
        (f) => f.code === 'E_SEMANTIC_137'
      );
      expect(found.length).toBeGreaterThan(0);
      expect(found.every((f) => f.text === path)).toBe(true);
    }
  );
});

describe('an owned capability key is not a path (ADR-040)', () => {
  it('capabilities: [Searchable::search] still names the interface’s fn', () => {
    const found = findings(`
interface Searchable { fn search(q: String) -> { hits: Array<String> } }
persona P implements Searchable {
  intent: "p"
  capabilities: [Searchable::search]
}`).map((f) => f.code);
    expect(found).not.toContain('E_SEMANTIC_137');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Addendum A — a path in a value, `Review::Channel.Email` (S1–S11)
// ─────────────────────────────────────────────────────────────────────────────

describe('a path in a value (ADR-041 A)', () => {
  const AB = 'persona A { intent: "a" }\npersona B { intent: "b" }\n';
  const REVIEW = `module Review {
  export enum Channel { Email, Sms = "text" }
  export persona Critic { intent: "Find the weak argument" }
}
`;
  /** E_SEMANTIC_138 — a property nothing reads — is not what these probe. */
  const valueCodes = (source: string) =>
    codes(source).filter((c) => !c.startsWith('E_SEMANTIC_138'));

  describe('S1 — an exported enum’s member, named from outside its module', () => {
    it('reads in `when:`, an `if` condition and a loop bound, 0 error', () => {
      expect(
        codes(`${REVIEW}${AB}workflow W {
  input: { c: Review::Channel }
  when: input.c == Review::Channel.Email
  steps: if input.c == Review::Channel.Sms then A else (loop B until input.c == Review::Channel.Email)
}`)
      ).toEqual([]);
    });

    it('values a property an interface declares, 0 error', () => {
      expect(
        codes(`${REVIEW}interface Routed { channel: Review::Channel }
persona P implements Routed { intent: "p"
  channel: Review::Channel.Email
}`)
      ).toEqual([]);
    });

    it('is typed after every module is named: a module written below resolves', () => {
      expect(
        codes(`interface Routed { channel: Review::Channel }
persona P implements Routed { intent: "p"
  channel: Review::Channel.Sms
}
${REVIEW}`)
      ).toEqual([]);
      expect(
        valueCodes(
          `persona P { intent: "p"\n pick: Review::Channel.Sms }\n${REVIEW}`
        )
      ).toEqual([]);
    });
  });

  // Measured 2026-12-08: a type path collected before its module was named
  // was "E_TYPE_002 Unknown type: Review::Channel", in each of these.
  it.each([
    ['an interface field', 'interface Routed { channel: Review::Channel }'],
    [
      'a workflow input',
      'persona Doer { intent: "d" }\nworkflow W { input: { c: Review::Channel } steps: Doer }',
    ],
    ['a type alias', 'type Picked = Review::Channel'],
  ])('a type path to a module written below resolves: %s', (_where, use) => {
    expect(codes(`${use}\n${REVIEW}`)).toEqual([]);
  });

  it('a module collected ahead of its statement is collected once', () => {
    const found = codes(`type Picked = Review::Channel\nexport ${REVIEW}`);
    expect(found).toEqual([]);
  });

  it('S2 — an enum the module does not export is E_SEMANTIC_137, and only that', () => {
    const found = findings(`module Review { enum Channel { Email } }
${AB}workflow W { when: input == Review::Channel.Email steps: A }`);
    expect(found.map((f) => `${f.code} ${f.text}`)).toEqual([
      'E_SEMANTIC_137 Review::Channel',
    ]);
    expect(found[0]!.message).toContain('not exported');
  });

  it('S3 — a name the module does not declare is E_SEMANTIC_137, its exports listed', () => {
    const found = findings(
      `${REVIEW}${AB}workflow W { when: input == Review::Ghost.Email steps: A }`
    );
    expect(found.map((f) => `${f.code} ${f.text}`)).toEqual([
      'E_SEMANTIC_137 Review::Ghost',
    ]);
    expect(found[0]!.message).toContain("module Review declares no 'Ghost'");
    expect(found[0]!.message).toContain('It exports: Channel, Critic');
  });

  describe('S4 — nested modules', () => {
    const nested = (exportB: boolean, use: string) => `module A {
  ${exportB ? 'export ' : ''}module B {
    export enum E { X }
    enum P { X }
    persona InB { intent: "b"
      pick: A::B::P.X
    }
  }
  persona InA { intent: "a"
    pick: B::E.X
  }
}
${use}`;

    it('A::B::E.X resolves from outside when B is exported', () => {
      expect(
        valueCodes(
          nested(true, 'persona Out { intent: "o"\n pick: A::B::E.X }')
        )
      ).toEqual([]);
    });

    it('is E_SEMANTIC_137 at the segment B when B is not exported', () => {
      const found = findings(
        nested(false, 'persona Out { intent: "o"\n pick: A::B::E.X }')
      ).filter((f) => f.code === 'E_SEMANTIC_137');
      expect(found.map((f) => f.text)).toEqual(['A::B']);
    });

    it('B::E.X from inside A, and A::B::P.X with P private from inside B', () => {
      expect(valueCodes(nested(false, ''))).toEqual([]);
    });
  });

  it('S5 — a sibling module names the enum by its path', () => {
    expect(
      codes(`module A { export enum E { X } }
module B {
  persona Doer { intent: "d" }
  workflow W { when: input == A::E.X steps: Doer }
}`)
    ).toEqual([]);
  });

  it('S6 — a member the enum does not declare is E_TYPE_004 at the member, members listed', () => {
    const found = findings(
      `${REVIEW}${AB}workflow W { when: input == Review::Channel.Fax steps: A }`
    );
    expect(found.map((f) => `${f.code} ${f.text}`)).toEqual(['E_TYPE_004 Fax']);
    expect(found[0]!.message).toContain('Its members are: Email, Sms');
  });

  describe('S7 — a path to a declaration that is not an enum', () => {
    it('in `when:` is E_SEMANTIC_019 at the path', () => {
      const found = findings(
        `${REVIEW}${AB}workflow W { when: input == Review::Critic.Email steps: A }`
      );
      expect(found.map((f) => `${f.code} ${f.text}`)).toEqual([
        'E_SEMANTIC_019 Review::Critic',
      ]);
      expect(found[0]!.message).toContain(
        "'Review::Critic' is a persona: a path in a when condition names an enum member"
      );
    });

    it('in a property is E_TYPE_004 at the path', () => {
      const found = findings(
        `${REVIEW}persona P { intent: "p"\n pick: Review::Critic.Email }`
      ).filter((f) => f.code !== 'E_SEMANTIC_138');
      expect(found.map((f) => `${f.code} ${f.text}`)).toEqual([
        'E_TYPE_004 Review::Critic',
      ]);
      expect(found[0]!.message).toContain(
        "'Review::Critic' is a persona, not an enum: it has no member 'Email'"
      );
    });
  });

  describe('S8 — an unknown head', () => {
    it('in `when:` is E_SEMANTIC_019 at the head', () => {
      expect(
        codes(
          `${AB}workflow W { when: input == Ghost::Channel.Email steps: A }`
        )
      ).toEqual(['E_SEMANTIC_019 Ghost']);
    });

    it('in a property is E_TYPE_002 at the head', () => {
      expect(
        valueCodes('persona P { intent: "p"\n pick: Ghost::Channel.Email }')
      ).toEqual(['E_TYPE_002 Ghost']);
    });

    it('names the path when a visible module declares the head', () => {
      const other =
        'module Other { export module Ghost { export enum Channel { Email } } }\n';
      const inWhen = findings(
        `${other}${AB}workflow W { when: input == Ghost::Channel.Email steps: A }`
      );
      expect(inWhen.map((f) => `${f.code} ${f.text}`)).toEqual([
        'E_SEMANTIC_019 Ghost',
      ]);
      expect(inWhen[0]!.message).toContain(
        "'Ghost' is declared in module Other: write Other::Ghost"
      );
      const inProperty = findings(
        `${other}persona P { intent: "p"\n pick: Ghost::Channel.Email }`
      ).filter((f) => f.code === 'E_TYPE_002');
      expect(inProperty.map((f) => f.text)).toEqual(['Ghost']);
      expect(inProperty[0]!.message).toContain('write Other::Ghost');
    });
  });

  it('S9 — an owned capability key is no path in a value: E_SEMANTIC_137, not a module', () => {
    // Critic owns `Critic::search` (ADR-040): the owned-key reading would
    // resolve the path, so this case proves a value does not take it.
    const found =
      findings(`interface Searchable { fn search(q: String) -> { hits: Array<String> } }
persona Critic implements Searchable { intent: "c"
  override fn search(q: String) -> { hits: Array<String> }
}
${AB}workflow W { when: input == Critic::search.x steps: A }`).filter(
        (f) => f.code === 'E_SEMANTIC_137'
      );
    expect(found.map((f) => f.text)).toEqual(['Critic']);
    expect(found[0]!.message).toContain(
      "'Critic::search': 'Critic' is a persona, not a module"
    );
  });

  describe('S10 — the bare and the qualified forms', () => {
    const OUTER = 'enum Channel { Email = "outer" }\n';
    const INNER = `module Review {
  export enum Channel { Email = "inner" }
  persona Doer { intent: "d" }
  workflow Inside {
    input: { c: "inner" }
    when: input.c == Channel.Email && input.c == Review::Channel.Email
    steps: Doer
  }
}
`;

    it('inside the module, both name its enum: one literal, no warning', () => {
      const parsedProgram = parse(`${OUTER}${INNER}`);
      if (!parsedProgram.ok)
        throw new Error('parse() is expected to return Ok');
      const analysis = analyze(parsedProgram.value.program);
      if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
      expect(analysis.value.errors).toEqual([]);
      expect(analysis.value.warnings).toEqual([]);
    });

    it('outside it, each names its own enum', () => {
      const outside = (value: string) =>
        codes(
          `${OUTER}${INNER}${AB}workflow W { input: { c: "inner" } when: input.c == ${value} steps: A }`
        );
      expect(outside('Review::Channel.Email')).toEqual([]);
      expect(outside('Channel.Email')).toEqual(['E_TYPE_003 Channel.Email']);
    });
  });

  // ADR-041 A9, decided (a) on 2026-12-20: a bare `Name.member` names the
  // nearest `Name` by lookupBare, of any kind — no precedence of its own.
  describe('S10a — a bare `Channel.Email` in a module: nearest declaration, either way', () => {
    const OUTER = 'enum Channel { Email = "outer", Sms }\n';
    const ROOT = `persona Top { intent: "t" }
workflow Root { input: { c: Channel } when: input.c == Channel.Email steps: Top }
`;
    const moduleM = (localPersona: boolean) => `module M {
  ${localPersona ? 'export persona Channel { intent: "c" }' : 'persona Doer { intent: "d" }'}
  workflow W { input: { c: ${localPersona ? 'String' : 'Channel'} } when: input.c == Channel.Email steps: ${localPersona ? 'Channel' : 'Doer'} }
}
`;
    const conditionsOf = (source: string) => {
      const parsed = parse(source);
      if (!parsed.ok) throw new Error('parse() is expected to return Ok');
      const found: Record<string, unknown> = {};
      JSON.stringify(resolveNamedValues(parsed.value.program), (key, value) => {
        if (value?.kind === 'WorkflowDeclaration') {
          const when = value.body.members.find(
            (m: { kind: string }) => m.kind === 'WorkflowConditionDeclaration'
          );
          found[value.id.name] = when?.condition.right;
        }
        return value;
      });
      return found;
    };

    it('a persona `Channel` in M hides the top-level enum: E_SEMANTIC_019 naming M::Channel', () => {
      const found = findings(`${OUTER}${moduleM(true)}`);
      expect(found.map((f) => `${f.code} ${f.text}`)).toEqual([
        'E_SEMANTIC_019 Channel',
      ]);
      expect(found[0]!.message).toContain(
        "'Channel' is a persona here (M::Channel)"
      );
      expect(found[0]!.message).toContain(
        "the enum 'Channel' declared outside is hidden here by M::Channel"
      );
      expect(
        JSON.stringify(conditionsOf(`${OUTER}${moduleM(true)}`))
      ).not.toContain('"value":"outer"');
    });

    it('without it, `Channel` in M walks up to the top-level enum: 0 error, the root’s literal', () => {
      const source = `${OUTER}${ROOT}${moduleM(false)}`;
      expect(codes(source)).toEqual([]);
      const conditions = conditionsOf(source);
      // In a condition a member folds to its name (F-U4), at the root as in M.
      for (const workflow of ['Root', 'W']) {
        expect(conditions[workflow]).toMatchObject({
          kind: 'StringLiteral',
          value: 'Email',
        });
      }
    });
  });

  it('S11 — a comparison with another enum’s type never holds: E_TYPE_003', () => {
    expect(
      codes(`${REVIEW}enum Other { X }
${AB}workflow W { input: { c: Other } when: input.c == Review::Channel.Email steps: A }`)
    ).toEqual(['E_TYPE_003 Review::Channel.Email']);
  });
});
