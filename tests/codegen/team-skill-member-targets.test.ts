/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — every team clause and every skill member, through every target
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A team has no property and a skill has one (E_SEMANTIC_139, E_SEMANTIC_140):
 * what they declare is their clauses and members. One row per clause, per
 * member, stating what each target owes it:
 *
 *  - typescript: the `createTeam` configuration, or the composed persona
 *    configuration `Runtime.load` builds, by the same function;
 *  - markdown: the line a reader finds it on;
 *  - json and yaml: the document key, read back to the same declaration — a
 *    second write equal to the first (read → write → read is a fixed point);
 *  - prompt: what the executed system prompt carries, and nothing more.
 *
 * Hooks and risk on a team have their own rows in hooks-targets and
 * risk-targets. A custom merge strategy has its own in custom-merge-targets.
 *
 * The gap this closed: a persona composed from a skill was described by the
 * compiled prompt without the skill's `items`, which the executed prompt
 * states ("Your expertise includes: …"); and `requires(S, S)` stated S's
 * instructions and constraints twice in the compiled prompt and the Markdown
 * document, once in the executed prompt.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { generate, generateTeamPrompt } from '../../src/codegen';
import { parseSource } from '../../src/loader';
import { createRuntime } from '../../src/runtime';
import type {
  AIProvider,
  GenerationRequest,
  GenerationResponse,
} from '../../src/runtime';
import type * as AST from '../../src/ast';

function checked(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  expect(analysis.value.errors).toEqual([]);
  return parsed.value.program;
}

function fixedPoint(program: AST.Program, format: 'json' | 'yaml'): string {
  const first = generate(program, { target: format });
  const read = parseSource(first, { format });
  if (!read.ok) throw new Error('parseSource() is expected to return Ok');
  expect(read.value.errors).toEqual([]);
  const analysis = analyze(read.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  expect(analysis.value.errors).toEqual([]);
  expect(generate(read.value.program, { target: format })).toBe(first);
  return first;
}

// ─────────────────────────────────────────────────────────────────────────────
//  Team clauses
// ─────────────────────────────────────────────────────────────────────────────

interface TeamRow {
  readonly label: string;
  /** Clauses of `team T`, besides `members: [A, B]`. */
  readonly body: string;
  readonly typescript: readonly string[];
  readonly markdown: string;
  readonly document: readonly [string, unknown];
  /** The team prompt line, where the clause is something the model is told. */
  readonly prompt?: string;
}

const TEAM_ROWS: readonly TeamRow[] = [
  {
    label: 'members',
    body: '',
    typescript: ['members: ["A","B"],'],
    markdown: '#### Members\n- A\n- B',
    document: ['members', ['A', 'B']],
    prompt: '## A\nRole: a',
  },
  {
    label: 'primary',
    body: 'primary: A',
    typescript: ["primary: 'A',"],
    markdown: '- A *(primary)*',
    document: ['primary', 'A'],
    prompt: 'Primary Lead: A',
  },
  {
    label: 'merge',
    body: 'merge: consensus',
    typescript: ["mergeMode: 'consensus' as const,"],
    markdown: '**Merge Mode:** consensus',
    document: ['merge', 'consensus'],
    prompt: 'Merge Strategy: consensus',
  },
  {
    label: 'merge: debate(rounds, consensus)',
    body: 'merge: debate(rounds: 3, consensus: 0.5)',
    typescript: ['debate: { rounds: 3, consensus: 0.5 },'],
    markdown: '**Debate:** up to 3 rounds',
    document: ['merge', { debate: { rounds: 3, consensus: 0.5 } }],
    prompt: 'Worst case: 6 model calls (2 members × 3 rounds)',
  },
  {
    label: 'quorum',
    body: 'quorum: 1/2',
    typescript: ['quorum: { required: 1, total: 2 },'],
    markdown: '**Quorum:** 1/2',
    document: ['quorum', { required: 1, total: 2 }],
    prompt: 'Quorum Required: 1/2',
  },
  {
    label: 'conflict',
    body: 'conflict: B > A',
    typescript: ['conflictOrder: ["B","A"],'],
    markdown: '**Conflict precedence:** B > A',
    document: ['conflictOrder', ['B', 'A']],
  },
  {
    label: 'delegate',
    body: 'delegate { security: A  "release-notes": B }',
    typescript: ['delegates: {"security":"A","release-notes":"B"},'],
    markdown: '- `security` → A\n- `release-notes` → B',
    document: ['delegates', { security: 'A', 'release-notes': 'B' }],
  },
  {
    label: 'weights',
    body: 'merge: weighted\n  weights { A: 0.7  B: 0.3 }',
    typescript: ['weights: {"A":0.7,"B":0.3},'],
    markdown: '#### Weights\n- A: 0.7\n- B: 0.3',
    document: ['weights', { A: 0.7, B: 0.3 }],
  },
  {
    label: 'topic',
    body: 'merge: debate\n  topic: "the plan"',
    typescript: ['topic: "the plan",'],
    markdown: '**Debate topic:** the plan',
    document: ['topic', 'the plan'],
    prompt: 'Debate Topic: the plan',
  },
  {
    label: 'timeout',
    body: 'timeout: 45s',
    typescript: ['timeout: 45000,'],
    markdown: '**Member timeout:** 45s per attempt',
    document: ['timeout', '45s'],
  },
];

const PERSONAS = 'persona A { intent: "a" }\npersona B { intent: "b" }\n';

describe.each(TEAM_ROWS)('team $label', (row) => {
  const program = checked(
    `${PERSONAS}team T {\n  members: [A, B]\n  ${row.body}\n}\n`
  );

  it('typescript: writes the configuration createTeam receives', () => {
    const typescript = generate(program, { target: 'typescript' });
    for (const line of row.typescript) expect(typescript).toContain(line);
  });

  it('markdown: documents it', () => {
    expect(generate(program, { target: 'markdown' })).toContain(row.markdown);
  });

  it.each(['json', 'yaml'] as const)(
    '%s: writes it, reads it back, and writes it again unchanged',
    (format) => {
      const first = fixedPoint(program, format);
      if (format === 'json') {
        const document = JSON.parse(first) as {
          teams: Record<string, Record<string, unknown>>;
        };
        const [key, value] = row.document;
        expect(document.teams.T![key]).toEqual(value);
      }
    }
  );

  it('prompt: states what the model is told of the team', () => {
    if (row.prompt === undefined) return;
    const team = program.statements.find(
      (s): s is AST.TeamDeclaration => s.kind === 'TeamDeclaration'
    )!;
    const personas = new Map(
      program.statements
        .filter(
          (s): s is AST.PersonaDeclaration => s.kind === 'PersonaDeclaration'
        )
        .map((s) => [s.id.name, s])
    );
    expect(generateTeamPrompt(team, personas)).toContain(row.prompt);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Skill members
// ─────────────────────────────────────────────────────────────────────────────

const SKILL = `skill S {
  description: "Careful review"
  instructions: "State what you verified."
  items: ["review"]
  category: "quality"
  tools: ["doc.read"]
  dependencies: ["git"]
  examples: [{ description: "an example", code: "x = 1" }]
  constraints { "Never guess" }
}
`;

describe('every skill member reaches the documents, and back', () => {
  const program = checked(SKILL);

  it.each(['json', 'yaml'] as const)('%s is a fixed point', (format) => {
    fixedPoint(program, format);
  });

  it.each([
    ['description', 'Careful review'],
    ['instructions', 'State what you verified.'],
    ['items', ['review']],
    ['category', 'quality'],
    ['tools', ['doc.read']],
    ['dependencies', ['git']],
    ['examples', [{ description: 'an example', code: 'x = 1' }]],
    ['constraints', ['Never guess']],
  ])('json carries %s', (key, value) => {
    const document = JSON.parse(generate(program, { target: 'json' })) as {
      skills: Record<string, Record<string, unknown>>;
    };
    expect(document.skills.S![key]).toEqual(value);
  });

  it('json carries verify, and reads it back', () => {
    const bound = checked(
      'skill V {\n  instructions: "x"\n  constraints { "Never guess" -> honest }\n  verify { honest: "output.no-guess" }\n}\n'
    );
    const document = JSON.parse(fixedPoint(bound, 'json')) as {
      skills: Record<string, Record<string, unknown>>;
    };
    expect(document.skills.V!.verify).toEqual({ honest: 'output.no-guess' });
  });
});

describe('a composed skill reaches the persona it composes, in every target', () => {
  const program = checked(`${SKILL}persona R requires(S) { intent: "r" }\n`);

  it('typescript: the configuration Runtime.load builds', () => {
    const typescript = generate(program, { target: 'typescript' });
    expect(typescript).toContain('skills: ["review"],');
    expect(typescript).toContain(
      'fragmentInstructions: [{"from":"S","text":"State what you verified."}],'
    );
    expect(typescript).toContain('"text":"Never guess"');
  });

  it('markdown: what each fragment contributes', () => {
    const markdown = generate(program, { target: 'markdown' });
    expect(markdown).toContain('- review _(from S)_');
    expect(markdown).toContain('- State what you verified. _(from S)_');
  });

  it('prompt: the items, the instructions and the constraints, as executed', async () => {
    const compiled = generate(program, { target: 'prompt' });
    const executed = await executedPrompt(program, 'R');

    expect(executed).toContain('Your expertise includes: review');
    expect(compiled).toContain(
      'EXPERTISE & SKILLS\n══════════════════════\n• review'
    );

    expect(executed).toContain('From the S skill: State what you verified.');
    expect(compiled).toContain('From the S skill: State what you verified.');

    expect(executed).toContain('Never guess');
    expect(compiled).toContain('Never guess');
  });
});

describe('a skill named twice in requires(...) is composed once', () => {
  const program = checked(`${SKILL}persona R requires(S, S) { intent: "r" }\n`);
  const count = (text: string, needle: string): number =>
    text.split(needle).length - 1;

  it('prompt: once, as executed', async () => {
    const compiled = generate(program, { target: 'prompt' });
    const executed = await executedPrompt(program, 'R');
    for (const text of [compiled, executed]) {
      expect(count(text, 'State what you verified.')).toBe(1);
      expect(count(text, 'Never guess')).toBe(1);
      expect(count(text, 'review')).toBe(1);
    }
  });

  it('markdown: once', () => {
    const markdown = generate(program, { target: 'markdown' });
    expect(count(markdown, 'State what you verified.')).toBe(1);
    expect(count(markdown, '- review _(from S)_')).toBe(1);
  });
});

async function executedPrompt(
  program: AST.Program,
  persona: string
): Promise<string> {
  let captured = '';
  const provider: AIProvider = {
    name: 'capturing',
    capabilities: {
      streaming: false,
      toolCalling: false,
      vision: false,
      maxTokens: 4096,
      maxContextWindow: 8192,
      models: ['test-model'],
    },
    async generateResponse(
      request: GenerationRequest
    ): Promise<GenerationResponse> {
      captured = request.systemPrompt ?? '';
      return {
        content: 'ok',
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
        finishReason: 'stop',
      };
    },
    async *streamResponse() {
      throw new Error('not used');
    },
    countTokens: (text: string) => Math.ceil(text.length / 4),
  };
  const runtime = createRuntime();
  runtime.setDefaultProvider(provider);
  runtime.load(program);
  runtime.activate(persona);
  const sent = await runtime.send(persona, 'hello');
  if (!sent.ok) throw sent.error;
  return captured;
}
