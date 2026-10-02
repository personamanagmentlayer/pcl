/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL Codegen — a target emits the persona that exists (ADR-010 D7)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Two different failures are guarded here.
 *
 * **The one inheritance would have created.** A child's artefact must carry what
 * it inherits. A generated prompt listing only the child's own four lines would
 * describe a persona nobody can run, and an artefact is exactly where nobody
 * would notice.
 *
 * **The one that was already there.** `PromptGenerator` read the declaration's
 * own properties and nothing else, so for any persona using `requires(...)` the
 * compiled prompt already differed from the prompt the runtime builds: no
 * fragment instructions, no split between a constraint a verifier decides and a
 * sentence that is only guidance, no tool policy. Found while wiring
 * inheritance through the same code, fixed in the same pass (ADR-010 D7.3).
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  collectGenerationContext,
  generate,
  generateMarkdown,
  generatePrompt,
  generateTypeScript,
  generateYAML,
} from '../../src/codegen';
import { parse } from '../../src/parser';
import type * as AST from '../../src/ast';

function program(source: string) {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  return parsed.value.program;
}

function personaNamed(source: string, name: string): AST.PersonaDeclaration {
  const found = program(source).statements.find(
    (stmt): stmt is AST.PersonaDeclaration =>
      stmt.kind === 'PersonaDeclaration' &&
      (stmt as AST.PersonaDeclaration).id.name === name
  );
  if (!found) throw new Error(`${name} was not parsed`);
  return found;
}

const FAMILY = `
persona Base {
  intent: "review a patch"
  tone: formal
  skills: ["review"]
  constraints { "be brief" }
}
persona Child extends Base {
  intent: "review a design"
  constraints { "cite sources" }
}
`;

const COMPOSED = `
skill Careful {
  instructions: "Say what you checked."
  constraints { "Never guess at a number" -> honest }
  verify { honest: "output.no-secrets" }
}
persona Agent requires(Careful) {
  intent: "audit"
  tools: { allowlist: ["read"] }
  policies: { privacy_policies: { credential_exposure: "forbidden" } }
}
`;

describe('the prompt target emits the effective persona', () => {
  it('carries an inherited value and an inherited constraint', () => {
    const source = FAMILY;
    const prompt = generatePrompt(
      personaNamed(source, 'Child'),
      {},
      collectGenerationContext(program(source))
    );

    expect(prompt).toContain('review a design');
    expect(prompt).toContain('formal');
    expect(prompt).toContain('review');
    expect(prompt).toContain('be brief');
    expect(prompt).toContain('cite sources');
  });

  it('names the ancestry, so a reader can see where values came from', () => {
    const source = FAMILY;
    const prompt = generatePrompt(
      personaNamed(source, 'Child'),
      {},
      collectGenerationContext(program(source))
    );

    expect(prompt).toContain('Inherits from: Base');
  });

  it('refuses to emit a child whose parent it cannot see', () => {
    // Fail closed: emitting it as a persona with no parent would silently drop
    // every inherited property, constraint and boundary.
    expect(() => generatePrompt(personaNamed(FAMILY, 'Child'))).toThrow(
      /extends Base, whose declaration is not available/
    );
  });

  it('refuses to emit a persona whose inheritance would not compile', () => {
    const source = `
persona Base {
  intent: "base"
  tools: { allowlist: ["read"] }
}
persona Child extends Base {
  intent: "child"
  tools: { allowlist: ["read", "write"] }
}
`;

    expect(() =>
      generatePrompt(
        personaNamed(source, 'Child'),
        {},
        collectGenerationContext(program(source))
      )
    ).toThrow(/E_SEMANTIC_034/);
  });

  it('carries a composed fragment instruction, attributed', () => {
    const source = COMPOSED;
    const prompt = generatePrompt(
      personaNamed(source, 'Agent'),
      {},
      collectGenerationContext(program(source))
    );

    expect(prompt).toContain('From the Careful skill: Say what you checked.');
  });

  it('separates a verified constraint from guidance', () => {
    const source = COMPOSED;
    const prompt = generatePrompt(
      personaNamed(source, 'Agent'),
      {},
      collectGenerationContext(program(source))
    );

    // The same distinction the runtime makes: telling a model a sentence is
    // enforced when nothing checks it is the overclaim the binding exists to
    // prevent (ADR-005 D7).
    expect(prompt).toContain('verified automatically');
    expect(prompt).toContain('Never guess at a number');
  });

  it('states the tool policy the verifier will check', () => {
    const source = COMPOSED;
    const prompt = generatePrompt(
      personaNamed(source, 'Agent'),
      {},
      collectGenerationContext(program(source))
    );

    expect(prompt).toContain('You may use only these tools: read.');
    expect(prompt).toContain('[[tool:<id>]]');
    expect(prompt).toContain('Never include a credential');
  });

  it.each(['claude', 'openai', 'gemini'] as const)(
    'carries inheritance and composition in the %s format too',
    (provider) => {
      const source = `${FAMILY}\n${COMPOSED}`;
      const context = collectGenerationContext(program(source));

      const child = generatePrompt(
        personaNamed(source, 'Child'),
        { provider },
        context
      );
      expect(child).toContain('Base');
      expect(child).toContain('be brief');

      const agent = generatePrompt(
        personaNamed(source, 'Agent'),
        { provider },
        context
      );
      expect(agent).toContain('Careful');
      expect(agent).toContain('read');
    }
  );
});

describe('the other three targets', () => {
  it('documents the effective persona in Markdown, with origins', () => {
    const markdown = generateMarkdown(program(FAMILY));

    expect(markdown).toContain('**Extends:** Base');
    expect(markdown).toContain('be brief _(from Base)_');
    expect(markdown).toContain('cite sources');
  });

  it('names an inherited interface list in Markdown', () => {
    const source = `
interface Auditable { verify { secrets } }
persona Agent implements Auditable {
  intent: "x"
  verify { secrets: "output.no-secrets" }
}
`;

    expect(generateMarkdown(program(source))).toContain(
      '**Implements:** Auditable'
    );
  });

  it('emits the effective configuration in TypeScript, and says so', () => {
    const typescript = generateTypeScript(program(FAMILY));

    expect(typescript).toContain('inherits from Base');
    expect(typescript).toContain('intent: "review a design"');
    // The parent's value, in the child's config: the runtime applies it, so the
    // generated configuration has to carry it.
    expect(typescript).toContain("tone: 'formal' as const");
    // No class hierarchy: inheritance in PCL merges a configuration, and
    // `extends ... super()` would construct two personas for one declaration.
    expect(typescript).not.toContain('class ChildPersona extends');
  });

  it('keeps the declared structure in YAML, not a flattened copy', () => {
    // A document is an input as well as an output (ADR-006): flattening a child
    // into its parent's values would re-import as an orphan with no parent and
    // no way to tell what it inherited.
    const yaml = generateYAML(program(FAMILY));

    expect(yaml).toContain('extends: Base');
    expect(yaml).toContain('cite sources');
  });

  it('keeps requires in the JSON document, which the reader accepts back', () => {
    const json = generate(program(COMPOSED), {
      target: 'json',
    } as Parameters<typeof generate>[1]);

    expect(json).toContain('"requires"');
    expect(json).toContain('Careful');
  });
});
