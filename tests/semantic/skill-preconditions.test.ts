/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a skill's comparison is a precondition on its host (ADR-046)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `skill Bounded { constraints { max_tokens <= 8000 } }` parsed, analysed clean
 * and was checked by nothing. It is now a precondition every persona composing
 * the skill is held to at its own effective value (D3), through every path that
 * attaches the skill (D4), failing closed on a value the file does not state
 * (D5). The field is a comparable persona setting (D2).
 *
 * The persona's own comparison is judged on the same effective value: it once
 * read the persona's own members only, so a field a parent declared was
 * "unknown" and an inherited bound was never held against a child's value.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { compileReport, type Diagnostic } from '../helpers/diagnostics';

const d = (code: string, at: string, message: string): Diagnostic => ({
  code,
  at,
  message,
});

const BOUNDED = `skill Bounded {
  instructions: "Answer within a short budget"
  constraints { max_tokens <= 8000 }
}
`;

describe('D3 — each composing persona is judged at its own value', () => {
  it('refuses the persona at 9000 and accepts the one at 5000, independently', () => {
    const report = compileReport(`${BOUNDED}
persona Wide requires(Bounded) { max_tokens: 9000 }
persona Narrow requires(Bounded) { max_tokens: 5000 }
`);
    expect(report.parse).toEqual([]);
    expect(report.errors).toEqual([
      d(
        'E_SEMANTIC_159',
        '6:23',
        "Persona 'Wide' cannot compose skill 'Bounded' through requires(Bounded): its precondition 'max_tokens <= 8000' is not met — max_tokens is 9000"
      ),
    ]);
  });

  it('accepts a persona exactly at the bound', () => {
    expect(
      compileReport(`${BOUNDED}
persona Edge requires(Bounded) { max_tokens: 8000 }
`).errors
    ).toEqual([]);
  });

  it('judges the value after the named-value fold (ADR-042)', () => {
    expect(
      compileReport(`${BOUNDED}
const Budget = 9000
persona Folded requires(Bounded) { max_tokens: Budget }
`).errors
    ).toEqual([
      d(
        'E_SEMANTIC_159',
        '7:25',
        "Persona 'Folded' cannot compose skill 'Bounded' through requires(Bounded): its precondition 'max_tokens <= 8000' is not met — max_tokens is 9000"
      ),
    ]);
  });

  it('judges each variant on its own (ADR-043): one refused, the other not', () => {
    const report = compileReport(`
enum Style { Formal = "formal", Casual = "casual" }
skill Strict {
  instructions: "x"
  constraints { tone == "formal" }
}
persona Writer requires(Strict) {
  param style: Style = Style.Formal
  tone: style
  intent: "Write"
}
`);
    expect(report.errors).toEqual([
      d(
        'E_SEMANTIC_159',
        '7:25',
        `Persona 'Writer' (Writer[style=Casual]) cannot compose skill 'Strict' through requires(Strict): its precondition 'tone == "formal"' is not met — tone is "casual"`
      ),
    ]);
  });

  it('reads a bare vocabulary word as the value the runtime applies', () => {
    expect(
      compileReport(`
skill Strict {
  instructions: "x"
  constraints { tone == "formal" }
}
persona Writer requires(Strict) { tone: formal }
`).errors
    ).toEqual([]);
  });
});

describe('D4 — every path that attaches the skill carries the precondition', () => {
  it('a requires(...) inherited from a parent: told at the child, path named', () => {
    expect(
      compileReport(`${BOUNDED}
persona Base requires(Bounded) { max_tokens: 4000 }
persona Child extends Base { max_tokens: 9000 }
`).errors
    ).toEqual([
      d(
        'E_SEMANTIC_159',
        '7:9',
        "Persona 'Child' cannot compose skill 'Bounded' through requires(Bounded) inherited from Base: its precondition 'max_tokens <= 8000' is not met — max_tokens is 9000"
      ),
    ]);
  });

  it('a value inherited from the parent under the child’s own requires(...)', () => {
    expect(
      compileReport(`${BOUNDED}
persona Base { max_tokens: 9000 }
persona Child extends Base requires(Bounded) { intent: "x" }
`).errors
    ).toEqual([
      d(
        'E_SEMANTIC_159',
        '7:37',
        "Persona 'Child' cannot compose skill 'Bounded' through requires(Bounded): its precondition 'max_tokens <= 8000' is not met — max_tokens is 9000 (inherited from Base)"
      ),
    ]);
  });

  it('two levels of ancestry: the grandchild is judged at its own value', () => {
    expect(
      compileReport(`${BOUNDED}
persona Root requires(Bounded) { max_tokens: 1000 }
persona Middle extends Root { intent: "m" }
persona Leaf extends Middle { max_tokens: 8001 }
`).errors
    ).toEqual([
      d(
        'E_SEMANTIC_159',
        '8:9',
        "Persona 'Leaf' cannot compose skill 'Bounded' through requires(Bounded) inherited from Root: its precondition 'max_tokens <= 8000' is not met — max_tokens is 8001"
      ),
    ]);
  });
});

describe('D5 — the undecidable is refused, not warned', () => {
  it('a persona that does not declare the field', () => {
    expect(
      compileReport(`${BOUNDED}
persona Silent requires(Bounded) { intent: "x" }
`).errors
    ).toEqual([
      d(
        'E_SEMANTIC_160',
        '6:25',
        "Persona 'Silent' cannot compose skill 'Bounded' through requires(Bounded): its precondition 'max_tokens <= 8000' needs 'Silent' to declare max_tokens, and it declares none"
      ),
    ]);
  });

  it('a value that is not a compile-time constant', () => {
    const report = compileReport(`${BOUNDED}
persona Loose requires(Bounded) { max_tokens: 4000 + 1000 }
`);
    expect(report.errors).toContainEqual(
      d(
        'E_SEMANTIC_160',
        '6:24',
        "Persona 'Loose' cannot compose skill 'Bounded' through requires(Bounded): its precondition 'max_tokens <= 8000' cannot be decided, because max_tokens is not a compile-time constant"
      )
    );
  });

  it('a template whose slot is the host’s (ADR-044): no value at compile time', () => {
    const report = compileReport(`
skill Strict {
  instructions: "x"
  constraints { intent == "Serve" }
}
persona Concierge requires(Strict) {
  slot venue: Name(max: 40)
  intent: \`Serve \${venue}\`
}
`);
    expect(report.errors).toContainEqual(
      d(
        'E_SEMANTIC_160',
        '6:28',
        `Persona 'Concierge' cannot compose skill 'Strict' through requires(Strict): its precondition 'intent == "Serve"' cannot be decided, because intent is not a compile-time constant`
      )
    );
  });

  it('a pattern operator is refused at the skill, where it is written', () => {
    expect(
      compileReport(`
skill Patterned {
  instructions: "x"
  constraints { intent matches "Review.*" }
}
persona P requires(Patterned) { intent: "Review code" }
`).errors
    ).toEqual([
      d(
        'E_SEMANTIC_160',
        '4:17',
        "Skill 'Patterned': 'intent matches …' cannot be decided at compile time, so no persona composing the skill could be checked against it"
      ),
    ]);
  });
});

describe('D2 — the field is a comparable persona setting', () => {
  it('refuses a field no persona setting is, at the skill', () => {
    expect(
      compileReport(`
skill Odd {
  instructions: "x"
  constraints { colour == "red" }
}
`).errors
    ).toEqual([
      d(
        'E_TYPE_004',
        '4:17',
        "Skill 'Odd' compares 'colour', which is not a persona setting a precondition can bound"
      ),
    ]);
  });

  it.each(['provider', 'tier', 'lock', 'autonomous'])(
    'refuses %s: no comparable value the runtime keeps',
    (field) => {
      expect(
        compileReport(`
skill Odd {
  instructions: "x"
  constraints { ${field} == "x" }
}
`).errors.map((e) => e.code)
      ).toEqual(['E_TYPE_004']);
    }
  );

  it('refuses an ordering of a word setting, and a string bound on a number', () => {
    expect(
      compileReport(`
skill Odd {
  instructions: "x"
  constraints {
    tone < "formal"
    max_tokens <= "8000"
  }
}
`).errors
    ).toEqual([
      d(
        'E_TYPE_001',
        '5:5',
        "Skill 'Odd': 'tone' holds text, and '<' with this bound can never hold for it"
      ),
      d(
        'E_TYPE_001',
        '6:5',
        "Skill 'Odd': 'max_tokens' holds a number, and '<=' with this bound can never hold for it"
      ),
    ]);
  });

  it('refuses a word outside the setting’s vocabulary', () => {
    expect(
      compileReport(`
skill Odd {
  instructions: "x"
  constraints { tone == "nonsense" }
}
`).errors.map((e) => `${e.code} ${e.at}`)
    ).toEqual(['E_SEMANTIC_007 4:25']);
  });

  it('accepts the second spelling of a setting', () => {
    expect(
      compileReport(`
skill Bounded {
  instructions: "x"
  constraints { maxTokens <= 8000 }
}
persona P requires(Bounded) { max_tokens: 100 }
`).errors
    ).toEqual([]);
  });

  it('accepts a bound read from a constant', () => {
    expect(
      compileReport(`
const Limit = 8000
skill Bounded {
  instructions: "x"
  constraints { max_tokens <= Limit }
}
persona P requires(Bounded) { max_tokens: 8000 }
`).errors
    ).toEqual([]);
  });
});

describe('a persona’s own comparison, on its effective value (same root cause)', () => {
  it('a field the parent declares is declared — no longer E_TYPE_004', () => {
    expect(
      compileReport(`
persona Base { max_tokens: 4000 }
persona Child extends Base { constraints { max_tokens <= 8000 } }
`).errors
    ).toEqual([]);
  });

  it('and is judged at the inherited value', () => {
    expect(
      compileReport(`
persona Base { max_tokens: 9000 }
persona Child extends Base { constraints { max_tokens <= 8000 } }
`).errors
    ).toEqual([
      d(
        'E_SEMANTIC_013',
        '3:44',
        "Constraint 'max_tokens <= 8000' is violated: 'max_tokens' is declared as 9000"
      ),
    ]);
  });

  it('an inherited bound is held against the value the child redefines', () => {
    expect(
      compileReport(`
persona Base {
  max_tokens: 4000
  constraints { max_tokens <= 8000 }
}
persona Child extends Base { max_tokens: 9000 }
`).errors
    ).toEqual([
      d(
        'E_SEMANTIC_013',
        '6:42',
        "Constraint 'max_tokens <= 8000' inherited from Base is violated: 'max_tokens' is declared as 9000 in 'Child'"
      ),
    ]);
  });

  it('an inherited bound on an inherited value is reported once, at the ancestor', () => {
    expect(
      compileReport(`
persona Base {
  max_tokens: 9000
  constraints { max_tokens <= 8000 }
}
persona Child extends Base { intent: "c" }
`).errors.map((e) => `${e.code} ${e.at}`)
    ).toEqual(['E_SEMANTIC_013 4:17']);
  });
});

describe('the judged value is the one the runtime applies', () => {
  it('a child’s second spelling overrides the parent’s first', () => {
    expect(
      compileReport(`${BOUNDED}
persona Base { max_tokens: 4000 }
persona Child extends Base requires(Bounded) { maxTokens: 9000 }
`).errors.map((e) => `${e.code} ${e.message}`)
    ).toEqual([
      "E_SEMANTIC_159 Persona 'Child' cannot compose skill 'Bounded' through requires(Bounded): its precondition 'max_tokens <= 8000' is not met — max_tokens is 9000",
    ]);
  });

  it('a value the runtime does not apply cannot satisfy a precondition', () => {
    // The value is itself refused since ADR-048 D6 (E_SEMANTIC_021, an error
    // rather than a warning before a silent drop), and the precondition
    // still cannot be judged on it.
    expect(
      compileReport(`${BOUNDED}
persona P requires(Bounded) { max_tokens: (4000) }
`).errors.map((e) => e.code)
    ).toEqual(['E_SEMANTIC_021', 'E_SEMANTIC_160']);
  });
});

describe('E_SEMANTIC_014 says what is true (L1, decided 2026-12-10)', () => {
  it('a setting declared as an expression: unverified, enforced on values set at run time', () => {
    expect(
      compileReport(`persona P {
  max_tokens: 4000 + 4000
  constraints { max_tokens <= 8000 }
}
`).warnings.filter((w) => w.code === 'E_SEMANTIC_014')
    ).toEqual([
      d(
        'E_SEMANTIC_014',
        '3:17',
        "Constraint 'max_tokens <= 8000' cannot be verified at compile time: 'max_tokens' is not declared as a literal, so the value it runs with is unchecked; it is enforced on any value set at run time"
      ),
    ]);
  });

  it('a field the runtime does not set keeps the plain wording', () => {
    expect(
      compileReport(`persona P {
  budget: Int = 50 + 50
  constraints { budget <= 1000 }
}
`).warnings.map((w) => w.message)
    ).toContain(
      "Constraint 'budget <= 1000' cannot be verified at compile time and is not enforced at runtime"
    );
  });
});
