/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — workflows are read back from the documents PCL writes (ADR-006 D6)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `workflows` sat in the loader's program keys and nothing read it: a JSON or
 * YAML export carried every workflow, and re-importing it produced a program
 * with none, without a word. The reader is `src/loader/workflow-builder.ts`.
 *
 * Proven here: write → read → write is a **fixed point** for both targets,
 * across every member and every step type the writers emit; JSON read back
 * through YAML agrees; the re-read program analyses clean and runs; and the
 * reader refuses — never repairs — what a writer never emits.
 *
 * Markdown is not in the matrix: `generateMarkdown` writes a human page with a
 * Mermaid diagram, not a program document, and a `.md` the loader reads is a
 * frontmatter document — a program frontmatter carrying `workflows:` goes
 * through this same reader (proven below).
 */

import {
  generateJSON,
  generateMarkdown,
  generateTypeScript,
  generateYAML,
} from '../../src/codegen';
import { unwritableWorkflowMembers } from '../../src/loader';
import { createRuntime } from '../../src/runtime';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { analyze } from '../../src/semantic';
import { ErrorCode } from '../../src/types';
import type * as AST from '../../src/ast';
import { parseAnalysed, parseSourceAnalysed } from '../helpers/analysed';

/** Every workflow member and every step type the writers emit. */
const EVERYTHING = `
persona A { intent: "a" }
persona B { intent: "b" }
persona C { intent: "c" }
persona Debugger { intent: "diagnose" }
persona Safe { intent: "answer safely" }
team Pair { members: [A, B] merge: consensus }

workflow Inner { steps: A -> B }

workflow Full {
  input: String
  output: Array<String>
  timeout: 30s
  retry: { count: 2, delay: 1s, backoff: exponential, maxDelay: 30s, jitter: false }
  fallback: Safe
  when: !isEmpty(input) && length(input) > 3
  gates { tests: "typescript.test" }
  on_failure: escalate(Debugger, 2)
  request { topic: "404", tags: ["eu", "refund"], priority: high }
  images: [A, Inner, Safe, Debugger]
  steps: A -> (B || C) -> merge(vote) -> (A | B) -> gate(tests)
    -> route(Support) -> (A <->(3) B) -> (A ~> B) -> (A >>> Pair)
    -> merge(append) -> Inner :: C
    -> if length(input) > 2 then A else B
    -> loop A times 2 -> loop B until isEmpty(result) -> loop C for item in input
}

workflow Plain {
  version: "1.0.0"
  description: "plain"
  author: "ops team"
  license: "MIT"
  metadata: { owner: "ops", labels: ["a", "b"], nested: { depth: 2 } }
  retry: 1
  on_failure: fail
  steps: A
}

workflow Typed {
  input: { text: String, n?: Int, pair: [String, Int] }
  output: (String | Int)
  steps: A
}
`;

function program(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

function reread(text: string, format: 'json' | 'yaml' | 'markdown') {
  const result = parseSourceAnalysed(text, { format });
  if (!result.ok)
    throw new Error('parseSourceAnalysed() is expected to return Ok');
  return result.value;
}

const workflowOf = (p: AST.Program, name: string) =>
  p.statements.find(
    (s): s is AST.WorkflowDeclaration =>
      s.kind === 'WorkflowDeclaration' && s.id.name === name
  )!;

const workflowNames = (p: AST.Program) =>
  p.statements
    .filter(
      (s): s is AST.WorkflowDeclaration => s.kind === 'WorkflowDeclaration'
    )
    .map((s) => s.id.name);

describe.each([
  ['json', generateJSON],
  ['yaml', generateYAML],
] as const)('%s: write → read → write', (format, write) => {
  const first = write(program(EVERYTHING));
  const read = reread(first, format);

  it('reads every workflow back, with no diagnostic', () => {
    expect(read.errors.map((e) => e.message)).toEqual([]);
    expect(workflowNames(read.program)).toEqual([
      'Inner',
      'Full',
      'Plain',
      'Typed',
    ]);
  });

  it('is a fixed point', () => {
    expect(write(read.program)).toBe(first);
  });

  it('writes a structured type as the type, never as "Unknown"', () => {
    // Every type kind but five used to be written as the word Unknown.
    expect(first).not.toContain('Unknown');
    expect(first).toContain('{ text: String, n?: Int, pair: [String, Int] }');
    expect(first).toContain('(String | Int)');
  });
});

describe('images: [ … ] survives the trip (ADR-064 A1)', () => {
  it('is written by JSON and YAML, read back, and printed by TypeScript and Markdown', () => {
    const source = program(EVERYTHING);
    const json = JSON.parse(generateJSON(source)) as {
      workflows: Record<string, { images?: unknown }>;
    };
    expect(json.workflows.Full!.images).toEqual([
      'A',
      'Inner',
      'Safe',
      'Debugger',
    ]);
    expect(json.workflows.Plain!.images).toBeUndefined();
    expect(generateYAML(source)).toContain(
      'images: ["A", "Inner", "Safe", "Debugger"]'
    );

    for (const [text, format] of [
      [generateJSON(source), 'json'],
      [generateYAML(source), 'yaml'],
    ] as const) {
      const member = workflowOf(
        reread(text, format).program,
        'Full'
      ).body.members.find(
        (m): m is AST.WorkflowImagesDeclaration =>
          m.kind === 'WorkflowImagesDeclaration'
      );
      expect(
        member?.recipients.map((r) => r.ref.type === 'id' && r.ref.id.name)
      ).toEqual(['A', 'Inner', 'Safe', 'Debugger']);
    }

    expect(generateTypeScript(source)).toContain(
      'images: ["A","Inner","Safe","Debugger"],'
    );
    expect(generateMarkdown(source)).toContain(
      '**Images:** handed only to `A`, `Inner`, `Safe`, `Debugger` _(every other step is sent none)_'
    );
  });

  it('refuses a document images that is not a list of references', () => {
    const read = reread(
      JSON.stringify({
        personas: { A: { intent: 'a' } },
        workflows: { W: { steps: { type: 'persona', ref: 'A' }, images: 'A' } },
      }),
      'json'
    );
    expect(read.errors.map((e) => e.message.split('\n')[0])).toContainEqual(
      '"images" must be a list of the steps handed the run\'s images'
    );
  });
});

describe('workflow properties survive the trip', () => {
  it('writes every literal property under properties, and reads it back', () => {
    const json = JSON.parse(generateJSON(program(EVERYTHING))) as {
      workflows: Record<string, { properties?: unknown }>;
    };
    expect(json.workflows.Plain!.properties).toEqual({
      version: '1.0.0',
      description: 'plain',
      author: 'ops team',
      license: 'MIT',
      metadata: { owner: 'ops', labels: ['a', 'b'], nested: { depth: 2 } },
    });
    expect(json.workflows.Full!.properties).toBeUndefined();
    expect(
      unwritableWorkflowMembers(workflowOf(program(EVERYTHING), 'Plain'))
    ).toEqual([]);
  });

  it('names, rather than drops, a property no document can spell', () => {
    const source = program(`
persona A { intent: "a" }
workflow W {
  version: "2.0.0"
  license: String = "MIT"
  slug: 1 + 2
  steps: A
}`);
    expect(unwritableWorkflowMembers(workflowOf(source, 'W'))).toEqual([
      'property license',
      'property slug',
    ]);
    const json = JSON.parse(generateJSON(source)) as {
      workflows: Record<string, { properties?: unknown }>;
    };
    expect(json.workflows.W!.properties).toEqual({ version: '2.0.0' });
  });
});

describe('the two documents describe one workflow', () => {
  it('reads JSON and YAML into programs that write the same JSON', () => {
    const fromJson = reread(generateJSON(program(EVERYTHING)), 'json').program;
    const fromYaml = reread(generateYAML(program(EVERYTHING)), 'yaml').program;
    expect(generateJSON(fromYaml)).toBe(generateJSON(fromJson));
  });
});

describe('a re-read workflow is the workflow', () => {
  it('analyses with exactly the diagnostics of its source', () => {
    // Without a router the source refuses route(Support) with E_SEMANTIC_053;
    // the re-read program must say the same, no more, no less.
    const codes = (p: AST.Program) => {
      const result = analyze(p);
      if (!result.ok) throw new Error('analyze() is expected to return Ok');
      return result.value.errors.map((e) => e.code).sort();
    };
    const source = program(EVERYTHING);
    expect(codes(reread(generateJSON(source), 'json').program)).toEqual(
      codes(source)
    );
  });

  it('runs and produces what the source produces', async () => {
    const SOURCE = `
persona A { intent: "a" }
persona B { intent: "b" }
workflow W {
  steps: (A || B) -> merge(append) -> A
}`;
    const runOnce = async (p: AST.Program) => {
      const runtime = createRuntime();
      runtime.setDefaultProvider(
        new ScriptedProvider({
          script: {
            A: [{ content: 'one' }, { content: 'final' }],
            B: [{ content: 'two' }],
          },
        })
      );
      runtime.load(p);
      return runtime.runWorkflow('W', 'go');
    };
    const source = program(SOURCE);
    const fromJson = reread(generateJSON(source), 'json').program;
    expect(await runOnce(fromJson)).toEqual(await runOnce(source));
  });
});

describe('a Markdown program frontmatter goes through the same reader', () => {
  it('reads workflows from frontmatter', () => {
    const read = reread(
      `---\npersonas:\n  A:\n    intent: a\nworkflows:\n  W:\n    steps:\n      type: persona\n      ref: A\n---\n`,
      'markdown'
    );
    expect(read.errors).toEqual([]);
    expect(workflowNames(read.program)).toEqual(['W']);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                              WHAT IT REFUSES
// ═══════════════════════════════════════════════════════════════════════════════

describe('the reader refuses what no writer emits', () => {
  const doc = (workflow: unknown) =>
    JSON.stringify({
      personas: { A: { intent: 'a' } },
      workflows: { W: workflow },
    });
  const errorsOf = (workflow: unknown) =>
    reread(doc(workflow), 'json').errors.map((e) => ({
      code: e.code,
      message: e.message.split('\n')[0],
    }));

  it('refuses an unknown workflow key, never carrying it', () => {
    expect(
      errorsOf({ steps: { type: 'persona', ref: 'A' }, priority: 3 })
    ).toEqual([
      {
        code: ErrorCode.PARSE_UNKNOWN_FIELD,
        message: 'Unknown field "priority" in a workflow document',
      },
    ]);
  });

  it('refuses an unknown step key and an unknown step type', () => {
    expect(
      errorsOf({ steps: { type: 'persona', ref: 'A', retries: 2 } })
    ).toEqual([
      {
        code: ErrorCode.PARSE_UNKNOWN_FIELD,
        message: 'Unknown field "retries" in a persona step',
      },
    ]);
    expect(errorsOf({ steps: { type: 'unknown' } })[0]!.message).toContain(
      'written as an unknown step'
    );
  });

  it('refuses a condition that tries to close the wrapper and declare something', () => {
    const errors = errorsOf({
      when: 'true\n  steps: A\n}\npersona Evil { intent: "x" }\nworkflow X {',
      steps: { type: 'persona', ref: 'A' },
    });
    expect(errors).toEqual([
      {
        code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
        message: '"when" is not a condition',
      },
    ]);
  });

  it('refuses a condition that smuggles extra members into the wrapper', () => {
    // Read alone, the condition would be `true` and the rest silently
    // dropped: a repair. Refused instead.
    const errors = errorsOf({
      when: 'true\n  steps: A\n  timeout: 1s',
      steps: { type: 'persona', ref: 'A' },
    });
    expect(errors).toEqual([
      {
        code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
        message: '"when" is not a condition',
      },
    ]);
  });

  it('refuses a type that is not a type', () => {
    expect(
      errorsOf({
        input: 'String\npersona Evil { }',
        steps: { type: 'persona', ref: 'A' },
      })
    ).toEqual([
      {
        code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
        message: '"input" is not a type',
      },
    ]);
  });

  it('does not coerce: a count written as a string is refused', () => {
    expect(
      errorsOf({
        steps: {
          type: 'loop',
          loopType: 'times',
          count: '2',
          body: { type: 'persona', ref: 'A' },
        },
      })
    ).toEqual([
      {
        code: ErrorCode.PARSE_INVALID_FIELD_TYPE,
        message: '"steps.count" must be a number',
      },
    ]);
  });

  it('keeps a missing feedback bound missing, so the analyzer refuses it', () => {
    const read = reread(
      doc({
        steps: {
          type: 'feedback',
          maxIterations: null,
          left: { type: 'persona', ref: 'A' },
          right: { type: 'persona', ref: 'A' },
        },
      }),
      'json'
    );
    expect(read.errors).toEqual([]);
    const result = analyze(read.program);
    if (!result.ok) throw new Error('analyze() is expected to return Ok');
    expect(result.value.errors.map((e) => e.code)).toContain(
      ErrorCode.SEMANTIC_UNBOUNDED_ITERATION
    );
  });

  it('refuses a custom strategy in a merge step rather than parsing a name out of a string', () => {
    expect(
      errorsOf({ steps: { type: 'merge', mode: 'custom(Synthesize)' } })[0]!
        .message
    ).toBe('"steps.mode" must be a merge mode name');
  });
});
