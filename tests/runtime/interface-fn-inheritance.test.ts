/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — an inherited capability, through the runtime (ADR-040)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The line this file exists for: an override **replaces** what it redefines.
 * The runtime used to union inherited `capabilities:` lists first-wins, so a
 * child that redefined `search` had its own entry skipped and ran the parent's
 * code under its name. Every test below counts which handler actually ran.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  contentsOf,
  createAuditLog,
  parseEntry,
  verifyAuditLog,
} from '../../src/audit';
import {
  createRuntime,
  type Message,
  type RuntimeEvent,
} from '../../src/runtime';
import type { CapabilityHandler } from '../../src/runtime/capabilities';
import {
  ScriptedProvider,
  type Script,
} from '../../src/eval/scripted-provider';
import { MemorySink } from '../audit/helpers';
import type * as AST from '../../src/ast';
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

function programOf(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

const SEARCHABLE = `interface Searchable {
  fn search(q: String) -> { hits: Array<String> }
}`;

const PROGRAM = `${SEARCHABLE}
persona Librarian implements Searchable { intent: "lend" }
persona Archivist implements Searchable {
  intent: "keep"
  fn search(q: String) -> { hits: Array<String> }
}`;

const SEARCH_ONCE = (persona: string): Script => ({
  [persona]: [
    { toolCalls: [{ name: 'search', arguments: { q: 'x' } }] },
    { content: 'done' },
  ],
});

function build(options: {
  readonly source: string;
  readonly script: Script;
  readonly handlers: Readonly<Record<string, CapabilityHandler>>;
  readonly audit?: boolean;
}) {
  const sink = new MemorySink();
  const provider = new ScriptedProvider({ script: options.script });
  const events: RuntimeEvent[] = [];
  const runtime = createRuntime({
    capabilities: new Map(Object.entries(options.handlers)),
    ...(options.audit
      ? { audit: createAuditLog({ sink, level: 'standard' }) }
      : {}),
  });
  runtime.setDefaultProvider(provider);
  runtime.on((event) => {
    events.push(event);
  });
  runtime.load(programOf(options.source), hostVouched());
  return { runtime, provider, events, sink };
}

/** Handlers that record which implementation ran. */
function recording() {
  const ran: string[] = [];
  const handler =
    (key: string): CapabilityHandler =>
    async () => {
      ran.push(key);
      return { hits: [key] };
    };
  return {
    ran,
    handlers: {
      'Searchable::search': handler('Searchable::search'),
      'Archivist::search': handler('Archivist::search'),
    },
  };
}

describe('an implementer is offered the interface fn and runs its handler (T1)', () => {
  it('dispatches `search` to Searchable::search, journals the key, and validates the interface shape', async () => {
    const { ran, handlers } = recording();
    const h = build({
      source: PROGRAM,
      script: SEARCH_ONCE('Librarian'),
      handlers,
      audit: true,
    });

    await h.runtime.getPersona('Librarian')!.process(message('find'));

    expect(h.provider.requests[0]!.tools).toEqual(['search']);
    expect(ran).toEqual(['Searchable::search']);

    const event = h.events.find(
      (e): e is Extract<RuntimeEvent, { type: 'persona:capability' }> =>
        e.type === 'persona:capability'
    )!;
    expect(event).toMatchObject({
      capability: 'search',
      implementation: 'Searchable::search',
      outcome: 'served',
    });

    const journal = h.sink
      .segments()
      .flatMap((segment) =>
        h.sink.read(segment).map((line) => parseEntry(line)!)
      );
    const intent = journal.find(
      (entry) => entry.kind === 'intent' && entry.type === 'capability'
    )!;
    expect(intent.data).toMatchObject({
      capability: 'search',
      implementation: 'Searchable::search',
    });
    expect(verifyAuditLog(contentsOf(h.sink), []).ok).toBe(true);

    expect(
      h.runtime.getPersona('Librarian')!.describeCapabilities().implementations
    ).toEqual([
      {
        tool: 'search',
        key: 'Searchable::search',
        from: { kind: 'interface', name: 'Searchable' },
        replaces: [],
      },
    ]);
  });

  it('refuses arguments outside the interface shape', async () => {
    const { ran, handlers } = recording();
    const h = build({
      source: PROGRAM,
      script: {
        Librarian: [
          { toolCalls: [{ name: 'search', arguments: { query: 'x' } }] },
          { content: 'done' },
        ],
      },
      handlers,
    });
    await h.runtime.getPersona('Librarian')!.process(message('find'));
    expect(ran).toEqual([]);
    expect(h.events.find((e) => e.type === 'persona:capability')).toMatchObject(
      { outcome: 'invalid-arguments' }
    );
  });

  it('refuses to load an implementer whose interface handler is not registered', () => {
    expect(() =>
      build({
        source: `${SEARCHABLE}\npersona Librarian implements Searchable { intent: "x" }`,
        script: {},
        handlers: {},
      })
    ).toThrow(
      /"Searchable::search", for which the host has registered no handler/
    );
  });
});

describe('an override replaces what it redefines (T3)', () => {
  /**
   * The mutation proof for this block is recorded in ADR-040: restoring the
   * first-wins union in `resolvePersonaCapabilities` makes Archivist run
   * Searchable::search, and this test fails.
   */
  it('runs Archivist::search for Archivist — never Searchable::search', async () => {
    const { ran, handlers } = recording();
    const h = build({
      source: PROGRAM,
      script: SEARCH_ONCE('Archivist'),
      handlers,
    });

    await h.runtime.getPersona('Archivist')!.process(message('find'));

    expect(ran).toEqual(['Archivist::search']);
    expect(h.events.find((e) => e.type === 'persona:capability')).toMatchObject(
      { implementation: 'Archivist::search' }
    );
  });

  it('keeps Searchable::search for an implementer that does not redefine it', async () => {
    const { ran, handlers } = recording();
    const h = build({
      source: PROGRAM,
      script: SEARCH_ONCE('Librarian'),
      handlers,
    });
    await h.runtime.getPersona('Librarian')!.process(message('find'));
    expect(ran).toEqual(['Searchable::search']);
  });

  it("runs a child redefinition through `extends` instead of the parent's", async () => {
    const ran: string[] = [];
    const h = build({
      source: `persona P { intent: "p" fn search(q: String) -> { hits: Array<String> } }
persona C extends P { intent: "c" fn search(q: String) -> { hits: Array<String> } }`,
      script: SEARCH_ONCE('C'),
      handlers: {
        search: async () => (ran.push('search'), { hits: [] }),
        'C::search': async () => (ran.push('C::search'), { hits: [] }),
      },
    });
    await h.runtime.getPersona('C')!.process(message('find'));
    expect(ran).toEqual(['C::search']);
  });
});

describe('a program the analyzer would refuse fails closed at load', () => {
  itByHost('refuses a conflict at load (E_SEMANTIC_129)', () => {
    expect(() =>
      build({
        source: `${SEARCHABLE}
interface Indexable { fn search(q: String) -> { hits: Array<String> } }
persona A implements Searchable, Indexable { intent: "x" }`,
        script: {},
        handlers: {
          'Searchable::search': async () => ({ hits: [] }),
          'Indexable::search': async () => ({ hits: [] }),
        },
      })
    ).toThrow(/E_SEMANTIC_129/);
  });

  itByHost(
    'refuses a redefinition that changes the shape at load (E_SEMANTIC_130)',
    () => {
      expect(() =>
        build({
          source: `${SEARCHABLE}
persona A implements Searchable { intent: "x" fn search(path: String) -> { found: Bool } }`,
          script: {},
          handlers: {
            'Searchable::search': async () => ({ hits: [] }),
            'A::search': async () => ({ found: true }),
          },
        })
      ).toThrow(/E_SEMANTIC_130/);
    }
  );

  itByHost('refuses an implements naming no interface at load', () => {
    expect(() =>
      build({
        source: 'persona A implements Nope { intent: "x" }',
        script: {},
        handlers: {},
      })
    ).toThrow(/E_SEMANTIC_036/);
  });

  it('refuses an interface member form at load (E_SEMANTIC_131)', () => {
    expect(() =>
      build({
        source:
          'interface I { readonly tone: String }\npersona A implements I { intent: "x" tone: "calm" }',
        script: {},
        handlers: {},
      })
    ).toThrow(/E_SEMANTIC_131/);
  });
});

describe('the tool policy, by tool name (T13)', () => {
  itByHost(
    'never offers nor invokes an inherited capability the denylist names',
    async () => {
      const { ran, handlers } = recording();
      const h = build({
        source: `${SEARCHABLE}
persona Librarian implements Searchable { intent: "x" tools: { denylist: [{ id: "search" }] } }`,
        script: SEARCH_ONCE('Librarian'),
        handlers,
      });
      await h.runtime.getPersona('Librarian')!.process(message('find'));
      expect(h.provider.requests[0]!.tools).toEqual([]);
      expect(ran).toEqual([]);
    }
  );
});

describe('swaps reach what an override or an interface changes (T20)', () => {
  it('swaps the handler when a redefinition is removed, and back when it is added', async () => {
    const { ran, handlers } = recording();
    const h = build({
      source: PROGRAM,
      script: {
        Archivist: [
          { toolCalls: [{ name: 'search', arguments: { q: 'a' } }] },
          { content: '1' },
          { toolCalls: [{ name: 'search', arguments: { q: 'b' } }] },
          { content: '2' },
          { toolCalls: [{ name: 'search', arguments: { q: 'c' } }] },
          { content: '3' },
        ],
      },
      handlers,
    });

    await h.runtime.getPersona('Archivist')!.process(message('1'));
    h.runtime.load(
      programOf(
        `${SEARCHABLE}\npersona Archivist implements Searchable { intent: "keep" }`
      )
    );
    await h.runtime.getPersona('Archivist')!.process(message('2'));
    h.runtime.load(programOf(PROGRAM));
    await h.runtime.getPersona('Archivist')!.process(message('3'));

    expect(ran).toEqual([
      'Archivist::search',
      'Searchable::search',
      'Archivist::search',
    ]);
  });

  it('rebuilds an implementer the program does not re-declare when its interface changes', async () => {
    const { handlers } = recording();
    const h = build({
      source: `${SEARCHABLE}
interface Fetching { fn fetch(id: String) -> { body: String } }
persona Librarian implements Searchable, Fetching { intent: "lend" }`,
      script: {},
      handlers: { ...handlers, 'Fetching::fetch': async () => ({ body: '' }) },
    });
    expect(
      h.runtime.getPersona('Librarian')!.describeCapabilities().declared
    ).toEqual(['search', 'fetch']);

    // Only the interface is re-declared: it no longer provides `fetch`.
    h.runtime.load(programOf('interface Fetching { }'));

    expect(
      h.runtime.getPersona('Librarian')!.describeCapabilities().declared
    ).toEqual(['search']);
  });

  it('swaps an interface and its implementers as one batch, or not at all', () => {
    const { handlers } = recording();
    const h = build({
      source: `${SEARCHABLE}
persona Librarian implements Searchable { intent: "lend" lock: "sealed" }`,
      script: {},
      handlers,
    });
    const before = h.runtime.getInterface('Searchable')!.declaration;

    const changed = programOf('interface Searchable { tone: String? }')
      .statements[0] as AST.InterfaceDeclaration;
    const result = h.runtime.replacePersonas([], '', [
      { declaration: changed, capabilities: [] },
    ]);

    // The locked implementer refuses the rebuild, so the interface is not
    // installed either (ADR-008 D5, ADR-010 A1).
    expect(result.ok).toBe(false);
    expect(h.runtime.getInterface('Searchable')!.declaration).toBe(before);
    expect(
      h.runtime.getPersona('Librarian')!.describeCapabilities().declared
    ).toEqual(['search']);
  });
});

describe('the optional `override` marker at run time (ADR-040 addendum)', () => {
  it('runs Archivist::search for a marked override, as for an unmarked one', async () => {
    const { ran, handlers } = recording();
    const source = PROGRAM.replace(
      '  intent: "keep"\n  fn search(',
      '  intent: "keep"\n  override fn search('
    );
    expect(source).toContain('override fn search');
    const h = build({ source, script: SEARCH_ONCE('Archivist'), handlers });

    await h.runtime.getPersona('Archivist')!.process(message('find'));

    expect(ran).toEqual(['Archivist::search']);
    expect(h.events.find((e) => e.type === 'persona:capability')).toMatchObject(
      { implementation: 'Archivist::search' }
    );
  });

  itByHost(
    'refuses at load an override that redefines nothing (E_SEMANTIC_133), unanalyzed',
    () => {
      expect(() =>
        build({
          source: `${SEARCHABLE}
persona A implements Searchable { intent: "x" override fn serch(q: String) -> { hits: Array<String> } }`,
          script: {},
          handlers: {
            'Searchable::search': async () => ({ hits: [] }),
            serch: async () => ({ hits: [] }),
          },
        })
      ).toThrow(/"serch" \(override-without-inherited\).*133/);
    }
  );
});
