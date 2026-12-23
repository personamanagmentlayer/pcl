/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a `fn`, through the runtime (ADR-026 D2, D3)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * D2 promises **no new runtime**: a `fn` is loaded through the one rewrite and
 * then governed by every mechanism ADR-013 gives a `capability`. Each test here
 * holds one of those mechanisms against the `fn` spelling, so that a consumer
 * that forgot the rewrite would fail here rather than in someone's run.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { createRuntime, type Message } from '../../src/runtime';
import type { CapabilityHandler } from '../../src/runtime/capabilities';
import {
  ScriptedProvider,
  type Script,
} from '../../src/eval/scripted-provider';
import { parseAnalysed, itByHost, hostVouched } from '../helpers/analysed';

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

function build(options: {
  readonly source: string;
  readonly script: Script;
  readonly handlers?: Readonly<Record<string, CapabilityHandler>>;
}) {
  const parsed = parseAnalysed(options.source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);

  const provider = new ScriptedProvider({ script: options.script });
  const runtime = createRuntime({
    capabilities: new Map(Object.entries(options.handlers ?? {})),
  });
  runtime.setDefaultProvider(provider);
  return {
    provider,
    runtime,
    load: () => runtime.load(parsed.value.program, hostVouched()),
  };
}

const SEC = `persona SEC {
  intent: "Find vulnerabilities"
  fn scan(url: String, depth: Int?) -> { findings: Array<String> }
}`;

describe('a persona fn is a capability the persona may invoke', () => {
  it('is offered to the model under its own name, and its handler runs', async () => {
    const seen: unknown[] = [];
    const harness = build({
      source: SEC,
      script: {
        SEC: [
          { toolCalls: [{ name: 'scan', arguments: { url: 'https://x' } }] },
          { content: 'clean' },
        ],
      },
      handlers: {
        scan: async (args, context) => {
          seen.push({ args, persona: context.persona });
          return { findings: [] };
        },
      },
    });
    harness.load();

    const response = await harness.runtime
      .getPersona('SEC')!
      .process(message('audit'));

    expect(harness.provider.requests[0]!.tools).toEqual(['scan']);
    expect(seen).toEqual([{ args: { url: 'https://x' }, persona: 'SEC' }]);
    expect(response.content).toBe('clean');
    expect(harness.runtime.getCapabilityDeclaration('scan')?.spelling).toBe(
      'fn'
    );
  });

  it('validates the arguments against the signature before the handler runs', async () => {
    let called = false;
    const harness = build({
      source: SEC,
      script: {
        SEC: [
          // `depth` is an Int; a string is refused, never coerced.
          {
            toolCalls: [
              { name: 'scan', arguments: { url: 'https://x', depth: 'deep' } },
            ],
          },
          { content: 'corrected' },
        ],
      },
      handlers: {
        scan: async () => {
          called = true;
          return { findings: [] };
        },
      },
    });
    harness.load();

    await harness.runtime.getPersona('SEC')!.process(message('audit'));

    expect(called).toBe(false);
    // The refusal reached the model as the next round's data.
    const block = harness.provider.requests[1]!.capabilityBlocks[0] ?? '';
    expect(block).toContain('REFUSED');
    expect(block).toContain('depth');
  });

  it('validates the result against the return type', async () => {
    const harness = build({
      source: SEC,
      script: {
        SEC: [
          { toolCalls: [{ name: 'scan', arguments: { url: 'https://x' } }] },
          { content: 'after' },
        ],
      },
      handlers: { scan: async () => ({ findings: 'not an array' }) },
    });
    harness.load();

    await harness.runtime.getPersona('SEC')!.process(message('audit'));

    const block = harness.provider.requests[1]!.capabilityBlocks[0] ?? '';
    expect(block).toContain('expected Array&lt;String&gt;');
    // Refused, never repaired: the mis-shaped value does not reach the model.
    expect(block).not.toContain('not an array');
  });

  itByHost(
    'is not offered when the tool policy denies it (ADR-013 D3)',
    async () => {
      const harness = build({
        source: `persona SEC {
  intent: "x"
  tools: { denylist: ["scan"] }
  fn scan(url: String) -> { ok: Bool }
}`,
        script: { SEC: [{ content: 'done' }] },
        handlers: { scan: async () => ({ ok: true }) },
      });
      harness.load();

      await harness.runtime.getPersona('SEC')!.process(message('hello'));

      expect(harness.provider.requests[0]!.tools).toEqual([]);
    }
  );

  it('is inherited by a child, as a capabilities entry is (ADR-010 D3)', async () => {
    const harness = build({
      source: `${SEC}\npersona Junior extends SEC {\n  intent: "Learn"\n}`,
      script: { Junior: [{ content: 'ok' }] },
      handlers: { scan: async () => ({ findings: [] }) },
    });
    harness.load();

    await harness.runtime.getPersona('Junior')!.process(message('hello'));

    expect(harness.provider.requests[0]!.tools).toEqual(['scan']);
  });
});

describe('what is refused at load', () => {
  it('names the project file when no handler is registered for a fn', () => {
    const harness = build({ source: SEC, script: { SEC: [] } });
    expect(() => harness.load()).toThrow(/create capabilities\/scan\.ts/);
  });

  itByHost(
    'refuses a program carrying a fn that is not a signature, whole',
    () => {
      // Reached only by a host that loads without analysing: the runtime must not
      // load the rest and leave a persona granted a capability never declared.
      const harness = build({
        source: `persona P {\n  intent: "x"\n  fn scan(url: String) {\n    return 1\n  }\n}`,
        script: { P: [] },
        handlers: { scan: async () => ({}) },
      });
      expect(() => harness.load()).toThrow(
        /"scan" \(body\), "scan" \(missing-return-type\)/
      );
      expect(harness.runtime.getAllPersonas()).toEqual([]);
    }
  );
});
