/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — every target emits a `fn` exactly as the `capability` it means
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-026 D2: "les quatre cibles de codegen émettent un `fn` exactement comme un
 * `capability`". Asserted as equality of whole artefacts rather than as a list
 * of substrings, so a target that grows a `fn` branch of its own — the thing
 * that once emitted `throw new Error("Not implemented")` — fails here.
 *
 * One difference is required, and only one (ADR-040): a document — JSON,
 * YAML, the Markdown page — says that a capability is a `fn`, which file
 * implements it and who declared it, because JSON and YAML are inputs too and
 * a re-imported `fn` must keep its promise of a file in the project. Those
 * markers are stripped before the comparison, and asserted present.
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

/** The ADR-040 markers of a `fn` in a document: its spelling, owner and file. */
const FN_MARKERS = [
  /^\s*"spelling": "fn",?$/,
  /^\s*"owner": "\w+",?$/,
  /^\s*spelling: fn$/,
  /^\s*owner: \w+$/,
];

function withoutFnMarkers(text: string): string {
  return text
    .replace(/\*\*Implemented in:\*\*[^\n]*\n\n/g, '')
    .split('\n')
    .filter((line) => !FN_MARKERS.some((marker) => marker.test(line)))
    .join('\n');
}

describe.each(TARGETS)('the %s target', (target, emit) => {
  it('emits a persona fn as the capability it declares and grants', () => {
    const fn = emit(programOf(WITH_FN));
    expect(withoutFnMarkers(fn)).toBe(emit(programOf(WITH_CAPABILITY)));
    if (target === 'json' || target === 'yaml') {
      expect(fn).toMatch(/spelling"?: "?fn/);
      expect(fn).toMatch(/owner"?: "?SEC/);
    }
  });

  it('emits a top-level fn as a top-level capability', () => {
    const fn = emit(programOf(TOP_LEVEL_FN));
    expect(withoutFnMarkers(fn)).toBe(emit(programOf(TOP_LEVEL_CAPABILITY)));
    if (target === 'markdown') {
      expect(fn).toContain('**Implemented in:** `capabilities/analyze.ts`');
    }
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
