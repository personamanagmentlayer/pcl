/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — literal types, run side: the schema offers the set, the runtime holds it
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A literal set in a capability or `fn` signature is a contract in both
 * directions. The model is offered exactly the values (`enum` / `const`), and
 * the runtime refuses anything else — in the arguments the model produced and
 * in the result the host returned — strictly: `"1"` is not `1`.
 */

import { parse as parseYAML } from 'yaml';

import type * as AST from '../../src/ast';
import {
  collectGenerationContext,
  generateJSON,
  generateMarkdown,
  generatePrompt,
  generateTypeScript,
  generateYAML,
} from '../../src/codegen';
import {
  ScriptedProvider,
  type Script,
} from '../../src/eval/scripted-provider';
import {
  createRuntime,
  type Message,
  type RuntimeEvent,
} from '../../src/runtime';
import {
  type CapabilityHandler,
  describeViolation,
  toolFor,
  validateShape,
} from '../../src/runtime/capabilities';
import { parseAnalysed, parseSourceAnalysed } from '../helpers/analysed';

const CLASSIFY = `capability Classify {
  input { mode: "fast" | "deep", retries: 0 | 1 }
  output { label: "spam" | "ham", final: true }
}`;

function capability(source: string): AST.CapabilityDeclaration {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  return parsed.value.program.statements.find(
    (s): s is AST.CapabilityDeclaration => s.kind === 'CapabilityDeclaration'
  )!;
}

describe('the tool schema offers the set', () => {
  it('as enum for several values and const for one, with their JSON type', () => {
    const tool = toolFor(capability(CLASSIFY));
    expect(tool.parameters.properties).toEqual({
      mode: { type: 'string', enum: ['fast', 'deep'] },
      retries: { type: 'integer', enum: [0, 1] },
    });
    expect(tool.parameters.required).toEqual(['mode', 'retries']);
  });

  it('as a bare enum when the values have several JSON types', () => {
    const tool = toolFor(
      capability(
        'capability C {\n  input { v: "a" | 1 }\n  output { ok: Bool }\n}'
      )
    );
    expect(tool.parameters.properties).toEqual({ v: { enum: ['a', 1] } });
  });
});

describe('validateShape holds the set, with no coercion', () => {
  const decl = capability(CLASSIFY);

  it('accepts the declared values', () => {
    expect(validateShape(decl.input, { mode: 'deep', retries: 1 })).toEqual([]);
    expect(validateShape(decl.output, { label: 'ham', final: true })).toEqual(
      []
    );
  });

  it('refuses a value outside the set, naming the set and not the value', () => {
    const violations = validateShape(decl.input, { mode: 'turbo', retries: 0 });
    expect(violations).toEqual([
      { kind: 'not-in-set', field: 'mode', expected: '"fast" | "deep"' },
    ]);
    expect(describeViolation(violations[0]!)).toBe(
      '"mode" is not one of "fast" | "deep"'
    );
    expect(describeViolation(violations[0]!)).not.toContain('turbo');
  });

  it('does not coerce: "1" is not 1, "true" is not true', () => {
    expect(validateShape(decl.input, { mode: 'fast', retries: '1' })).toEqual([
      { kind: 'not-in-set', field: 'retries', expected: '0 | 1' },
    ]);
    expect(
      validateShape(decl.output, { label: 'spam', final: 'true' })
    ).toEqual([{ kind: 'not-in-set', field: 'final', expected: 'true' }]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     A fn, under the real runtime
// ═══════════════════════════════════════════════════════════════════════════════

function message(content: string): Message {
  return {
    id: 'm1',
    from: null,
    to: null,
    content,
    metadata: {},
    timestamp: new Date(),
  };
}

async function runFn(script: Script, handler: CapabilityHandler) {
  const source = `type Label = "spam" | "ham"
persona Triage {
  intent: "triage mail"
  fn classify(text: String, mode: "fast" | "deep") -> { label: Label }
}`;
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  const provider = new ScriptedProvider({ script });
  const runtime = createRuntime({
    capabilities: new Map([['classify', handler]]),
  });
  runtime.setDefaultProvider(provider);
  const events: RuntimeEvent[] = [];
  runtime.on((event) => {
    events.push(event);
  });
  runtime.load(parsed.value.program);
  const response = await runtime.getPersona('Triage')!.process(message('go'));
  const audited = events.filter(
    (e): e is Extract<RuntimeEvent, { type: 'persona:capability' }> =>
      e.type === 'persona:capability'
  );
  return { response, audited, provider };
}

describe('a fn with literal types, through the runtime', () => {
  it('serves a call whose arguments and result are in the set', async () => {
    const { audited, response } = await runFn(
      {
        Triage: [
          {
            toolCalls: [
              {
                name: 'classify',
                arguments: { text: 'buy now', mode: 'fast' },
              },
            ],
          },
          { content: 'labelled' },
        ],
      },
      async () => ({ label: 'spam' })
    );
    expect(audited.map((e) => e.outcome)).toEqual(['served']);
    expect(response.content).toBe('labelled');
  });

  it('refuses a result outside the set, and the model reads why', async () => {
    const { audited, provider } = await runFn(
      {
        Triage: [
          {
            toolCalls: [
              { name: 'classify', arguments: { text: 'hi', mode: 'deep' } },
            ],
          },
          { content: 'answered anyway' },
        ],
      },
      async () => ({ label: 'maybe' })
    );
    expect(audited.map((e) => e.outcome)).toEqual(['invalid-result']);
    const block = provider.requests[1]!.capabilityBlocks[0] ?? '';
    expect(block).toContain('"label" is not one of "spam" | "ham"');
    expect(block).not.toContain('maybe');
  });

  it('refuses an argument outside the set before the handler runs', async () => {
    let called = false;
    const { audited } = await runFn(
      {
        Triage: [
          {
            toolCalls: [
              { name: 'classify', arguments: { text: 'hi', mode: 'turbo' } },
            ],
          },
          { content: 'answered anyway' },
        ],
      },
      async () => {
        called = true;
        return { label: 'ham' };
      }
    );
    expect(audited.map((e) => e.outcome)).toEqual(['invalid-arguments']);
    expect(called).toBe(false);
  });

  it('offers the model the set in the tool it is given', async () => {
    const { provider } = await runFn(
      { Triage: [{ content: 'no call' }] },
      async () => ({ label: 'ham' })
    );
    expect(provider.requests[0]!.tools).toEqual(['classify']);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     Targets and documents
// ═══════════════════════════════════════════════════════════════════════════════

const PROGRAM = `${CLASSIFY}
persona A { intent: "a" capabilities: [Classify] }
workflow W {
  input: { status: "success" | "failure" }
  steps: A
}`;

function program(): AST.Program {
  const parsed = parseAnalysed(PROGRAM);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  return parsed.value.program;
}

describe('the targets write the set', () => {
  it('TypeScript types the handler with the same union', () => {
    const code = generateTypeScript(program());
    expect(code).toContain('readonly mode: "fast" | "deep";');
    expect(code).toContain('readonly retries: 0 | 1;');
    expect(code).toContain('readonly final: true;');
  });

  it('Markdown lists the set; the prompt names the capability, whose schema carries it', () => {
    const markdown = generateMarkdown(program());
    expect(markdown).toContain('- `mode`: `"fast" | "deep"`');
    const ast = program();
    const persona = ast.statements.find(
      (s): s is AST.PersonaDeclaration => s.kind === 'PersonaDeclaration'
    )!;
    // The prompt is the runtime's own builder: it names what may be invoked;
    // the values travel in the tool schema, asserted above.
    expect(generatePrompt(persona, collectGenerationContext(ast))).toContain(
      'You can invoke these capabilities: Classify.'
    );
  });

  it.each([
    ['json', generateJSON, (text: string) => JSON.parse(text)],
    ['yaml', generateYAML, (text: string) => parseYAML(text)],
  ] as const)(
    '%s writes it and reads it back as a fixed point',
    (format, write, read) => {
      const first = write(program());
      const document = read(first) as {
        capabilities: Record<string, { input: Record<string, string> }>;
        workflows: Record<string, { input: string }>;
      };
      expect(document.capabilities.Classify!.input).toEqual({
        mode: '"fast" | "deep"',
        retries: '0 | 1',
      });
      expect(document.workflows.W!.input).toBe(
        '{ status: "success" | "failure" }'
      );

      const reread = parseSourceAnalysed(first, { format });
      if (!reread.ok)
        throw new Error('parseSourceAnalysed() is expected to return Ok');
      expect(reread.value.errors.map((e) => e.message)).toEqual([]);
      expect(write(reread.value.program)).toBe(first);
    }
  );
});
