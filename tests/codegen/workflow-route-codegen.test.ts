/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `route(R)` and `request { }` in the five targets (ADR-019 D8)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Workflows are written to documents and read only from `.pcl` (ADR-018,
 * §The five codegen spellings), so the round trip proven here is: generate,
 * **read the generated text back** with the format's own parser, and assert
 * that the router and the request defaults survived — and that **no**
 * resolved target did. Resolution is a run-time fact of one request; a
 * document that froze one would be a lie about every other request.
 */

import { parse as parseYAML } from 'yaml';

import type { PersonaDeclaration } from '../../src/ast';
import {
  collectGenerationContext,
  generateJSON,
  generateMarkdown,
  generatePrompt,
  generateTypeScript,
  generateYAML,
} from '../../src/codegen';
import { parse } from '../../src/parser';

const SOURCE = `persona BILLING { intent: "billing" }
persona GENERAL { intent: "general" }
persona Writer { intent: "write" }
router Support {
  rules: [
    { topic: "billing", route: BILLING },
    { priority: high, tags: ["eu"], route: Writer }
  ]
  fallback: GENERAL
}
workflow Triage {
  input: String
  request { topic: "404", tags: ["eu", "refund"], priority: high }
  steps: route(Support) -> Writer
}
`;

function program() {
  const parsed = parse(SOURCE);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  return parsed.value.program;
}

/** The step objects of a JSON/YAML workflow, flattened. */
function flatten(step: Record<string, unknown>): Record<string, unknown>[] {
  const nested = ['steps', 'branches', 'workflows']
    .flatMap((key) => (Array.isArray(step[key]) ? step[key] : []))
    .concat(
      ['left', 'right', 'then', 'else', 'body']
        .map((key) => step[key])
        .filter((v) => v && typeof v === 'object')
    ) as Record<string, unknown>[];
  return [step, ...nested.flatMap(flatten)];
}

function triageFrom(document: Record<string, unknown>) {
  const workflows = document.workflows as Record<string, unknown> | undefined;
  return (workflows?.Triage ?? document.Triage) as Record<string, unknown>;
}

const EXPECTED_REQUEST = {
  topic: '404',
  tags: ['eu', 'refund'],
  priority: 'high',
};

describe('JSON', () => {
  const document = JSON.parse(generateJSON(program())) as Record<
    string,
    unknown
  >;
  const triage = triageFrom(document);

  it('names the router and resolves no target', () => {
    const routed = flatten(triage.steps as Record<string, unknown>).filter(
      (step) => step.type === 'route'
    );
    expect(routed).toEqual([{ type: 'route', router: 'Support' }]);
  });

  it('carries the request defaults', () => {
    expect(triage.request).toEqual(EXPECTED_REQUEST);
  });
});

describe('YAML', () => {
  const document = parseYAML(generateYAML(program())) as Record<
    string,
    unknown
  >;
  const triage = triageFrom(document);

  it('reads back the same route step as JSON', () => {
    const routed = flatten(triage.steps as Record<string, unknown>).filter(
      (step) => step.type === 'route'
    );
    expect(routed).toEqual([{ type: 'route', router: 'Support' }]);
  });

  it('keeps a topic YAML would otherwise read as a number a string', () => {
    // `topic: 404` unquoted reads back as the number 404: no coercion, in
    // either direction.
    expect(triage.request).toEqual(EXPECTED_REQUEST);
  });

  it('agrees with JSON about the whole workflow', () => {
    const json = triageFrom(
      JSON.parse(generateJSON(program())) as Record<string, unknown>
    );
    expect(triage.request).toEqual(json.request);
    expect(
      flatten(triage.steps as Record<string, unknown>).map((s) => s.type)
    ).toEqual(
      flatten(json.steps as Record<string, unknown>).map((s) => s.type)
    );
  });
});

describe('TypeScript', () => {
  const code = generateTypeScript(program());

  it('names the router in the step list and emits the request as values', () => {
    expect(code).toContain('steps: ["route:Support","Writer"],');
    expect(code).toContain(
      'request: {"topic":"404","tags":["eu","refund"],"priority":"high"},'
    );
  });

  it('emits no dispatch function: route() has one implementation, in the runtime', () => {
    expect(code).not.toMatch(/function\s+\w*[Rr]oute\w*\s*\(/);
    expect(code).not.toContain('BILLING"],');
  });
});

describe('Markdown', () => {
  const markdown = generateMarkdown(program());

  it('draws the routed step as a decision naming the router', () => {
    expect(markdown).toMatch(/\{"route via Support"\}/);
  });

  it('lists the request defaults', () => {
    expect(markdown).toContain(
      '**Request:** topic `404` · tags `eu`, `refund` · priority `high`'
    );
  });
});

describe('Prompt', () => {
  it('emits nothing of a route or a request: the model does not route', () => {
    // Consistent with gate(…): a persona told about a dispatch it does not
    // perform would be told something false.
    const ast = program();
    const context = collectGenerationContext(ast);
    for (const persona of ast.statements.filter(
      (s): s is PersonaDeclaration => s.kind === 'PersonaDeclaration'
    )) {
      const prompt = generatePrompt(persona, {}, context);
      expect(prompt).not.toContain('Support');
      expect(prompt).not.toContain('refund');
      expect(prompt).not.toMatch(/\broute\b/);
    }
  });
});
