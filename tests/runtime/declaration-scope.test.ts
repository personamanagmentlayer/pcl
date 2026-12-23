/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the runtime resolves names by the one scope rule (ADR-041 D4)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The runtime tried `[ns::n, n]` and nothing else: `module A { persona Base …
 * module B { persona X extends Base } }` passed `pcl check` and failed at load
 * with E_SEMANTIC_031 (measured 2026-12-07). It now asks the resolver the
 * analyzer asks, so what checks loads, and a path an AST built by hand carries
 * to a member its module does not export fails the load with the analyzer's
 * code.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { createRuntime } from '../../src/runtime';
import { analyze } from '../../src/semantic';
import { parseAnalysed, itByHost, hostVouched } from '../helpers/analysed';

function programOf(source: string, analysed = true): AST.Program {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  if (analysed) {
    const analysis = analyze(parsed.value.program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    expect(analysis.value.errors.map((e) => `${e.code} ${e.message}`)).toEqual(
      []
    );
  }
  return parsed.value.program;
}

function loaded(source: string, analysed = true) {
  const runtime = createRuntime();
  runtime.load(programOf(source, analysed));
  return runtime;
}

function membersOf(runtime: ReturnType<typeof createRuntime>, team: string) {
  return runtime
    .getTeam(team)!
    .getState()
    .members.map((member) => member.name);
}

describe('scenario 14 — the analyzer’s programs load, members by canonical key', () => {
  it('a team names an exported member by path', () => {
    const runtime = loaded(`
module Review { export persona Critic { intent: "c" } }
team T { members: [Review::Critic] }`);
    expect(membersOf(runtime, 'T')).toEqual(['Review::Critic']);
  });

  it('a nested path', () => {
    const runtime = loaded(`
module A { export module B { export persona X { intent: "x" } } }
team T { members: [A::B::X] }`);
    expect(membersOf(runtime, 'T')).toEqual(['A::B::X']);
  });

  it('a sibling module', () => {
    const runtime = loaded(`
module A { export persona X { intent: "x" } }
module B { team T { members: [A::X] } }`);
    expect(membersOf(runtime, 'B::T')).toEqual(['A::X']);
  });

  it('an inner declaration shadows an outer one (scenario 8)', () => {
    const runtime = loaded(`
persona Critic { intent: "top" }
module Review {
  persona Critic { intent: "inner" }
  team T { members: [Critic, Top] }
}
persona Top { intent: "t" }`);
    expect(membersOf(runtime, 'Review::T')).toEqual(['Review::Critic', 'Top']);
  });
});

describe('scenario 15 — a parent in an enclosing module', () => {
  it('loads, and A::B::X inherits from A::Base', () => {
    // Before ADR-041: E_SEMANTIC_031 at load, for a program `pcl check` passed.
    const runtime = loaded(`
module A {
  persona Base { intent: "b" tone: formal }
  module B { persona X extends Base { intent: "x" } }
}`);
    const state = runtime.getPersona('A::B::X')!.getState() as unknown as {
      config: { tone?: string };
    };
    expect(state.config.tone).toBe('formal');
  });
});

describe('scenario 16 — a path to a member that is not exported fails the load', () => {
  itByHost('with the analyzer’s code, for an AST nobody analysed', () => {
    const program = programOf(
      `module Review { persona Critic { intent: "c" } }
team T { members: [Review::Critic] }`,
      false
    );
    expect(() => createRuntime().load(program, hostVouched())).toThrow(
      /E_SEMANTIC_137/
    );
    expect(() => createRuntime().load(program, hostVouched())).toThrow(
      /'Critic' is declared in module Review but not exported/
    );
  });

  itByHost('as does a path through a persona', () => {
    const program = programOf(
      `persona Critic { intent: "c" }
persona P extends Critic::X { intent: "p" }`,
      false
    );
    expect(() => createRuntime().load(program, hostVouched())).toThrow(
      /E_SEMANTIC_137/
    );
  });

  itByHost('and a module declared twice (E_SEMANTIC_104)', () => {
    const program = programOf(
      `module A { persona X { intent: "x" } }
module A { persona Y { intent: "y" } }`,
      false
    );
    expect(() => createRuntime().load(program, hostVouched())).toThrow(
      /E_SEMANTIC_104/
    );
  });
});

describe('scenario 17 — declaration order decides nothing', () => {
  it('a team above the module of its member, a module team above Top', () => {
    const runtime = loaded(`
team Board { members: [Review::Critic] }
module Review {
  export persona Critic { intent: "c" }
  team Panel { members: [Critic, Top] }
}
persona Top { intent: "t" }`);
    expect(membersOf(runtime, 'Board')).toEqual(['Review::Critic']);
    expect(membersOf(runtime, 'Review::Panel')).toEqual([
      'Review::Critic',
      'Top',
    ]);
  });
});

describe('a workflow declared in a module runs its own module’s members', () => {
  it('a bare step inside Review runs Review::Critic, not the top-level Critic', async () => {
    const runtime = loaded(`
persona Critic { intent: "top" }
module Review {
  persona Critic { intent: "inner" }
  workflow W { steps: Critic }
}`);
    const seen: string[] = [];
    runtime.on((event) => {
      if (event.type === 'persona:message') {
        seen.push((event as { persona: { name: string } }).persona.name);
      }
    });
    runtime.setDefaultProvider(
      new ScriptedProvider({ script: { '*': [{ content: 'ok' }] } })
    );
    const result = await runtime.runWorkflow('Review::W', 'go');
    expect(result.ok).toBe(true);
    const run = (
      runtime as unknown as {
        executableWorkflows: Map<string, AST.WorkflowDeclaration>;
      }
    ).executableWorkflows.get('Review::W')!;
    const steps = run.body.members.find(
      (member) => member.kind === 'WorkflowStepsDeclaration'
    ) as AST.WorkflowStepsDeclaration;
    expect(steps.steps).toMatchObject({
      kind: 'WorkflowPersonaRef',
      ref: { ref: { type: 'id', id: { name: 'Review::Critic' } } },
    });
  });

  it('the composition A :: B still composes', () => {
    const runtime = loaded(`
persona A { intent: "a" }
persona B { intent: "b" }
workflow W { steps: A :: B }`);
    const run = (
      runtime as unknown as {
        executableWorkflows: Map<string, AST.WorkflowDeclaration>;
      }
    ).executableWorkflows.get('W')!;
    const steps = run.body.members.find(
      (member) => member.kind === 'WorkflowStepsDeclaration'
    ) as AST.WorkflowStepsDeclaration;
    expect(steps.steps).toMatchObject({
      kind: 'WorkflowComposeExpr',
      workflows: [{ name: 'A' }, { name: 'B' }],
    });
  });
});

describe('a router and a weighted member named by path', () => {
  it('route(Review::Desk) dispatches to the key the router names inside its module', () => {
    const runtime = loaded(`
module Review {
  export router Desk { rules: [ { topic: "x", route: Critic } ] fallback: Judge }
  export persona Critic { intent: "c" }
  export persona Judge { intent: "j" }
}
workflow W { request { topic: String } steps: route(Review::Desk) }`);
    const decision = runtime.route('Review::Desk', { topic: 'x' } as never);
    if (!decision.ok) throw decision.error;
    expect(decision.value.target).toBe('Review::Critic');
  });

  it('a weights key resolves like the member it weighs', () => {
    const runtime = loaded(`
module Review { export persona Critic { intent: "c" } }
persona Top { intent: "t" }
team T { members: [Top, Review::Critic] merge: weighted weights { Top: 0.25 Review::Critic: 0.75 } }`);
    const weights = (
      runtime.getTeam('T')!.getState() as unknown as {
        config: { weights?: Map<string, number> };
      }
    ).config.weights;
    expect(weights && [...weights]).toEqual([
      ['Top', 0.25],
      ['Review::Critic', 0.75],
    ]);
  });
});

describe('a host selects any loaded declaration by its key (ADR-041 D2)', () => {
  it('an unexported module capability is still the host’s to read', () => {
    const runtime = loaded(`
module Tools {
  capability lookup { input { q: String } output { hit: String } }
}`);
    expect(runtime.getCapabilityDeclaration('Tools::lookup')).not.toBeNull();
  });
});
