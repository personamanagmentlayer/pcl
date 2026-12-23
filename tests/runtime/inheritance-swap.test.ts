/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL Runtime — a parent swap, and what it owes its descendants
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A child resolves `extends` when it is built and holds no reference to its
 * parent afterwards (ADR-010 D7). So a parent swapped under a built child left
 * the child serving the previous declaration: ADR-008 D4 rebuilt *teams* for
 * exactly this reason, and inheritance was never added to it.
 *
 * Two things are asserted here, and nothing else:
 *
 *   1. a descendant serves what the new parent declaration says, through the
 *      state-preserving path a swap already used — memory is not the file's;
 *   2. the obligation of ADR-010 D2 — a child binds every contract name its
 *      parent binds — holds **at swap time**. A parent that gains a contract
 *      while its child does not bind it is refused, and refused before
 *      anything is installed: a child of a governed persona running ungoverned
 *      is the one outcome inheritance may never produce, and a hot swap is not
 *      an exception to it.
 *
 * Every assertion reads the instance the runtime serves after the call, never
 * the declaration it was handed.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import {
  createRuntime,
  VerifierRegistry,
  type Runtime,
  type Verifier,
} from '../../src/runtime';
import { WorkflowConfigurationError } from '../../src/runtime/workflow/errors';
import { BY_HOST, parseAnalysed } from '../helpers/analysed';

function verifier(id: string): Verifier {
  return {
    id,
    run: () => Promise.resolve({ status: 'pass' as const, summary: 'ok' }),
  };
}

function program(source: string): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

function runtimeOf(source: string, verifiers: readonly string[] = []): Runtime {
  const runtime = createRuntime({
    verifiers: new VerifierRegistry(verifiers.map(verifier)),
  });
  runtime.setDefaultProvider(new ScriptedProvider({ script: {} }));
  runtime.load(program(source));
  return runtime;
}

function declarationOf(source: string, name: string): AST.PersonaDeclaration {
  const found = program(source).statements.find(
    (statement) =>
      statement.kind === 'PersonaDeclaration' &&
      (statement as AST.PersonaDeclaration).id.name === name
  );
  if (!found) throw new Error(`no persona ${name} in that source`);
  return found as AST.PersonaDeclaration;
}

function toneOf(runtime: Runtime, persona: string): string | undefined {
  return runtime.getPersona(persona)?.getState().config.tone;
}

function contractsOf(runtime: Runtime, persona: string): readonly string[] {
  return (runtime.getPersona(persona)?.getState().config.verify ?? []).map(
    (binding) => binding.name
  );
}

const PAIR = `persona Base { intent: "base" tone: formal }
persona Child extends Base { intent: "child" }`;

const CASUAL_BASE = 'persona Base { intent: "base" tone: casual }';

describe('a parent swap reaches its descendants', () => {
  it('gives the child the new parent value', () => {
    const runtime = runtimeOf(PAIR);
    expect(toneOf(runtime, 'Child')).toBe('formal');

    const swap = runtime.replacePersona(declarationOf(CASUAL_BASE, 'Base'));

    expect(swap.ok).toBe(true);
    expect(toneOf(runtime, 'Child')).toBe('casual');
  });

  it('names the descendants it rebuilt', () => {
    const runtime = runtimeOf(PAIR);

    const swap = runtime.replacePersona(declarationOf(CASUAL_BASE, 'Base'));

    if (!swap.ok) throw new Error('the swap was expected to succeed');
    expect(swap.value.children).toEqual(['Child']);
  });

  it('rebuilds a grandchild too', () => {
    const runtime = runtimeOf(
      `${PAIR}\npersona Grandchild extends Child { intent: "grandchild" }`
    );

    const swap = runtime.replacePersona(declarationOf(CASUAL_BASE, 'Base'));

    if (!swap.ok) throw new Error('the swap was expected to succeed');
    expect([...swap.value.children].sort()).toEqual(['Child', 'Grandchild']);
    expect(toneOf(runtime, 'Grandchild')).toBe('casual');
  });

  it('rebuilds the spawned copies, of the child and of the parent', () => {
    const runtime = runtimeOf(PAIR);
    expect(runtime.spawn('Child', 2).ok).toBe(true);
    expect(runtime.spawn('Base', 2).ok).toBe(true);

    const swap = runtime.replacePersona(declarationOf(CASUAL_BASE, 'Base'));

    if (!swap.ok) throw new Error('the swap was expected to succeed');
    expect([...swap.value.children].sort()).toEqual([
      'Base#2',
      'Child',
      'Child#2',
    ]);
    // A copy answers to `Child#2` and is the same declaration: it cannot go on
    // serving a parent value the file no longer says.
    expect(toneOf(runtime, 'Child#2')).toBe('casual');
    expect(toneOf(runtime, 'Base#2')).toBe('casual');
  });

  it('emits one event, carrying the rebuilt descendants', () => {
    const runtime = runtimeOf(PAIR);
    const swapped: { persona: string; children: readonly string[] }[] = [];
    runtime.on((event) => {
      if (event.type === 'persona:swapped') {
        swapped.push({ persona: event.persona, children: event.children });
      }
    });

    runtime.replacePersona(declarationOf(CASUAL_BASE, 'Base'));

    // One event for the declaration that changed, naming what it dragged with
    // it — not one `persona:swapped` per child, whose file nobody edited.
    expect(swapped).toEqual([{ persona: 'Base', children: ['Child'] }]);
  });

  it('keeps what the file does not own: the child keeps its memory', () => {
    const runtime = runtimeOf(PAIR);
    runtime.getPersona('Child')?.remember('fact', 'kept');

    const swap = runtime.replacePersona(declarationOf(CASUAL_BASE, 'Base'));

    expect(swap.ok).toBe(true);
    expect(runtime.getPersona('Child')?.recall('fact')).toBe('kept');
    expect(toneOf(runtime, 'Child')).toBe('casual');
  });

  it('lets a child rebuilt afterwards resolve the new parent', () => {
    // The source index is what `extends` resolves through. Left at the previous
    // declaration, a child rebuilt later inherited from the parent the swap had
    // already replaced — and no call could repair it.
    const runtime = runtimeOf(PAIR);
    runtime.replacePersona(declarationOf(CASUAL_BASE, 'Base'));

    // Taken from a file the analysis accepted: its own `Base` beside it
    // (ADR-080 D2). The swap resolves `extends` against the runtime's.
    const again = runtime.replacePersona(
      declarationOf(
        `${CASUAL_BASE}\npersona Child extends Base { intent: "revised" }`,
        'Child'
      )
    );

    expect(again.ok).toBe(true);
    expect(toneOf(runtime, 'Child')).toBe('casual');
    expect(runtime.getPersona('Child')?.getState().config.intent).toBe(
      'revised'
    );
  });

  it('leaves a persona that is not a descendant alone', () => {
    const runtime = runtimeOf(
      `${PAIR}\npersona Unrelated { intent: "unrelated" tone: formal }`
    );

    const swap = runtime.replacePersona(declarationOf(CASUAL_BASE, 'Base'));

    if (!swap.ok) throw new Error('the swap was expected to succeed');
    expect(swap.value.children).toEqual(['Child']);
    expect(toneOf(runtime, 'Unrelated')).toBe('formal');
  });
});

describe('a swap cannot leave a child of a governed persona ungoverned', () => {
  const UNGOVERNED = `persona Base { intent: "base" }
persona Child extends Base { intent: "child" }`;

  const GOVERNED_BASE = () =>
    declarationOf(
      'persona Base { intent: "base" verify { secrets: "output.no-secrets" } }',
      'Base'
    );

  it('refuses the swap, naming E_SEMANTIC_033', () => {
    const runtime = runtimeOf(UNGOVERNED, ['output.no-secrets']);

    const swap = runtime.replacePersona(GOVERNED_BASE());

    if (swap.ok) throw new Error('the swap was expected to fail');
    expect(swap.error).toBeInstanceOf(WorkflowConfigurationError);
    expect(swap.error.message).toContain('E_SEMANTIC_033');
    expect(swap.error.message).toContain('Child');
  });

  it('changes nothing, the parent included', () => {
    const runtime = runtimeOf(UNGOVERNED, ['output.no-secrets']);

    runtime.replacePersona(GOVERNED_BASE());

    // Installing the parent and failing on the child would leave a runtime no
    // file describes (ADR-008 D5).
    expect(contractsOf(runtime, 'Base')).toEqual([]);
    expect(contractsOf(runtime, 'Child')).toEqual([]);
  });

  it('is reported by canReplacePersona, which touches nothing', () => {
    const runtime = runtimeOf(UNGOVERNED, ['output.no-secrets']);

    const check = runtime.canReplacePersona(GOVERNED_BASE());

    if (check.ok) throw new Error('the dry run was expected to fail');
    expect(check.error.message).toContain('E_SEMANTIC_033');
    expect(contractsOf(runtime, 'Base')).toEqual([]);
    // The dry run leaves no trace in the source index either: an unrelated swap
    // right after it still resolves the parent it should.
    const after = runtime.replacePersona(
      declarationOf('persona Base { intent: "revised" tone: casual }', 'Base')
    );
    expect(after.ok).toBe(true);
    expect(toneOf(runtime, 'Child')).toBe('casual');
  });

  it('accepts the swap when the child already binds the contract', () => {
    const runtime = runtimeOf(
      `persona Base { intent: "base" }
persona Child extends Base { intent: "child" verify { secrets: "output.no-secrets" } }`,
      ['output.no-secrets']
    );

    const swap = runtime.replacePersona(GOVERNED_BASE());

    expect(swap.ok).toBe(true);
    expect(contractsOf(runtime, 'Child')).toEqual(['secrets']);
  });

  it('accepts a program where parent and child adopt the contract together', () => {
    // Descendants are prepared against what the *program* says, not against
    // whichever declaration happens to be loaded: a file that governs both at
    // once is the common way to adopt a contract, and it must load.
    const runtime = runtimeOf(UNGOVERNED, ['output.no-secrets']);

    expect(() =>
      runtime.load(
        program(
          `persona Base { intent: "base" verify { secrets: "output.no-secrets" } }
persona Child extends Base { intent: "child" verify { secrets: "output.no-secrets" } }`
        )
      )
    ).not.toThrow();
    expect(contractsOf(runtime, 'Child')).toEqual(['secrets']);
  });
});

describe('reset() drops the source index', () => {
  it('stops a later persona inheriting from an unloaded program', () => {
    const runtime = runtimeOf('persona Base { intent: "base" tone: formal }');
    runtime.reset();

    // `Base` is gone, so this is E_SEMANTIC_031 — not a silent inheritance from
    // a program the runtime no longer holds. The child is a file the analysis
    // refuses on its own; loaded as the host's word (ADR-080 D3), the runtime
    // refuses it by its own resolution.
    expect(() =>
      runtime.load(
        program('persona Child extends Base { intent: "child" }'),
        BY_HOST
      )
    ).toThrow(/E_SEMANTIC_031/);
  });
});
