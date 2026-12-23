/**
 * ADR-045 T1, T4, T5 — the compiled prompt is the executed prompt.
 *
 * Not "agrees with": **is**, byte for byte. Each case is loaded into a runtime
 * with the host registrations it needs, sent one message, and the
 * `systemPrompt` the provider received is compared with what the prompt
 * target writes for the same instance. The corpus spans every input the
 * builder reads (see `tests/fixtures/system-prompt/cases.ts`) and every
 * `examples/` persona that loads.
 */

import {
  collectGenerationContext,
  framedPromptInstance,
  generatePrompt,
  generatePromptInstances,
  type PromptInstance,
} from '../../src/codegen';
import { createRuntime, type RuntimeEvent } from '../../src/runtime';
import { digestEvidence } from '../../src/runtime/gates';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import type * as AST from '../../src/ast';
import { programAsLoaded } from '../../src/compose/loaded-program';
import { createAuditLog } from '../../src/audit';
import { MemorySink } from '../audit/helpers';
import { buildApprovalDutyPrompt } from '../../src/compose/approval';
import {
  allCases,
  CONVERGENCE_CASES,
  executedPrompt,
  programOf,
  TARGETED_CASES,
  type PromptCase,
} from '../fixtures/system-prompt/cases';
import { itByHost, hostVouched } from '../helpers/analysed';

function personaIn(program: AST.Program, name: string): AST.PersonaDeclaration {
  const found = program.statements.find(
    (s): s is AST.PersonaDeclaration =>
      s.kind === 'PersonaDeclaration' && s.id.name === name
  );
  if (found === undefined) throw new Error(`no persona ${name}`);
  return found;
}

/** The instance key the runtime journals: `Review::Critic[p=M]`. */
function instanceKeyOf(c: PromptCase): string {
  if (c.args === undefined) return c.persona;
  const members = Object.entries(c.args).map(([p, m]) => `${p}=${m}`);
  return `${c.persona}[${members.join(',')}]`;
}

function compiledInstance(c: PromptCase): PromptInstance {
  const context = collectGenerationContext(programOf(c.source));
  // By canonical key, so a module member is found as `Review::Critic`.
  const persona = context.personas.get(c.persona);
  if (persona === undefined)
    throw new Error(`${c.id}: no persona ${c.persona}`);
  const instances = generatePromptInstances(persona, context);
  // A file name carries no `::`, so an instance is keyed by its bare name.
  const key = instanceKeyOf(c).split('::').at(-1)!;
  const found = instances.find((instance) => instance.key === key);
  if (found === undefined) {
    throw new Error(
      `${c.id}: no instance ${key} among ${instances.map((i) => i.key).join(', ')}`
    );
  }
  return found;
}

describe('T1 — every instance of the corpus: compiled === executed', () => {
  const cases = allCases();

  it('covers the targeted inputs and the examples that load', () => {
    expect(cases.length).toBeGreaterThan(TARGETED_CASES.length);
  });

  it.each(cases.map((c) => [c.id, c] as const))('%s', async (_id, c) => {
    const compiled = compiledInstance(c);
    expect(compiled.template).toBeNull();
    expect(compiled.prompt).toBe(await executedPrompt(c));
  });
});

describe('T1 — a declaration of the parsed program, as a host holds it', () => {
  // `generatePrompt` used to refuse a parsed declaration whose values are
  // named (ADR-042): the caller had to fold the program first, with a function
  // the package does not export. It folds now, as `Runtime.load` does.
  it.each([
    [
      'a constant read by a template',
      'const product = "Acme"\npersona P {\n  intent: `Help with ${product}`\n}\n',
      'P',
    ],
    [
      'an exported persona',
      'export persona P {\n  intent: "exported"\n}\n',
      'P',
    ],
    [
      'a persona in a module',
      'module M {\n  const area = "billing"\n  export persona P {\n    intent: `Answer about ${area}`\n  }\n}\n',
      'M::P',
    ],
    [
      'a persona granted a fn',
      'persona P {\n  intent: "search"\n  fn search(query: String) -> { hits: Array<String> }\n}\n',
      'P',
    ],
  ])('%s', async (_label, source, key) => {
    const parsed = programOf(source);
    const context = collectGenerationContext(parsed);
    const bare = key.split('::').at(-1)!;
    const declaration = (
      key.includes('::')
        ? (
            parsed.statements.find(
              (s) => s.kind === 'ModuleDeclaration'
            ) as AST.ModuleDeclaration
          ).body
        : parsed.statements
    )
      .map((s) =>
        s.kind === 'ExportDeclaration'
          ? (s as AST.ExportDeclaration).declaration
          : s
      )
      .find(
        (s): s is AST.PersonaDeclaration =>
          s?.kind === 'PersonaDeclaration' && s.id.name === bare
      )!;
    const compiled = generatePrompt(declaration, context);
    expect(compiled).toBe(
      await executedPrompt({
        id: key,
        source,
        persona: key,
        host: () => ({
          capabilities: new Map([['search', async () => ({ hits: [] })]]),
        }),
      })
    );
    expect(compiled).not.toContain('${');
  });
});

describe('T1 — a template: the family, holes in place of the agent values', () => {
  const SOURCE = `persona Concierge {
  slot customer: Name(max: 48)
  slot tenant: Identifier(max: 16)
  intent: \`Assist the customers of \${customer} (tenant \${tenant}) with their bookings\`
  tone: friendly
}
`;

  it('fills each hole with the agent value, and is then the text the agent runs', async () => {
    const program = programAsLoaded(programOf(SOURCE));
    const [family] = generatePromptInstances(
      personaIn(program, 'Concierge'),
      collectGenerationContext(program)
    );
    expect(family!.template).not.toBeNull();

    const provider = new ScriptedProvider({
      script: { '*': [{ content: 'ok' }] },
    });
    // An instantiation is journalled with keyed digests (ADR-044 D9).
    const runtime = createRuntime({
      audit: createAuditLog({
        sink: new MemorySink(),
        subjectSalt: 'adr045-compiled-prompt-test-salt-0123456789',
      }),
    });
    runtime.setDefaultProvider(provider);
    runtime.load(program);
    const created = runtime.instantiate('Concierge', 'acme', {
      customer: 'Acme Corp',
      tenant: 'acme',
    });
    expect(created.ok).toBe(true);
    const sent = await runtime.send('acme', 'my booking');
    expect(sent.ok).toBe(true);

    const filled = family!.prompt
      .replace(/⟨customer:[^⟩]*⟩/u, 'Acme Corp')
      .replace(/⟨tenant:[^⟩]*⟩/u, 'acme');
    expect(provider.requests[0]!.systemPrompt).toBe(filled);
  });

  it('frames the family under a box naming who fills it', () => {
    const program = programAsLoaded(programOf(SOURCE));
    const framed = generatePrompt(
      personaIn(program, 'Concierge'),
      collectGenerationContext(program)
    );
    const [family] = generatePromptInstances(
      personaIn(program, 'Concierge'),
      collectGenerationContext(program)
    );
    expect(framed).toBe(framedPromptInstance(family!));
    expect(framed.endsWith(`\n\n${family!.prompt}`)).toBe(true);
  });
});

describe('T4 — the journalled digest is checkable from the source alone', () => {
  const params = TARGETED_CASES.filter((c) => c.args !== undefined);

  it.each(params.map((c) => [c.id, c] as const))('%s', async (_id, c) => {
    const provider = new ScriptedProvider({
      script: { '*': [{ content: 'ok' }] },
    });
    const runtime = createRuntime();
    runtime.setDefaultProvider(provider);
    const events: RuntimeEvent[] = [];
    runtime.on((event) => {
      events.push(event);
    });
    runtime.load(programOf(c.source));
    expect(runtime.activate(c.persona).ok).toBe(true);
    const sent = await runtime.send(c.persona, 'hello', {}, { args: c.args });
    expect(sent.ok).toBe(true);

    const selected = events.filter(
      (event) => event.type === 'persona:variant-selected'
    );
    expect(selected).toHaveLength(1);
    const event = selected[0] as Extract<
      RuntimeEvent,
      { type: 'persona:variant-selected' }
    >;
    expect(event.persona).toBe(instanceKeyOf(c));
    // `digestEvidence` hashes the canonical JSON of the string — the quoted
    // text — so this is what an auditor recomputes.
    expect(event.promptDigest).toBe(digestEvidence(compiledInstance(c).prompt));
  });
});

describe('T5 — a fragment the program does not declare fails closed', () => {
  it('names the fragment rather than writing a prompt without its sentences', () => {
    const program = programAsLoaded(
      programOf('persona Agent requires(Hosted) { intent: "answer" }')
    );
    const agent = personaIn(program, 'Agent');
    const context = collectGenerationContext(program);

    expect(() => generatePrompt(agent, context)).toThrow(
      'requires skill "Hosted", which the program does not declare'
    );
  });
});

describe('the second argument is the program, never options', () => {
  it('refuses an options object by name, pointing at the call to make', () => {
    const program = programAsLoaded(programOf('persona A { intent: "a" }'));
    const options = { provider: 'claude' } as unknown as Parameters<
      typeof generatePrompt
    >[1];

    expect(() => generatePrompt(personaIn(program, 'A'), options)).toThrow(
      /second argument is the program.*ADR-045/s
    );
  });
});

describe('D5 — one derivation of each input the prompt reads', () => {
  it('frames the decider a module names, and not its namesake at the top level', () => {
    const context = collectGenerationContext(
      programOf(
        CONVERGENCE_CASES.find((c) => c.id === 'decider-in-module')!.source
      )
    );
    const duty = buildApprovalDutyPrompt();
    expect(
      generatePrompt(context.personas.get('Review::SafetyReviewer')!, context)
    ).toContain(duty);
    expect(
      generatePrompt(context.personas.get('SafetyReviewer')!, context)
    ).not.toContain(duty);
  });

  itByHost(
    'refuses a declared share_knowledge beside share { publish }, in the runtime and the target alike',
    () => {
      // An AST that never went through the analyzer (E_SEMANTIC_083): neither
      // side lets the governed tool and the declared one stand in for each other.
      const source = `capability share_knowledge {
  input { topic: String, content: String }
  output { id: String }
}
persona P {
  intent: "publish"
  capabilities: [share_knowledge]
  share { publish: [release] }
}
`;
      const message =
        'declares a capability named "share_knowledge", the governed tool share { publish } offers';
      const parsed = programOf(source);
      const context = collectGenerationContext(parsed);
      expect(() => generatePrompt(context.personas.get('P')!, context)).toThrow(
        message
      );

      const runtime = createRuntime({
        capabilities: new Map([['share_knowledge', async () => ({ id: 'x' })]]),
        knowledgeStore: {
          put: async () => undefined,
          get: async () => null,
          list: async () => [],
          remove: async () => false,
        },
      });
      expect(() => runtime.load(parsed, hostVouched())).toThrow(message);
    }
  );
});
