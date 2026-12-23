/**
 * The conditions the Security Analyst set on ADR-066's implementation:
 *
 * 1. a retrieval source is offered to the model only when the persona grants
 *    it — a `fn` written in the persona does (ADR-026 D3), with its bound
 *    field withheld from the schema; a file-level source never is;
 * 2. `approval { }` may gate a retrieval-only source, and gates it before the
 *    handler runs; E_SEMANTIC_095 still refuses a capability that is neither
 *    granted nor a retrieval source, judged on the effective persona.
 */

import { compile } from '../../src';
import type { GenerationRequest } from '../../src/runtime/providers';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { createRuntime } from '../../src/runtime';
import type { CapabilityHandler } from '../../src/runtime/capabilities';
import type * as AST from '../../src/ast';
import { parseAnalysed } from '../helpers/analysed';

async function explain(runtime: ReturnType<typeof createRuntime>) {
  const { parseCommand } = await import('../../src/commands');
  const command = parseCommand('/persona explain Support');
  if (!command.ok) throw new Error('command');
  return JSON.stringify(await runtime.execute(command.value));
}

const PASSAGES = async () => ({ passages: [{ text: 'Two years.' }] });

function programOf(text: string): AST.Program {
  const parsed = parseAnalysed(text);
  if (!parsed.ok) throw new Error('parse failed');
  expect(parsed.value.errors).toEqual([]);
  return parsed.value.program;
}

/** Loads `text`, sends one message, returns what the provider received. */
async function sendOnce(
  text: string,
  handlers: Record<string, CapabilityHandler>,
  runtimeExtra: Record<string, unknown> = {}
) {
  const provider = new ScriptedProvider({
    script: { Support: [{ content: 'answer' }] },
  });
  const seen: GenerationRequest[] = [];
  const original = provider.generateResponse.bind(provider);
  provider.generateResponse = async (request: GenerationRequest) => {
    seen.push(request);
    return original(request);
  };
  const handled: unknown[] = [];
  const runtime = createRuntime({
    capabilities: new Map(
      Object.entries(handlers).map(([key, handler]) => [
        key,
        (async (args, context) => {
          handled.push(args);
          return handler(args, context);
        }) as CapabilityHandler,
      ])
    ),
    ...runtimeExtra,
  });
  runtime.setDefaultProvider(provider);
  runtime.load(programOf(text));
  runtime.activate('Support');
  const sent = await runtime.send('Support', 'how long is the warranty?');
  return { sent, seen, handled, runtime };
}

describe('1 — which retrieval sources the model is offered', () => {
  it('never offers a file-level source', async () => {
    const { sent, seen, runtime } = await sendOnce(
      `capability searchDocs {
  input { query: String, limit: Int }
  output { passages: Array<{ text: String, source?: String }> }
}
persona Support { intent: "answer"  retrieval { source: searchDocs } }`,
      { searchDocs: PASSAGES }
    );
    expect(sent.ok).toBe(true);
    expect((seen[0]!.tools ?? []).map((tool) => tool.name)).not.toContain(
      'searchDocs'
    );
    expect(await explain(runtime)).toContain('not offered to the model');
  });

  it('offers a source written as a fn in the persona, its bound field withheld', async () => {
    const { sent, seen, handled, runtime } = await sendOnce(
      `enum Tenant { Acme = "acme", Globex = "globex" }
persona Support {
  param customer: Tenant = Tenant.Acme
  intent: "answer"
  fn searchDocs(query: String, limit: Int, tenant: Tenant = customer) -> {
    passages: Array<{ text: String, source?: String }>
  }
  retrieval { source: searchDocs }
}`,
      { searchDocs: PASSAGES }
    );
    expect(sent.ok).toBe(true);
    const tool = (seen[0]!.tools ?? []).find((t) => t.name === 'searchDocs');
    expect(tool).toBeDefined();
    const schema = JSON.stringify(tool);
    expect(schema).toContain('query');
    expect(schema).not.toContain('tenant');
    // The runtime filled the bound field itself, with the member's name (ADR-043 A1 M1).
    expect(handled[0]).toMatchObject({ tenant: 'Acme', limit: 5 });
    // explain says so (Security Analyst condition 1a).
    expect(await explain(runtime)).toContain(
      'grounded AND offered to the model'
    );
  });
});

describe('2 — approval over a retrieval source', () => {
  const SOURCE = `capability searchDocs {
  input { query: String, limit: Int }
  output { passages: Array<{ text: String, source?: String }> }
}`;

  it('gates a retrieval-only source before its handler: refused, no model call', async () => {
    const { sent, seen, handled } = await sendOnce(
      `${SOURCE}
persona Support {
  intent: "answer"
  retrieval { source: searchDocs }
  approval { default within 15m role("support-lead") capability searchDocs }
}`,
      { searchDocs: PASSAGES },
      {
        approvals: {
          decide: async () => ({
            verdict: 'refused',
            decider: 'human',
            role: 'support-lead',
            approver: 'a'.repeat(64),
            attestation: 'host',
          }),
        },
      }
    );
    expect(sent.ok).toBe(false);
    expect(handled).toEqual([]);
    expect(seen).toEqual([]);
  });

  it('still refuses approval over a capability neither granted nor retrieved (E_SEMANTIC_095)', () => {
    const compiled = compile(`${SOURCE}
capability other {
  input { x: String }
  output { y: String }
}
persona Support {
  intent: "answer"
  retrieval { source: searchDocs }
  approval { default within 15m role("lead") capability other }
}`);
    expect(compiled.ok).toBe(false);
    if (!compiled.ok) {
      expect(compiled.error.map((e) => e.code)).toEqual(['E_SEMANTIC_095']);
    }
  });

  it('judges it on the effective persona: a child that replaces the retrieval', () => {
    const compiled = compile(`${SOURCE}
capability otherDocs {
  input { query: String, limit: Int }
  output { passages: Array<{ text: String, source?: String }> }
}
persona Base {
  intent: "answer"
  retrieval { source: searchDocs }
}
persona Child extends Base {
  intent: "answer"
  retrieval { source: otherDocs }
  approval { default within 15m role("lead") capability searchDocs }
}`);
    expect(compiled.ok).toBe(false);
    if (!compiled.ok) {
      expect(compiled.error.map((e) => e.code)).toEqual(['E_SEMANTIC_095']);
    }
  });
});
