/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL Codegen — a bound constraint reaches every target (ROADMAP 6.5)
 *
 * `BoundConstraint` was added beside `StringConstraint`, and every target that
 * filtered on the old kind by hand would have dropped the sentence silently —
 * the exact "declared and inert" failure the binding exists to remove. These
 * tests hold the five collection sites to the same reader.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import {
  generate,
  generateJSON,
  generateMarkdown,
  generatePrompt,
  generateTypeScript,
  generateYAML,
} from '../../src/codegen';
import type * as AST from '../../src/ast';

const SOURCE = `
persona Auditor {
  intent: "review a diff"
  verify { secrets: "output.no-secrets" }
  constraints {
    "never put a credential in the answer" -> secrets
    "prefer short answers"
  }
}
`;

const BOUND = 'never put a credential in the answer';
const PLAIN = 'prefer short answers';

function personaDecl(): AST.PersonaDeclaration {
  const parsed = parse(SOURCE);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program.statements[0] as AST.PersonaDeclaration;
}

function program() {
  const parsed = parse(SOURCE);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  return parsed.value.program;
}

describe('every target carries a bound constraint', () => {
  it('system prompt', () => {
    const output = generatePrompt(personaDecl());
    expect(output).toContain(BOUND);
    expect(output).toContain(PLAIN);
  });

  it('JSON', () => {
    const output = generateJSON(program());
    expect(output).toContain(BOUND);
    expect(output).toContain(PLAIN);
  });

  it('YAML', () => {
    const output = generateYAML(program());
    expect(output).toContain(BOUND);
    expect(output).toContain(PLAIN);
  });

  it('TypeScript', () => {
    const output = generateTypeScript(program());
    expect(output).toContain(BOUND);
    expect(output).toContain(PLAIN);
  });

  it('Markdown', () => {
    const output = generateMarkdown(program());
    expect(output).toContain(BOUND);
    expect(output).toContain(PLAIN);
  });

  it('through the generic entry point', () => {
    const output = generate(program(), { target: 'json' });
    expect(output).toContain(BOUND);
  });
});
