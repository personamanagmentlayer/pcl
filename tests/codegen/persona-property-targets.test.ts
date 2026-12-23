/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — every persona property, through every target that carries it
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * One row per property of the closed vocabulary (E_SEMANTIC_138). Each row
 * states what each target owes it:
 *
 *  - prompt: what `Runtime.load` puts in the system prompt — and only that;
 *  - typescript: the `PersonaConfig` key the runtime builds, by the same
 *    function, or the generated shape that carries it;
 *  - markdown: the line a reader finds it on;
 *  - json and yaml: the document key, read back to the same declaration — and
 *    a second write equal to the first (read → write → read is a fixed point).
 *
 * The gaps this closed, each one a row below: the TypeScript target never read
 * `output_format` or `max_tokens` (only the camelCase aliases), never wrote
 * `tier`, `prompt_cache` or the contract, wrote `maxCapabilityRounds` where the
 * runtime reads `capabilityRounds`, and filled what a persona did not say with
 * values outside the vocabularies (`outputFormat: 'text'`). The prompt target
 * never asked for the declared output format. JSON and YAML dropped `provider`,
 * the registry metadata, the three aliases, and every property an interface
 * declares — a persona exported that way no longer implemented its interface.
 * Markdown documented the intent and the tone, and none of the rest.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { analyze } from '../../src/semantic';
import { generate } from '../../src/codegen';
import { createRuntime } from '../../src/runtime';
import { VerifierRegistry } from '../../src/runtime/gates';
import type {
  AIProvider,
  GenerationRequest,
  GenerationResponse,
} from '../../src/runtime';
import type * as AST from '../../src/ast';
import { parseAnalysed, parseSourceAnalysed } from '../helpers/analysed';

interface Row {
  readonly label: string;
  /** Declarations before the persona. */
  readonly before?: string;
  /** Members of `persona P`, besides its intent. */
  readonly body: string;
  readonly prompt?: string;
  readonly typescript: readonly string[];
  readonly markdown: string;
  /** The document key and value, or `properties` for the source bag. */
  readonly document: readonly [string, unknown];
}

const CAPABILITY = 'capability Ping { output { ok: Bool } }\n';

const ROWS: readonly Row[] = [
  {
    label: 'intent',
    body: '',
    prompt: 'Review patches',
    typescript: ['intent: "Review patches",'],
    markdown: '**Purpose:** Review patches',
    document: ['intent', 'Review patches'],
  },
  {
    label: 'tone',
    body: 'tone: socratic',
    prompt: 'Your communication tone should be: socratic',
    typescript: ["tone: 'socratic' as const,"],
    markdown: '**Tone:** socratic',
    document: ['tone', 'socratic'],
  },
  {
    label: 'depth',
    body: 'depth: exhaustive',
    prompt:
      'Provide exhaustive analysis covering all aspects and implications.',
    typescript: ["depth: 'exhaustive' as const,"],
    markdown: '| Depth | `exhaustive` |',
    document: ['depth', 'exhaustive'],
  },
  {
    label: 'verbosity',
    body: 'verbosity: verbose',
    prompt: 'Be thorough and elaborate in your responses.',
    typescript: ["verbosity: 'verbose' as const,"],
    markdown: '| Verbosity | `verbose` |',
    document: ['verbosity', 'verbose'],
  },
  {
    // Documented as a file setting, and settable only by `/persona context=`
    // until 2026-12-07: it is read from the file now, by the same function.
    label: 'context',
    body: 'context: full',
    typescript: ["contextSize: 'full' as const,"],
    markdown: '| Context | `full` |',
    document: ['context', 'full'],
  },
  {
    label: 'output_format',
    body: 'output_format: json',
    prompt: 'Format your response as valid JSON.',
    typescript: ["outputFormat: 'json' as const,"],
    markdown:
      '| Output format | `json` — Format your response as valid JSON. |',
    document: ['output_format', 'json'],
  },
  {
    label: 'outputFormat (alias)',
    body: 'outputFormat: yaml',
    prompt: 'Format your response as valid YAML.',
    typescript: ["outputFormat: 'yaml' as const,"],
    markdown:
      '| Output format | `yaml` — Format your response as valid YAML. |',
    document: ['output_format', 'yaml'],
  },
  {
    label: 'temperature',
    body: 'temperature: 1.3',
    typescript: ['temperature: 1.3,'],
    markdown: '| Temperature | `1.3` |',
    document: ['temperature', 1.3],
  },
  {
    label: 'max_tokens',
    body: 'max_tokens: 1234',
    typescript: ['maxTokens: 1234,'],
    markdown: '| Max tokens | `1234` |',
    document: ['max_tokens', 1234],
  },
  {
    label: 'maxTokens (alias)',
    body: 'maxTokens: 1234',
    typescript: ['maxTokens: 1234,'],
    markdown: '| Max tokens | `1234` |',
    document: ['max_tokens', 1234],
  },
  {
    label: 'tier',
    body: 'tier: deep',
    typescript: ["tier: 'deep' as const,"],
    markdown: '| Tier | `deep` |',
    document: ['tier', 'deep'],
  },
  {
    label: 'prompt_cache',
    body: 'prompt_cache: true',
    typescript: ['promptCache: true,'],
    markdown: '| Prompt cache | `true` |',
    document: ['prompt_cache', true],
  },
  {
    label: 'max_capability_rounds',
    before: CAPABILITY,
    body: 'capabilities: [Ping]\n  max_capability_rounds: 3',
    typescript: ['capabilityRounds: 3,'],
    markdown: '| Capability rounds | `3` |',
    document: ['max_capability_rounds', 3],
  },
  {
    label: 'maxCapabilityRounds (alias)',
    before: CAPABILITY,
    body: 'capabilities: [Ping]\n  maxCapabilityRounds: 3',
    typescript: ['capabilityRounds: 3,'],
    markdown: '| Capability rounds | `3` |',
    document: ['max_capability_rounds', 3],
  },
  {
    label: 'provider (a word)',
    body: 'provider: anthropic',
    typescript: [
      'constructor(provider: NonNullable<Parameters<typeof createPersona>[3]>) {',
      "this.instance = createPersona('P', 'P', PConfig, provider);",
    ],
    markdown: '| Providers | `anthropic` |',
    document: ['provider', 'anthropic'],
  },
  {
    label: 'provider (a string)',
    body: 'provider: "azure-openai"',
    typescript: ["createPersona('P', 'P', PConfig, provider);"],
    markdown: '| Providers | `azure-openai` |',
    document: ['provider', 'azure-openai'],
  },
  {
    label: 'lock',
    body: 'lock: "sealed for audit"',
    typescript: ['lock: {"reason":"sealed for audit"'],
    markdown: 'Locked: sealed for audit',
    document: ['lock', 'sealed for audit'],
  },
  {
    label: 'autonomous',
    body: 'risk: high\n  autonomous: "pilot run"',
    typescript: ['autonomous: "pilot run",'],
    markdown: '**Autonomous:** pilot run',
    document: ['autonomous', 'pilot run'],
  },
  {
    label: 'name (display name)',
    body: 'name: "Patch Reviewer"',
    typescript: [],
    markdown: '- **name:** `"Patch Reviewer"`',
    document: ['display_name', 'Patch Reviewer'],
  },
  ...(
    [
      ['version', '"1.0"', '1.0'],
      ['description', '"Reviews patches"', 'Reviews patches'],
      ['author', '"Ada"', 'Ada'],
      ['authorEmail', '"ada@example.org"', 'ada@example.org'],
      ['organization', '"Analytical"', 'Analytical'],
      ['license', '"MIT"', 'MIT'],
      ['slug', '"patch-reviewer"', 'patch-reviewer'],
    ] as const
  ).map(
    ([key, source, value]): Row => ({
      label: `${key} (registry metadata)`,
      body: `${key}: ${source}`,
      typescript: [],
      markdown: `- **${key}:** \`${source}\``,
      document: [key, value],
    })
  ),
  {
    label: 'an ARAL section',
    body: 'metadata: { id: "p", name: "P", version: "1.0.0", owner: "team" }',
    typescript: [],
    markdown:
      '- `metadata`: `{ id: "p", name: "P", version: "1.0.0", owner: "team" }`',
    document: [
      'metadata',
      { id: 'p', name: 'P', version: '1.0.0', owner: 'team' },
    ],
  },
  {
    label: 'a property an interface declares',
    before: 'interface Scored { score: Int }\n',
    body: 'score: Int = 3',
    typescript: ['export const PProperties = {', 'score: 3,'],
    markdown: '- `score`: `3` (`Int`)',
    document: ['properties', { score: 'Int = 3' }],
  },
  {
    label: 'an interface property valued by an enum member',
    before:
      'enum Channel { Email, Sms }\ninterface Notified { channel: Channel }\n',
    // The runtime, TypeScript and Markdown read the folded program
    // (compose/named-values): the member is the literal it stands for. A
    // JSON or YAML document carries the reference as written (ADR-041 A7 as
    // amended by ADR-042 D8): `Channel.Email` reads back as the member.
    body: 'channel: Channel.Email',
    typescript: ['channel: "Email",'],
    markdown: '- `channel`: `"Email"`',
    document: ['properties', { channel: 'Channel.Email' }],
  },
];

function sourceOf(row: Row): string {
  const implementsClause = row.before?.includes('interface Notified')
    ? ' implements Notified'
    : row.before?.includes('interface Scored')
      ? ' implements Scored'
      : '';
  return (
    (row.before ?? '') +
    `persona P${implementsClause} {\n  intent: "Review patches"\n  ${row.body}\n}\n`
  );
}

function checked(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  expect(analysis.value.errors).toEqual([]);
  return parsed.value.program;
}

function reread(text: string, format: 'json' | 'yaml'): AST.Program {
  const read = parseSourceAnalysed(text, { format });
  if (!read.ok)
    throw new Error('parseSourceAnalysed() is expected to return Ok');
  expect(read.value.errors).toEqual([]);
  const analysis = analyze(read.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  // An interface still satisfied, a setting still valid: the re-read persona
  // is the one that was written, not one the analyzer now refuses.
  expect(analysis.value.errors).toEqual([]);
  return read.value.program;
}

function personaIn(program: AST.Program): AST.PersonaDeclaration {
  return program.statements.find(
    (statement) => statement.kind === 'PersonaDeclaration'
  ) as AST.PersonaDeclaration;
}

describe.each(ROWS)('$label', (row) => {
  const program = checked(sourceOf(row));

  it('prompt: carries it exactly when the runtime’s system prompt does', () => {
    const prompt = generate(program, { target: 'prompt' });
    if (row.prompt !== undefined) expect(prompt).toContain(row.prompt);
  });

  it('typescript: writes the configuration the runtime builds', () => {
    const typescript = generate(program, { target: 'typescript' });
    for (const line of row.typescript) expect(typescript).toContain(line);
  });

  it('markdown: documents it', () => {
    expect(generate(program, { target: 'markdown' })).toContain(row.markdown);
  });

  it.each(['json', 'yaml'] as const)(
    '%s: writes it, reads it back, and writes it again unchanged',
    (format) => {
      const first = generate(program, { target: format });
      const document =
        format === 'json'
          ? (JSON.parse(first) as { personas: Record<string, unknown> })
          : null;
      if (document !== null) {
        const [key, value] = row.document;
        expect((document.personas.P as Record<string, unknown>)[key]).toEqual(
          value
        );
      }
      const back = reread(first, format);
      expect(generate(back, { target: format })).toBe(first);
    }
  );
});

describe('an alias is written under its canonical key', () => {
  it.each([
    ['outputFormat: json', 'output_format'],
    ['maxTokens: 10', 'max_tokens'],
  ])('%s', (line, canonical) => {
    const program = checked(`persona P {\n  intent: "x"\n  ${line}\n}\n`);
    const back = personaIn(
      reread(generate(program, { target: 'json' }), 'json')
    );
    expect(
      back.body.members
        .filter(
          (member): member is AST.PropertyDeclaration =>
            member.kind === 'PropertyDeclaration'
        )
        .map((member) => member.name.name)
    ).toEqual(['intent', canonical]);
  });
});

describe('the TypeScript config is the runtime’s', () => {
  const source = `persona P {
  intent: "Review patches"
  depth: thorough
  context: minimal
  output_format: json
  max_tokens: 99
  tier: deep
  prompt_cache: true
  verify { secrets: "output.no-secrets" }
  on_violation: regenerate(2)
  on_stream: buffer
  constraints { "never print a credential" -> secrets }
}
`;
  const program = checked(source);
  const typescript = generate(program, { target: 'typescript' });

  it('states what the persona declares, from the function Runtime.load calls', () => {
    const runtime = createRuntime({
      verifiers: new VerifierRegistry([
        {
          id: 'output.no-secrets',
          run: () =>
            Promise.resolve({ status: 'pass' as const, summary: 'ok' }),
        },
      ]),
    });
    runtime.load(program);
    const declared = runtime.getPersona('P')!.getDeclaredConfig();
    expect(typescript).toContain(`maxTokens: ${declared.maxTokens},`);
    expect(declared.contextSize).toBe('minimal');
    expect(typescript).toContain(
      `contextSize: '${declared.contextSize}' as const,`
    );
    expect(typescript).toContain(
      `outputFormat: '${declared.outputFormat}' as const,`
    );
    expect(typescript).toContain(`tier: '${declared.tier}' as const,`);
    expect(typescript).toContain(`promptCache: ${declared.promptCache},`);
    expect(typescript).toContain(`verify: ${JSON.stringify(declared.verify)},`);
    expect(typescript).toContain(
      `onViolation: ${JSON.stringify(declared.onViolation)},`
    );
    expect(typescript).toContain(`onStream: '${declared.onStream}' as const,`);
    expect(typescript).toContain(
      `constraints: ${JSON.stringify(declared.constraints)},`
    );
  });

  it('leaves what the persona does not declare to the runtime’s defaults', () => {
    const bare = generate(checked('persona Q {\n  intent: "x"\n}\n'), {
      target: 'typescript',
    });
    // `'text'` and `'balanced'` are in neither vocabulary; the runtime's own
    // defaults are `prose` and `normal`, and createPersona applies them.
    expect(bare).not.toContain('outputFormat:');
    expect(bare).not.toContain('verbosity:');
    expect(bare).not.toContain('maxTokens:');
  });

  it('writes no key the runtime does not read', () => {
    expect(typescript).not.toContain('maxCapabilityRounds');
  });
});

describe('the compiled prompt asks for the format the executed one does', () => {
  function capturing(): { provider: AIProvider; prompt: () => string } {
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
    return { provider, prompt: () => captured };
  }

  it('the compiled prompt is the executed one, the sentence included', async () => {
    const program = checked(
      'persona P {\n  intent: "Review patches"\n  output_format: mermaid\n}\n'
    );
    const { provider: host, prompt } = capturing();
    const runtime = createRuntime();
    runtime.setDefaultProvider(host);
    runtime.load(program);
    runtime.activate('P');
    const sent = await runtime.send('P', 'hello');
    if (!sent.ok) throw sent.error;

    const sentence = 'Format your response as a Mermaid diagram.';
    expect(prompt()).toContain(sentence);
    expect(generate(program, { target: 'prompt' })).toBe(prompt());
  });
});
