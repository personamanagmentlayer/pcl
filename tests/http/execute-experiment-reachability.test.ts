/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — an experiment never hides its arms from the execute route (ADR-067 C9)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The route states what a listed target reaches, and checks that each persona
 * it reaches has a provider (ADR-049 B8, B11). An experiment reached by a
 * `route(E)` step is a declaration the walk must know: unknown to it, the
 * arms behind it would be reached by every execution and named by nobody.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { prepareExecuteRoute } from '../../src/http/routes/execute.js';
import { executeFixture, program } from './helpers/execute.js';

const SOURCE = `
persona Echo { intent: "Answer the question" }
persona ArmA { intent: "Answer one way" }
persona ArmB { intent: "Answer another way" }
persona Elsewhere { intent: "Reached by nothing listed" }
experiment Onboarding {
  assign_by: caller
  seed: "2026-12"
  arms { a: ArmA 50%  b: ArmB 50% }
}
workflow Flow {
  steps: Echo -> route(Onboarding)
}
`;

describe('the execute route and an experiment', () => {
  it('states the experiment and both its arms as reachable', () => {
    const fixture = executeFixture({
      program: program(SOURCE),
      allow: { personas: ['Echo'], teams: [], workflows: ['Flow'] },
    });
    const prepared = prepareExecuteRoute(fixture.config);
    if (!prepared.ok) {
      throw new Error(JSON.stringify(prepared.problems.map((p) => p.problem)));
    }
    const reachable = prepared.route.summary.reachable;

    expect(reachable.experiment).toEqual(['Onboarding']);
    expect(reachable.persona).toEqual(['ArmA', 'ArmB', 'Echo']);
    expect(reachable.persona).not.toContain('Elsewhere');
  });
});
