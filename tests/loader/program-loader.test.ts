/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `import` resolves a file of the project (ADR-037)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `import { X } from "./x.pcl"` bound `X` to a placeholder typed Any, and no
 * part of PCL opened the file (measured 2026-10-18). An imported persona could
 * not be a team member, and at run time it did not exist.
 *
 * Each refusal is asserted with its code and the text its span covers, in the
 * file it belongs to; the multi-file cases are asserted on what the analyzer,
 * a target and the runtime actually receive.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateJSON } from '../../src/codegen';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import {
  loadProgramFile,
  type LoadedFile,
  type LoadedProgram,
} from '../../src/loader/program-loader';
import { createRuntime } from '../../src/runtime';
import { analyze } from '../../src/semantic';
import {
  parseAnalysed,
  parseSourceAnalysed,
  itByHost,
  hostVouched,
} from '../helpers/analysed';

let root: string;
let outside: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pcl-import-'));
  outside = mkdtempSync(join(tmpdir(), 'pcl-import-outside-'));
  writeFileSync(
    join(root, 'pcl.json'),
    JSON.stringify({ name: 'p', version: '1.0.0' })
  );
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

function write(relative: string, text: string, base = root): string {
  const path = join(base, relative);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
  return path;
}

function load(relative: string, text: string): LoadedProgram {
  const path = write(relative, text);
  return loadProgramFile(path, text, { display: relative });
}

const ROLES =
  'skill Careful { instructions: "Check twice." }\n' +
  'persona Base requires(Careful) { intent: "Base" }\n' +
  'export persona Analyst extends Base { intent: "Analyse" }\n' +
  'export persona Critic { intent: "Criticise" }\n';

/** The one error of the loaded program, with the text its span covers. */
function onlyError(loaded: LoadedProgram): {
  file: LoadedFile;
  code: string;
  message: string;
  text: string;
} {
  const found = loaded.files.flatMap((file) =>
    file.errors.map((error) => ({ file, error }))
  );
  expect(
    found.map(({ file, error }) => `${file.display}: ${error.code}`)
  ).toHaveLength(1);
  const { file, error } = found[0]!;
  return {
    file,
    code: error.code,
    message: error.message,
    text: file.source.slice(error.span!.start.offset, error.span!.end.offset),
  };
}

describe('an import resolves a file of the project', () => {
  it('types imported names from their declarations: a team lists them', () => {
    write('lib/roles.pcl', ROLES);
    const loaded = load(
      'main.pcl',
      'import { Analyst, Critic } from "./lib/roles.pcl"\n' +
        'team Review { members: [Analyst, Critic] }\n'
    );

    expect(loaded.files.flatMap((file) => file.errors)).toEqual([]);
    expect(loaded.ok).toBe(true);
  });

  it('follows an imported persona into its own file: hidden parent, hidden skill', () => {
    write('lib/roles.pcl', ROLES);
    const loaded = load(
      'main.pcl',
      'import { Analyst } from "./lib/roles.pcl"\n' +
        'persona Lead extends Analyst { intent: "Lead" }\n'
    );
    expect(loaded.files.flatMap((file) => file.errors)).toEqual([]);
  });

  it('loads the closure as one program, dependencies first, imports removed', () => {
    write('lib/roles.pcl', ROLES);
    const loaded = load(
      'main.pcl',
      'import { Analyst, Critic } from "./lib/roles.pcl"\n' +
        'team Review { members: [Analyst, Critic] }\n'
    );

    expect(loaded.files.map((file) => file.display)).toEqual([
      join('lib', 'roles.pcl'),
      'main.pcl',
    ]);
    expect(
      loaded.program.statements.map(
        (statement) =>
          `${statement.kind}:${(statement as { id?: { name: string } }).id?.name}`
      )
    ).toEqual([
      'SkillDeclaration:Careful',
      'PersonaDeclaration:Base',
      'PersonaDeclaration:Analyst',
      'PersonaDeclaration:Critic',
      'TeamDeclaration:Review',
    ]);
  });

  it('loads a file imported twice once (a diamond)', () => {
    write('shared.pcl', 'export persona Shared { intent: "s" }\n');
    write(
      'left.pcl',
      'import { Shared } from "./shared.pcl"\nexport persona Left extends Shared { intent: "l" }\n'
    );
    write(
      'right.pcl',
      'import { Shared } from "./shared.pcl"\nexport persona Right extends Shared { intent: "r" }\n'
    );
    const loaded = load(
      'main.pcl',
      'import { Left } from "./left.pcl"\nimport { Right } from "./right.pcl"\n' +
        'team All { members: [Left, Right] }\n'
    );

    expect(loaded.ok).toBe(true);
    expect(loaded.files.map((file) => file.display)).toEqual([
      'shared.pcl',
      'left.pcl',
      'right.pcl',
      'main.pcl',
    ]);
  });
});

describe('refusals, each with its code and span', () => {
  // Measured 2026-12-08: these threw out of loadProgramFile — the loaded form
  // of the closure was built, and refused, whatever its diagnostics.
  it.each([
    [
      'a decorator',
      '@deprecated("x") persona A { intent: "a" }',
      'E_SEMANTIC_124',
      '@deprecated("x")',
    ],
    ['type parameters', 'persona A<T> { intent: "a" }', 'E_SEMANTIC_125', 'T'],
    [
      'a path in a value naming no enum member',
      'module Review { enum Channel { Email } }\npersona A { intent: "a" }\nworkflow W { when: input == Review::Channel.Email steps: A }\n',
      'E_SEMANTIC_137',
      'Review::Channel',
    ],
  ])('%s is a diagnostic, never a throw', (_case, source, code, text) => {
    let loaded: LoadedProgram | undefined;
    expect(() => {
      loaded = load('main.pcl', source);
    }).not.toThrow();
    expect(loaded!.ok).toBe(false);
    const error = onlyError(loaded!);
    expect(`${error.code} ${error.text}`).toBe(`${code} ${text}`);
  });

  it('E_SEMANTIC_110 — an absent file', () => {
    const error = onlyError(
      load('main.pcl', 'import { X } from "./nope.pcl"\n')
    );
    expect(error.code).toBe('E_SEMANTIC_110');
    expect(error.message).toContain('"./nope.pcl" does not exist');
    expect(error.text).toBe('"./nope.pcl"');
  });

  it.each([
    [
      'a file that is not .pcl',
      'import { X } from "./x.yaml"\n',
      'is not a .pcl file',
      '"./x.yaml"',
    ],
    [
      'a bare specifier',
      'import { X } from "x.pcl"\n',
      'is not a relative path',
      '"x.pcl"',
    ],
  ])('E_SEMANTIC_110 — %s', (_case, source, message, text) => {
    const error = onlyError(load('main.pcl', source));
    expect(error.code).toBe('E_SEMANTIC_110');
    expect(error.message).toContain(message);
    expect(error.text).toBe(text);
  });

  it('E_SEMANTIC_110 — an import with no file to resolve it from', () => {
    const parsed = parseAnalysed('import { X } from "./x.pcl"\n');
    if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
    const analysis = analyze(parsed.value.program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    expect(analysis.value.errors.map((e) => e.code)).toEqual([
      'E_SEMANTIC_110',
    ]);
    expect(analysis.value.errors[0]!.message).toContain(
      'needs a file to resolve "./x.pcl" from'
    );
  });

  it('E_SEMANTIC_111 — a path out of the project', () => {
    write('elsewhere.pcl', 'export persona X { intent: "x" }\n', outside);
    const error = onlyError(
      load(
        'main.pcl',
        `import { X } from "../${outside.split(/[\\/]/).pop()}/elsewhere.pcl"\n`
      )
    );
    expect(error.code).toBe('E_SEMANTIC_111');
    expect(error.message).toContain('leaves the project');
  });

  it('E_SEMANTIC_111 — a link inside the project that leads out of it', () => {
    write('x.pcl', 'export persona X { intent: "x" }\n', outside);
    // A junction needs no privilege on Windows; a plain link elsewhere.
    symlinkSync(outside, join(root, 'linked'), 'junction');
    const error = onlyError(
      load('main.pcl', 'import { X } from "./linked/x.pcl"\n')
    );
    expect(error.code).toBe('E_SEMANTIC_111');
    expect(error.message).toContain('leads out of the project');
    // No path of this machine in a diagnostic (ADR-066 S10).
    expect(error.message).not.toContain(outside);
    expect(error.message).not.toContain(root);
    expect(error.text).toBe('"./linked/x.pcl"');
  });

  it('E_SEMANTIC_111 — a path whose case differs from the file', () => {
    write('lib/roles.pcl', ROLES);
    const error = onlyError(
      load('main.pcl', 'import { Critic } from "./Lib/roles.pcl"\n')
    );
    expect(error.code).toBe('E_SEMANTIC_111');
    expect(error.message).toContain('differs in case');
  });

  it('E_SEMANTIC_111 — a file in no project', () => {
    write('x.pcl', 'export persona X { intent: "x" }\n', outside);
    const path = write('main.pcl', 'import { X } from "./x.pcl"\n', outside);
    const loaded = loadProgramFile(path, 'import { X } from "./x.pcl"\n', {
      display: 'main.pcl',
    });
    const error = onlyError(loaded);
    expect(error.code).toBe('E_SEMANTIC_111');
    expect(error.message).toContain('is in no project');
  });

  it('E_SEMANTIC_112 — a cycle, at the import that closes it, with the chain', () => {
    write(
      'b.pcl',
      'import { A } from "./a.pcl"\nexport persona B { intent: "b" }\n'
    );
    const loaded = load(
      'a.pcl',
      'import { B } from "./b.pcl"\nexport persona A { intent: "a" }\n'
    );

    const cycle = loaded.files.flatMap((file) =>
      file.errors
        .filter((e) => e.code === 'E_SEMANTIC_112')
        .map((e) => ({ file, e }))
    );
    expect(cycle).toHaveLength(1);
    expect(cycle[0]!.file.display).toBe('b.pcl');
    expect(cycle[0]!.e.message).toContain('a.pcl → b.pcl → a.pcl');
    const span = cycle[0]!.e.span!;
    expect(
      cycle[0]!.file.source.slice(span.start.offset, span.end.offset)
    ).toBe('"./a.pcl"');
    // The importer is told its dependency does not compile.
    expect(loaded.entry.errors.map((e) => e.code)).toEqual(['E_SEMANTIC_116']);
  });

  it('E_SEMANTIC_113 — a declaration the file does not export', () => {
    write('lib/roles.pcl', ROLES);
    const error = onlyError(
      load('main.pcl', 'import { Base } from "./lib/roles.pcl"\n')
    );
    expect(error.code).toBe('E_SEMANTIC_113');
    expect(error.message).toContain("'Base' is declared in");
    expect(error.message).toContain('but not exported');
    expect(error.message).toContain('It exports: Analyst, Critic');
    expect(error.text).toBe('Base');
  });

  it('E_SEMANTIC_113 — a name the file does not declare', () => {
    write('lib/roles.pcl', ROLES);
    const error = onlyError(
      load('main.pcl', 'import { Ghost } from "./lib/roles.pcl"\n')
    );
    expect(error.code).toBe('E_SEMANTIC_113');
    expect(error.message).toContain("declares no 'Ghost'");
  });

  it.each([
    [
      'a default import',
      'import Critic from "./lib/roles.pcl"\n',
      'no default export',
    ],
    [
      'a namespace import',
      'import * as R from "./lib/roles.pcl"\n',
      'one namespace',
    ],
    [
      'a renamed import',
      'import { Critic as C } from "./lib/roles.pcl"\n',
      'renames an import',
    ],
    [
      'a type-only import',
      'import type { Critic } from "./lib/roles.pcl"\n',
      "'import type' has no meaning",
    ],
    [
      'a type-only specifier',
      'import { type Critic } from "./lib/roles.pcl"\n',
      "'import type' has no meaning",
    ],
  ])('E_SEMANTIC_114 — %s', (_case, source, message) => {
    write('lib/roles.pcl', ROLES);
    const error = onlyError(load('main.pcl', source));
    expect(error.code).toBe('E_SEMANTIC_114');
    expect(error.message).toContain(message);
  });

  it.each([
    ['import Critic from "./lib/roles.pcl"\n', 'Critic'],
    ['import * as R from "./lib/roles.pcl"\n', '* as R'],
    ['import { Critic as C } from "./lib/roles.pcl"\n', 'Critic as C'],
    ['import { type Critic } from "./lib/roles.pcl"\n', 'type Critic'],
  ])('E_SEMANTIC_114 is reported on the form: %s', (source, text) => {
    write('lib/roles.pcl', ROLES);
    expect(onlyError(load('main.pcl', source)).text).toBe(text);
  });

  it('E_SEMANTIC_115 — one name declared in two files loaded together', () => {
    write('lib/roles.pcl', ROLES);
    const error = onlyError(
      load(
        'main.pcl',
        'import { Critic } from "./lib/roles.pcl"\npersona Base { intent: "b" }\n'
      )
    );
    expect(error.code).toBe('E_SEMANTIC_115');
    expect(error.message).toContain("'Base' is declared in");
    expect(error.text).toBe('Base');
  });

  it('E_SEMANTIC_116 — an imported file that does not compile', () => {
    write('lib/broken.pcl', 'export team T { members: [Ghost] }\n');
    const loaded = load('main.pcl', 'import { T } from "./lib/broken.pcl"\n');

    const library = loaded.files.find((file) => file.display !== 'main.pcl')!;
    expect(library.errors.map((e) => e.code)).toEqual(['E_TYPE_002']);
    expect(loaded.entry.errors.map((e) => e.code)).toEqual(['E_SEMANTIC_116']);
  });
});

describe('the loaded program is what the targets and the runtime receive', () => {
  it('a JSON export of it reads back as itself (fixed point)', () => {
    write('lib/roles.pcl', ROLES);
    const loaded = load(
      'main.pcl',
      'import { Analyst, Critic } from "./lib/roles.pcl"\n' +
        'team Review { members: [Analyst, Critic] }\n'
    );
    expect(loaded.ok).toBe(true);

    const first = generateJSON(loaded.program);
    const reread = parseSourceAnalysed(first, { format: 'json' });
    if (!reread.ok) throw new Error('the JSON export is expected to parse');
    expect(reread.value.errors).toEqual([]);
    const analysis = analyze(reread.value.program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    expect(analysis.value.errors).toEqual([]);
    expect(generateJSON(reread.value.program)).toBe(first);
  });

  it('a team with an imported member runs under the runtime', async () => {
    write('lib/roles.pcl', ROLES);
    const loaded = load(
      'main.pcl',
      'import { Analyst, Critic } from "./lib/roles.pcl"\n' +
        'team Review { members: [Analyst, Critic]  merge: chain }\n'
    );
    expect(loaded.files.flatMap((file) => file.errors)).toEqual([]);

    const runtime = createRuntime({});
    const provider = new ScriptedProvider({
      script: {
        Analyst: [{ content: 'analysed' }],
        Critic: [{ content: 'criticised' }],
      },
    });
    runtime.setDefaultProvider(provider);
    runtime.load(loaded.program);
    expect(runtime.activateTeam('Review').ok).toBe(true);

    const answer = await runtime.sendToTeam('Review', 'review this');
    expect(answer.ok ? null : String(answer.error)).toBeNull();
    if (answer.ok) expect(answer.value.content).toBe('criticised');
    expect(provider.requests.map((request) => request.persona)).toEqual([
      'Analyst',
      'Critic',
    ]);
  });

  itByHost(
    'the runtime refuses a program whose imports were never resolved',
    () => {
      const parsed = parseAnalysed(
        'import { Analyst } from "./lib/roles.pcl"\nteam Review { members: [Analyst] }\n'
      );
      if (!parsed.ok)
        throw new Error('parseAnalysed() is expected to return Ok');
      expect(() =>
        createRuntime({}).load(parsed.value.program, hostVouched())
      ).toThrow(/still carries import "\.\/lib\/roles\.pcl"/);
    }
  );
});
