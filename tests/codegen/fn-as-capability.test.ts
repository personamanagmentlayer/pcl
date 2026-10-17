/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — every target emits a `fn` exactly as the `capability` it means
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-026 D2: "les quatre cibles de codegen émettent un `fn` exactement comme un
 * `capability`". Asserted as equality of whole artefacts rather than as a list
 * of substrings, so a target that grows a `fn` branch of its own — the thing
 * that once emitted `throw new Error("Not implemented")` — fails here.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import {
  collectGenerationContext,
  generate,
  generateJSON,
  generateMarkdown,
  generatePrompt,
  generateTypeScript,
  generateYAML,
} from '../../src/codegen';
import { parse } from '../../src/parser';

function programOf(source: string): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

/** A persona `fn` (D3): declared and granted in one line. */
const WITH_FN = `persona SEC {
  intent: "Find vulnerabilities"
  fn scan(url: String, depth: Int?) -> { findings: Array<String> }
}`;

/** The same persona spelled with the explicit form. */
const WITH_CAPABILITY = `capability scan {
  input { url: String, depth: Int? }
  output { findings: Array<String> }
}
persona SEC {
  intent: "Find vulnerabilities"
  capabilities: [scan]
}`;

const TOP_LEVEL_FN = `fn analyze(target: String) -> { score: Int }
persona A {
  intent: "x"
  capabilities: [analyze]
}`;

const TOP_LEVEL_CAPABILITY = `capability analyze {
  input { target: String }
  output { score: Int }
}
persona A {
  intent: "x"
  capabilities: [analyze]
}`;

const TARGETS: ReadonlyArray<
  readonly [string, (program: AST.Program) => string]
> = [
  ['json', (program) => generateJSON(program)],
  ['yaml', (program) => generateYAML(program)],
  ['typescript', (program) => generateTypeScript(program)],
  ['markdown', (program) => generateMarkdown(program)],
  ['prompt', (program) => generate(program, { target: 'prompt' })],
];

describe.each(TARGETS)('the %s target', (_target, emit) => {
  it('emits a persona fn as the capability it declares and grants', () => {
    expect(emit(programOf(WITH_FN))).toBe(emit(programOf(WITH_CAPABILITY)));
  });

  it('emits a top-level fn as a top-level capability', () => {
    expect(emit(programOf(TOP_LEVEL_FN))).toBe(
      emit(programOf(TOP_LEVEL_CAPABILITY))
    );
  });
});

describe('what no target emits any more', () => {
  it('emits no function whose body throws "Not implemented"', () => {
    const typescript = generateTypeScript(programOf(WITH_FN));
    expect(typescript).not.toMatch(/not implemented/i);
    expect(typescript).not.toMatch(/export (async )?function scan/);
  });

  it('names the fn in the capability section of the one-persona prompt', () => {
    const program = programOf(WITH_FN);
    const persona = program.statements[0] as AST.PersonaDeclaration;
    // A host calling generatePrompt with the raw persona gets the grant too.
    expect(generatePrompt(persona, {}, collectGenerationContext(program))).toBe(
      generate(programOf(WITH_CAPABILITY), { target: 'prompt' })
    );
  });
});
