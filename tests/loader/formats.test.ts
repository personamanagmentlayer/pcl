/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Persona definitions in YAML, JSON and Markdown (ADR-006, ROADMAP 12)
 *
 * The claim these tests hold is D1: a persona means the same thing whatever
 * file it came from. So the interesting assertions are not "YAML parses" but
 * "YAML and .pcl produce the same persona", and "every refusal the analyzer
 * makes for .pcl it still makes for YAML".
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parseSource, parseFile, formatOf } from '../../src/loader';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { generatePrompt } from '../../src/codegen';
import * as AST from '../../src/ast';
import { ErrorCode, type PCLError } from '../../src/types';

function read(source: string, file: string) {
  const result = parseSource(source, { file });
  if (!result.ok) throw new Error('parseSource is expected to return Ok');
  return result.value;
}

const codes = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.code);

const headlines = (diagnostics: readonly PCLError[]) =>
  diagnostics.map((d) => d.message.split('\n')[0]);

function personaOf(source: string, file: string): AST.PersonaDeclaration {
  const { program, errors } = read(source, file);
  expect(headlines(errors)).toEqual([]);
  expect(program.statements).toHaveLength(1);
  return program.statements[0] as AST.PersonaDeclaration;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              FORMAT DETECTION
// ═══════════════════════════════════════════════════════════════════════════════

describe('format detection', () => {
  it.each([
    ['a.pcl', 'pcl'],
    ['a.yaml', 'yaml'],
    ['a.yml', 'yaml'],
    ['a.json', 'json'],
    ['a.md', 'markdown'],
    ['a.markdown', 'markdown'],
    ['A.YAML', 'yaml'],
  ])('%s is %s', (file, expected) => {
    expect(formatOf(file)).toBe(expected);
  });

  it('refuses an extension PCL does not read, rather than assuming .pcl', () => {
    // Compiling a .txt as PCL would produce a cascade of syntax errors instead
    // of saying the file is not a persona source.
    expect(formatOf('notes.txt')).toBeNull();

    const result = parseFile('anything', 'notes.txt');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error[0].message).toContain('is not a persona source');
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              PARITY WITH .pcl
// ═══════════════════════════════════════════════════════════════════════════════

const PCL = `
persona Auditor {
  intent: "review a diff for leaked credentials"
  tone: rigorous
  tier: deep
  temperature: 0.2
  prompt_cache: true
  verify { secrets: "output.no-secrets" }
  on_violation: regenerate(2)
  on_stream: buffer
  skills { "code review" }
  constraints {
    "never put a credential in the answer" -> secrets
    "prefer short answers"
    temperature <= 1.0
  }
  tags { "security" }
}
`;

const YAML = `
name: Auditor
intent: "review a diff for leaked credentials"
tone: rigorous
tier: deep
temperature: 0.2
prompt_cache: true
verify:
  secrets: "output.no-secrets"
on_violation:
  regenerate: 2
on_stream: buffer
skills: ["code review"]
constraints:
  - text: "never put a credential in the answer"
    contract: secrets
  - "prefer short answers"
  - field: temperature
    op: "<="
    value: 1.0
tags: ["security"]
`;

/** Members compared by shape, ignoring spans — which differ by construction. */
function shapeOf(persona: AST.PersonaDeclaration): unknown {
  return JSON.parse(
    JSON.stringify(persona, (key, value) =>
      key === 'span' ? undefined : value
    )
  );
}

describe('the PCL-native schema reaches parity with .pcl', () => {
  it('builds the same persona from .yaml as from .pcl', () => {
    const fromPcl = parse(PCL);
    if (!fromPcl.ok) throw new Error('parse is expected to return Ok');
    expect(fromPcl.value.errors).toEqual([]);

    const a = shapeOf(
      fromPcl.value.program.statements[0] as AST.PersonaDeclaration
    );
    const b = shapeOf(personaOf(YAML, 'auditor.yaml'));

    // `raw` differs (a YAML scalar has no source quoting to preserve), so it is
    // the only field allowed to diverge.
    expect(strip(b)).toEqual(strip(a));
  });

  it('produces the same system prompt from both', () => {
    const fromPcl = parse(PCL);
    if (!fromPcl.ok) throw new Error('parse is expected to return Ok');

    expect(generatePrompt(personaOf(YAML, 'auditor.yaml'))).toBe(
      generatePrompt(
        fromPcl.value.program.statements[0] as AST.PersonaDeclaration
      )
    );
  });

  it('carries every native key', () => {
    const persona = personaOf(YAML, 'auditor.yaml');
    const kinds = persona.body.members.map((m) => m.kind);

    expect(kinds).toContain('PersonaVerifyDeclaration');
    expect(kinds).toContain('PersonaOnViolationDeclaration');
    expect(kinds).toContain('PersonaOnStreamDeclaration');
    expect(kinds).toContain('SkillBlock');
    expect(kinds).toContain('ConstraintBlock');
    expect(kinds).toContain('TagBlock');
  });

  it('keeps the analyzer refusals that .pcl gets', () => {
    // An unbounded regeneration is refused for YAML exactly as for .pcl: the
    // bound stays a literal in the AST, so E_SEMANTIC_024 still applies.
    const { program } = read(
      'name: A\nintent: "x"\nverify: { s: "output.no-secrets" }\non_violation: { regenerate: 99 }\n',
      'a.yaml'
    );
    const analysis = analyze(program);
    if (!analysis.ok) throw new Error('analyze is expected to return Ok');

    expect(codes(analysis.value.errors)).toContain(
      ErrorCode.SEMANTIC_INVALID_REGENERATE_BOUND
    );
  });

  it('keeps the constraint-binding refusal', () => {
    const { program } = read(
      'name: A\nintent: "x"\nconstraints:\n  - text: "cite"\n    contract: citations\n',
      'a.yaml'
    );
    const analysis = analyze(program);
    if (!analysis.ok) throw new Error('analyze is expected to return Ok');

    expect(codes(analysis.value.errors)).toEqual([
      ErrorCode.SEMANTIC_UNKNOWN_CONSTRAINT_CONTRACT,
    ]);
  });
});

function strip(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (key, v) => (key === 'raw' ? undefined : v))
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              JSON
// ═══════════════════════════════════════════════════════════════════════════════

describe('JSON', () => {
  it('reads as a subset of YAML, with no second parser', () => {
    const persona = personaOf(
      JSON.stringify({
        name: 'Auditor',
        intent: 'review a diff',
        verify: { secrets: 'output.no-secrets' },
        constraints: [{ text: 'no credential', contract: 'secrets' }],
      }),
      'auditor.json'
    );

    expect(persona.id.name).toBe('Auditor');
    const block = persona.body.members.find(
      (m) => m.kind === 'ConstraintBlock'
    ) as AST.ConstraintBlock;
    expect(block.items[0].kind).toBe('BoundConstraint');
  });

  it('reports malformed JSON as a document error, not a PCL syntax error', () => {
    const { errors } = read('{ "name": }', 'a.json');

    expect(codes(errors)).toEqual([ErrorCode.PARSE_DOCUMENT_INVALID]);
    expect(headlines(errors)[0]).toContain('JSON could not be read');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              MARKDOWN (ADR-006 D5)
// ═══════════════════════════════════════════════════════════════════════════════

describe('Markdown', () => {
  const MD = `---
name: Auditor
tier: deep
---

You review diffs for leaked credentials.

State assumptions.`;

  it('makes the body the intent', () => {
    const persona = personaOf(MD, 'auditor.md');
    const intent = persona.body.members.find(
      (m) => m.kind === 'PropertyDeclaration' && m.name.name === 'intent'
    ) as AST.PropertyDeclaration;

    expect((intent.initializer as AST.StringLiteral).value).toBe(
      'You review diffs for leaked credentials.\n\nState assumptions.'
    );
  });

  it('refuses a body that contradicts a frontmatter intent', () => {
    // Two sources for one field, reconciled quietly, is how an author ships the
    // one they did not mean.
    const { errors } = read(
      '---\nname: A\nintent: "from the frontmatter"\n---\n\nFrom the body.',
      'a.md'
    );

    expect(codes(errors)).toEqual([ErrorCode.PARSE_CONFLICTING_FIELD]);
    expect(headlines(errors)[0]).toContain('intent is declared twice');
  });

  it('accepts a frontmatter intent when the body is empty', () => {
    const persona = personaOf(
      '---\nname: A\nintent: "only here"\n---\n',
      'a.md'
    );
    expect(persona.id.name).toBe('A');
  });

  it('refuses a file with neither', () => {
    const { errors } = read('---\nname: A\n---\n', 'a.md');
    expect(codes(errors)).toEqual([ErrorCode.PARSE_MISSING_FIELD]);
    expect(headlines(errors)[0]).toContain('declares no intent');
  });

  it('refuses Markdown with no frontmatter', () => {
    // The body alone names no persona, and inventing a name from the filename
    // would make a rename a silent behaviour change.
    const { errors } = read('Just prose, no frontmatter.', 'a.md');
    expect(codes(errors)).toEqual([ErrorCode.PARSE_MISSING_FRONTMATTER]);
  });

  it('offsets diagnostics past the opening fence', () => {
    const { errors } = read(
      '---\nname: A\ntier: [not, a, word]\n---\n\nx',
      'a.md'
    );

    expect(errors).toHaveLength(1);
    // `tier` is on file line 3, not frontmatter line 2.
    expect(errors[0].span?.start.line).toBe(3);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              DIAGNOSTIC POSITIONS
// ═══════════════════════════════════════════════════════════════════════════════

describe('diagnostics carry a line and a column', () => {
  it('points at the offending YAML value', () => {
    const { errors } = read(
      ['name: A', 'intent: "x"', 'temperature: "hot"'].join('\n'),
      'a.yaml'
    );

    expect(errors).toHaveLength(1);
    expect(errors[0].span?.start.line).toBe(3);
    expect(errors[0].span?.start.column).toBe(14);
  });

  it('points at the offending key for an unknown field', () => {
    const { errors } = read(
      ['name: A', 'intent: "x"', 'nonsense: 1'].join('\n'),
      'a.yaml'
    );

    expect(codes(errors)).toEqual([ErrorCode.PARSE_UNKNOWN_FIELD]);
    expect(errors[0].span?.start.line).toBe(3);
    expect(errors[0].span?.start.column).toBe(1);
  });

  it('carries the file into the span', () => {
    const { errors } = read('name: A\ntemperature: "hot"\n', 'personas/a.yaml');
    expect(errors[0].span?.source).toBe('personas/a.yaml');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              NOTHING DECLARED IS IGNORED
// ═══════════════════════════════════════════════════════════════════════════════

describe('unknown keys are refused, never ignored', () => {
  it('refuses an unknown top-level key in the native schema', () => {
    const { errors } = read('name: A\nintent: "x"\nengine: "gpt"\n', 'a.yaml');

    expect(codes(errors)).toEqual([ErrorCode.PARSE_UNKNOWN_FIELD]);
    expect(headlines(errors)[0]).toContain(
      'Unknown field "engine" in a PCL-native persona document'
    );
    expect(errors[0].message).toContain('To write an ARAL manifest instead');
  });

  it('refuses an unknown key inside a constraint', () => {
    const { errors } = read(
      'name: A\nintent: "x"\nconstraints:\n  - text: "a"\n    severity: high\n',
      'a.yaml'
    );

    expect(codes(errors)).toEqual([ErrorCode.PARSE_UNKNOWN_FIELD]);
    expect(headlines(errors)[0]).toContain('severity');
  });

  it('refuses a constraint that is neither prose nor an expression', () => {
    const { errors } = read(
      'name: A\nintent: "x"\nconstraints:\n  - {}\n',
      'a.yaml'
    );
    expect(codes(errors)).toEqual([ErrorCode.PARSE_MISSING_FIELD]);
  });

  it('refuses a constraint claiming to be both', () => {
    const { errors } = read(
      'name: A\nintent: "x"\nconstraints:\n  - text: "a"\n    field: temperature\n',
      'a.yaml'
    );
    expect(codes(errors)).toEqual([ErrorCode.PARSE_CONFLICTING_FIELD]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              NO INFERENCE FROM PROSE (D4)
// ═══════════════════════════════════════════════════════════════════════════════

describe('a bare string is never read for an arrow', () => {
  it('keeps "a -> b" as a sentence, not a binding', () => {
    // Reading structure out of punctuation inside prose is the overreach
    // ADR-005 D7 refuses, restated in a different syntax.
    const persona = personaOf(
      'name: A\nintent: "x"\nconstraints:\n  - "escalate -> the security board"\n',
      'a.yaml'
    );
    const block = persona.body.members.find(
      (m) => m.kind === 'ConstraintBlock'
    ) as AST.ConstraintBlock;

    expect(block.items[0].kind).toBe('StringConstraint');
    expect(AST.constraintText(block.items[0])).toBe(
      'escalate -> the security board'
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              NAMES
// ═══════════════════════════════════════════════════════════════════════════════

describe('a persona is named by what it declares', () => {
  it('refuses a document with no name', () => {
    const { errors } = read('intent: "x"\n', 'a.yaml');
    expect(codes(errors)).toEqual([ErrorCode.PARSE_MISSING_FIELD]);
    expect(headlines(errors)[0]).toContain('declares no persona name');
  });

  it('refuses a name that is not an identifier, rather than transliterating', () => {
    const { errors } = read(
      'name: "Architecte PARACLE"\nintent: "x"\n',
      'a.yaml'
    );
    expect(codes(errors)).toEqual([ErrorCode.PARSE_INVALID_FIELD_TYPE]);
    expect(headlines(errors)[0]).toContain('cannot be a persona name');
  });

  it('never takes the name from the filename', () => {
    const { errors } = read('intent: "x"\n', 'Auditor.yaml');
    expect(codes(errors)).toEqual([ErrorCode.PARSE_MISSING_FIELD]);
  });
});
