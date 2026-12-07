/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — module visibility: what the analyzer checks, and only that
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * This suite used to pass `modulePath` to `analyze()` and assert, mostly, that
 * `result.ok` was true — which it always is (see `parse/analyze always Ok`).
 * Measured on 2026-10-17, the option switched on a second export pass that
 * only the language server ever enabled, and that pass was wrong:
 *
 *  - `export { Writer as W }` reported "Exported symbol 'W' is not defined";
 *  - `module M { export persona Critic { … } }` reported "Exported symbol
 *    'Critic' is not defined" — both valid, both accepted by `pcl check`;
 *  - `export persona Writer { … }` warned "Exporting private symbol", while
 *    `export` **is** the visibility (ADR-035 D1);
 *  - the cross-module access check could never fire: no declared symbol ever
 *    carried the module it came from.
 *
 * The pass, the option and the dead check are gone. What remains is asserted
 * on the diagnostics themselves: `export { X }` names a declaration of this
 * scope, and the IDE and the CLI say the same thing about the same file
 * because they now run the same analysis.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Connection } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { loadProgramFile } from '../src/loader/program-loader';
import { DocumentManager } from '../src/lsp/document-manager';
import { parse } from '../src/parser';
import { analyze } from '../src/semantic';
import type { PCLError } from '../src/types';

function analysisOf(source: string): {
  errors: PCLError[];
  warnings: PCLError[];
} {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((e) => e.message)).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return analysis.value;
}

describe('visibility modifiers', () => {
  it('accepts pub on personas, teams and workflows', () => {
    const { errors, warnings } = analysisOf(`
      pub persona Open { intent: "Public persona" }
      persona Closed { intent: "Private persona" }
      pub team Crew { members: [Open, Closed] }
      pub workflow Flow { steps: Open }
    `);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('refuses priv (E_SEMANTIC_106): leaving out export is how a declaration is private', () => {
    const source = 'priv persona Closed { intent: "Private persona" }';
    const { errors } = analysisOf(source);

    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_106']);
    expect(errors[0]!.message).toContain("'priv' is not a PCL visibility");
    expect(errors[0]!.message).toContain('Write `export`');
    const span = errors[0]!.span!;
    expect(source.slice(span.start.offset, span.end.offset)).toBe('priv');
  });
});

describe('export', () => {
  it.each([
    ['a declaration', 'export persona Writer { intent: "Write" }'],
    [
      'a name declared elsewhere',
      'persona Writer { intent: "Write" }\nexport { Writer }',
    ],
    [
      'a declaration inside a module',
      'module Review {\n  export persona Critic { intent: "Find the weak argument" }\n}',
    ],
    [
      'a name without pub',
      'persona Plain { intent: "No modifier" }\nexport { Plain }',
    ],
  ])('accepts %s, with no diagnostic', (_case, source) => {
    const { errors, warnings } = analysisOf(source);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('refuses a renamed export (E_SEMANTIC_114): one namespace is loaded', () => {
    const source = 'persona Writer { intent: "Write" }\nexport { Writer as W }';
    const { errors } = analysisOf(source);

    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_114']);
    expect(errors[0]!.message).toContain("'Writer as W' renames an export");
    const span = errors[0]!.span!;
    expect(source.slice(span.start.offset, span.end.offset)).toBe(
      'Writer as W'
    );
  });

  it('refuses a name nothing declares, as an unknown name, at the name', () => {
    const source = 'export { Missing, AlsoMissing }';
    const { errors } = analysisOf(source);

    expect(errors.map((e) => e.code)).toEqual(['E_TYPE_002', 'E_TYPE_002']);
    expect(errors[0].message).toContain(
      "Cannot export 'Missing': symbol not found"
    );
    expect(errors[0].message).toContain('Suggestion:');
    const span = errors[0].span!;
    expect(source.slice(span.start.offset, span.end.offset)).toBe('Missing');
  });
});

describe('import', () => {
  it('is refused where there is no file to resolve it from (E_SEMANTIC_110)', () => {
    // Analysed with no loader, as an HTTP body or a registry artefact is. The
    // resolution itself is pinned in tests/loader/program-loader.test.ts.
    const { errors } = analysisOf('import { Base } from "./base.pcl";');
    expect(errors.map((e) => e.code)).toEqual(['E_SEMANTIC_110']);
  });
});

/**
 * The invariant the removed pass broke: the editor and `pcl check` say the
 * same thing about the same file. Each source is written into a project and
 * analysed twice — by the language server's document manager, and the way
 * `pcl check` analyses (`parseSource`, then `analyze` with the project's
 * resolver) — and the findings must be identical, code, message and place.
 */
describe('the IDE and the CLI report the same diagnostics', () => {
  const connection = new Proxy(
    {},
    {
      get: (_target, key) =>
        key === 'console'
          ? { log: () => {}, error: () => {}, warn: () => {}, info: () => {} }
          : () => ({ dispose: () => {} }),
    }
  ) as unknown as Connection;

  let project: string;
  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), 'pcl-visibility-'));
    writeFileSync(
      join(project, 'pcl.json'),
      JSON.stringify({ name: 'p', version: '1.0.0' })
    );
  });
  afterEach(() => rmSync(project, { recursive: true, force: true }));

  type Finding = [string, string, number | undefined, number | undefined];
  const findings = (errors: PCLError[], warnings: PCLError[]): Finding[] =>
    [...errors, ...warnings].map((e) => [
      e.code,
      e.message,
      e.span?.start.offset,
      e.span?.end.offset,
    ]);

  // What `pcl check` runs: the loader, imports resolved (ADR-037 D8).
  const fromCli = (file: string, source: string): Finding[] => {
    const { entry } = loadProgramFile(file, source);
    return findings([...entry.errors], [...entry.warnings]);
  };

  const fromIde = async (file: string, source: string): Promise<Finding[]> => {
    const uri = pathToFileURL(file).href;
    const manager = new DocumentManager(connection);
    await (
      manager as unknown as {
        parseAndAnalyze(document: TextDocument): Promise<void>;
      }
    ).parseAndAnalyze(TextDocument.create(uri, 'pcl', 1, source));
    const analysis = manager.getDocumentInfo(uri)?.analysis;
    return findings(analysis?.errors ?? [], analysis?.warnings ?? []);
  };

  it.each([
    ['an exported declaration', 'export persona Writer { intent: "Write" }'],
    [
      'a renamed export',
      'persona Writer { intent: "Write" }\nexport { Writer as W }',
    ],
    [
      'an export inside a module',
      'module Review {\n  export persona Critic { intent: "Find the weak argument" }\n}',
    ],
    ['an export of nothing', 'export { Missing }'],
    [
      'an unknown member inside a module',
      'module M {\n  team T { members: [Ghost] }\n}',
    ],
    [
      'an imported member',
      'import { Critic } from "./lib.pcl"\nteam T { members: [Critic] }',
    ],
    [
      'a private name imported',
      'import { Hidden } from "./lib.pcl"\nteam T { members: [Hidden] }',
    ],
  ])('%s', async (_case, source) => {
    writeFileSync(
      join(project, 'lib.pcl'),
      'export persona Critic { intent: "Criticise" }\npersona Hidden { intent: "h" }\n'
    );
    const file = join(project, 'visibility.pcl');
    writeFileSync(file, source);

    expect(await fromIde(file, source)).toEqual(fromCli(file, source));
  });
});
