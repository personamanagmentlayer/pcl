/**
 * `const X from "./x.md"` (ADR-066 D1–D5, D7, D8, R2–R5, C3): the text of a
 * project file reaches the prompt as the literal it is, and every reference
 * the loader may not read is refused with its exact code — never with the
 * file's content or a path of this machine in the message.
 */

import {
  appendFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type * as AST from '../../src/ast';
import { compile } from '../../src';
import {
  collectGenerationContext,
  generateJSON,
  generatePrompt,
  generateYAML,
} from '../../src/codegen';
import { textReferencesOf } from '../../src/compose/text-sources';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { runEvalCase } from '../../src/eval/harness';
import { createHotReloader } from '../../src/loader/hot-reload';
import { printRefusedReload } from '../../src/cli/commands/session';
import { loadProgramFile } from '../../src/loader/program-loader';
import { readSourceText } from '../../src/loader/project-file';
import { textSourcesFor } from '../../src/loader/text-source';
import { checkSource } from '../../src/loader/checked-source';
import { namedValueHover } from '../../src/lsp/named-value-assist';
import { createRuntime } from '../../src/runtime';
import { analyze } from '../../src/semantic';
import { PROJECT_FILE_LIMITS, PROMPT_TEXT_LIMITS } from '../../src/types';
import {
  parseAnalysed,
  parseSourceAnalysed,
  itByHost,
  hostVouched,
} from '../helpers/analysed';

const MARKER = 'POLICY-MARKER-5512';
const POLICY = `Review every pull request with care. ${MARKER}.\n`;

let project: string;
let outside: string;

function write(name: string, text: string | Buffer): string {
  const path = join(project, name);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
  return path;
}

function load(name: string, text: string) {
  return loadProgramFile(write(name, text), text);
}

function errorsOf(loaded: ReturnType<typeof load>) {
  return loaded.files.flatMap((file) => file.errors);
}

/** The program `text` parses to; a parse error fails the test. */
function programOf(text: string): AST.Program {
  const parsed = parseAnalysed(text);
  if (!parsed.ok) throw new Error('parse failed');
  return parsed.value.program;
}

const codes = (errors: readonly { code: string }[]) =>
  errors.map((error) => error.code);

/** A one-persona program reading `specifier` as its intent. */
const reading = (specifier: string) =>
  `const Policy from "${specifier}"\npersona Reviewer { intent: Policy }\n`;

function personaOf(program: AST.Program, name: string): AST.PersonaDeclaration {
  const found = program.statements.find(
    (statement): statement is AST.PersonaDeclaration =>
      statement.kind === 'PersonaDeclaration' &&
      (statement as AST.PersonaDeclaration).id.name === name
  );
  if (!found) throw new Error(`no persona ${name}`);
  return found;
}

/** The one error of a load, which must name no path of this machine and no text. */
function onlyRefusal(name: string, text: string) {
  const errors = errorsOf(load(name, text));
  expect(errors).toHaveLength(1);
  const error = errors[0]!;
  expect(error.message).not.toContain(project);
  expect(error.message).not.toContain(outside);
  expect(error.message).not.toContain(MARKER);
  return error;
}

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'pcl-text-source-'));
  outside = mkdtempSync(join(tmpdir(), 'pcl-text-outside-'));
  writeFileSync(join(project, 'pcl.json'), '{"name":"p","version":"0.0.1"}');
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe('an included text reaches the prompt (D1)', () => {
  it('folds into intent, a constraint template and a skill instruction', async () => {
    write('prompts/policy.md', POLICY);
    const loaded = load(
      'main.pcl',
      `const Policy from "./prompts/policy.md"
skill House { instructions: \`House rules: \${Policy}\` }
persona Reviewer requires(House) {
  intent: Policy
  constraints { \`Apply: \${Policy}\` }
}
`
    );
    expect(errorsOf(loaded)).toEqual([]);

    const runtime = createRuntime({});
    const provider = new ScriptedProvider({
      script: { Reviewer: [{ content: 'ok' }] },
    });
    runtime.setDefaultProvider(provider);
    runtime.load(loaded.program);
    runtime.activate('Reviewer');
    const result = await runtime.send('Reviewer', 'review this');
    expect(result.ok).toBe(true);
    const prompt = provider.requests[0]?.systemPrompt ?? '';
    // Three places, three copies: intent, the skill, the constraint.
    expect(prompt.split(MARKER)).toHaveLength(4);
    expect(prompt).toContain('From the House skill: House rules: Review');
    expect(prompt).not.toContain('./prompts/policy.md');
  });

  it('reaches pcl gen -t prompt, which emits the loaded program', () => {
    write('prompts/policy.md', POLICY);
    const loaded = load('main.pcl', reading('./prompts/policy.md'));
    expect(errorsOf(loaded)).toEqual([]);
    const prompt = generatePrompt(personaOf(loaded.program, 'Reviewer'), null);
    expect(prompt).toContain(MARKER);
  });

  it('keeps the file and its digest on the loaded declaration (D7)', () => {
    write('prompts/policy.md', POLICY);
    const loaded = load('main.pcl', reading('./prompts/policy.md'));
    const constant = loaded.entry.program!
      .statements[0] as AST.ConstDeclaration;
    expect(constant.source?.file).toBe('prompts/policy.md');
    expect(constant.source?.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(constant.value).toMatchObject({
      kind: 'StringLiteral',
      value: POLICY,
    });
    expect(loaded.entry.textFiles).toHaveLength(1);
  });

  it('normalizes CRLF and a leading BOM, so one file is one prompt (D3 step 8)', () => {
    write('a.md', Buffer.from('\uFEFFline one\r\nline two\r\n', 'utf8'));
    const loaded = load('main.pcl', reading('./a.md'));
    expect(errorsOf(loaded)).toEqual([]);
    const constant = loaded.entry.program!
      .statements[0] as AST.ConstDeclaration;
    expect((constant.value as AST.StringLiteral).value).toBe(
      'line one\nline two\n'
    );
  });

  it('never interprets the text: ${…}, const and import stay characters (D4)', () => {
    const text =
      'Use ${Secret} and const X from "./y.md" and import { Z } from "./z.pcl"';
    write('raw.md', text);
    const loaded = load('main.pcl', reading('./raw.md'));
    expect(errorsOf(loaded)).toEqual([]);
    const intent = personaOf(loaded.program, 'Reviewer').body.members.find(
      (m) => m.kind === 'PropertyDeclaration'
    ) as AST.PropertyDeclaration;
    expect((intent.initializer as AST.StringLiteral).value).toBe(text);
    expect(loaded.files).toHaveLength(1);
  });

  it('is exported and imported like any constant (ADR-037)', () => {
    write('prompts/policy.md', POLICY);
    write('lib.pcl', 'export const Policy from "./prompts/policy.md"\n');
    const loaded = load(
      'main.pcl',
      'import { Policy } from "./lib.pcl"\npersona Reviewer { intent: Policy }\n'
    );
    expect(errorsOf(loaded)).toEqual([]);
    const prompt = generatePrompt(personaOf(loaded.program, 'Reviewer'), null);
    expect(prompt).toContain(MARKER);
  });

  it('is a persona constant a descendant redefines from its own file (ADR-042 D4)', () => {
    write('base.md', 'BASE-TEXT');
    write('strict.md', 'STRICT-TEXT');
    const loaded = load(
      'main.pcl',
      `persona Base {
  const Policy from "./base.md"
  intent: Policy
}
persona Strict extends Base {
  override const Policy from "./strict.md"
}
`
    );
    expect(errorsOf(loaded)).toEqual([]);
    const context = collectGenerationContext(loaded.program);
    const strict = generatePrompt(personaOf(loaded.program, 'Strict'), context);
    expect(strict).toContain('STRICT-TEXT');
    expect(strict).not.toContain('BASE-TEXT');
    expect(
      generatePrompt(personaOf(loaded.program, 'Base'), context)
    ).toContain('BASE-TEXT');
  });

  it('accepts a : String annotation, and refuses any other type', () => {
    write('a.md', 'text');
    expect(
      errorsOf(
        load(
          'ok.pcl',
          'const T: String from "./a.md"\npersona A { intent: T }\n'
        )
      )
    ).toEqual([]);
    const refused = errorsOf(
      load('bad.pcl', 'const T: Int from "./a.md"\npersona A { intent: "x" }\n')
    );
    expect(codes(refused)).toContain('E_TYPE_001');
  });
});

describe('E_SEMANTIC_186 — a reference this language does not read (D2)', () => {
  it.each([
    ['a URL', 'https://example.org/policy.md', 'never downloads'],
    ['a file URL', 'file:///etc/passwd.md', 'never downloads'],
    ['an absolute path', '/etc/policy.md', 'not a path relative'],
    ['a drive path', 'C:\\\\policy.md', 'never downloads'],
    ['a home path', '~/policy.md', 'not a path relative'],
    ['a bare name', 'policy.md', 'not a path relative'],
    ['a backslash', '.\\\\prompts\\\\policy.md', 'backslash'],
    ['a .pcl', './lib.pcl', 'which is code'],
    ['a .json', './data.json', 'not a .md or .txt'],
    ['an uppercase extension', './policy.MD', 'not a .md or .txt'],
    ['a missing file', './missing.md', 'does not exist'],
  ])('refuses %s', (_, specifier, words) => {
    write('policy.md', POLICY);
    const error = onlyRefusal('main.pcl', reading(specifier));
    expect(error.code).toBe('E_SEMANTIC_186');
    expect(error.message).toContain(words);
  });

  it('refuses a reference whose .gitignore cannot be judged, never skipping it (4a)', () => {
    write('.gitignore', `${'x'.repeat(1_025)}\n`);
    write('policy.md', POLICY);
    const error = onlyRefusal('main.pcl', reading('./policy.md'));
    expect(error.code).toBe('E_SEMANTIC_186');
    expect(error.message).toContain('cannot be judged');
  });

  it('refuses every reference with no resolver: analyze, compile, checkSource', () => {
    const source = reading('./policy.md');
    const analysed = analyze(programOf(source));
    expect(codes(analysed.ok ? analysed.value.errors : analysed.error)).toEqual(
      ['E_SEMANTIC_186']
    );
    const compiled = compile(source);
    expect(compiled.ok).toBe(false);
    if (!compiled.ok) expect(codes(compiled.error)).toEqual(['E_SEMANTIC_186']);
    write('policy.md', POLICY);
    const checked = checkSource(source, join(project, 'main.pcl'), project);
    expect(checked.ok).toBe(false);
    if (!checked.ok) {
      expect(checked.diagnostics.join('\n')).toContain(
        'no project to read it from'
      );
    }
  });

  it('lists the references an installer refuses (D2, pcl install)', () => {
    const program = programOf(
      `const A from "./a.md"
export const B from "./b.txt"
module M { const C from "./c.md" }
persona P { const D from "./d.md" intent: "x" }
const E = "inline"
`
    );
    expect(textReferencesOf(program)).toEqual([
      './a.md',
      './b.txt',
      './c.md',
      './d.md',
    ]);
  });

  it('compile(source, { textSources }) returns the program with the text', () => {
    write('policy.md', POLICY);
    const host = textSourcesFor(join(project, 'main.pcl'));
    const compiled = compile(reading('./policy.md'), {
      textSources: host.resolver,
    });
    expect(compiled.ok).toBe(true);
    if (compiled.ok) {
      const constant = compiled.value.program
        .statements[0] as AST.ConstDeclaration;
      expect(constant.value).toMatchObject({ value: POLICY });
    }
  });

  itByHost(
    'refuses an unread constant at Runtime.load rather than folding nothing',
    () => {
      const program = programOf(reading('./policy.md'));
      expect(() => createRuntime({}).load(program, hostVouched())).toThrow(
        /E_SEMANTIC_186/
      );
    }
  );
});

describe('E_SEMANTIC_187 — a file that may not be read (D3, R2, R3)', () => {
  it('refuses a path leaving the project', () => {
    writeFileSync(join(outside, 'o.md'), POLICY);
    const name = outside.split(/[\\/]/).pop()!;
    const error = onlyRefusal('main.pcl', reading(`../${name}/o.md`));
    expect(error.code).toBe('E_SEMANTIC_187');
  });

  it.each([
    ['.git/', '.git/notes.md'],
    ['.pcl/', '.pcl/state.md'],
    ['.env*', '.env.txt'],
    ['.claude/', '.claude/notes.md'],
    ['node_modules', 'node_modules/pkg/README.md'],
    ['pcl_modules', 'pcl_modules/pkg/README.md'],
  ])('refuses a hidden or third-party location: %s', (_, path) => {
    write(path, POLICY);
    const error = onlyRefusal('main.pcl', reading(`./${path}`));
    expect(error.code).toBe('E_SEMANTIC_187');
  });

  it('refuses a file a .gitignore excludes, and names the rule', () => {
    write('.gitignore', '# local notes\nprivate/\n*.local.md\n');
    write('private/notes.md', POLICY);
    write('drafts/x.local.md', POLICY);
    const dir = onlyRefusal('a.pcl', reading('./private/notes.md'));
    expect(dir.code).toBe('E_SEMANTIC_187');
    expect(dir.message).toContain('.gitignore:2');
    const file = onlyRefusal('b.pcl', reading('./drafts/x.local.md'));
    expect(file.code).toBe('E_SEMANTIC_187');
    expect(file.message).toContain('.gitignore:3');
  });

  it('refuses a hard link: realpath cannot see where it points', () => {
    writeFileSync(join(outside, 'h.md'), POLICY);
    mkdirSync(join(project, 'prompts'));
    linkSync(join(outside, 'h.md'), join(project, 'prompts', 'h.md'));
    const error = onlyRefusal('main.pcl', reading('./prompts/h.md'));
    expect(error.code).toBe('E_SEMANTIC_187');
    expect(error.message).toContain('hard link');
  });

  it('refuses a link out of the project', () => {
    mkdirSync(join(outside, 'docs'));
    writeFileSync(join(outside, 'docs', 'p.md'), POLICY);
    try {
      symlinkSync(join(outside, 'docs'), join(project, 'docs'), 'junction');
    } catch {
      return; // this host forbids links
    }
    const error = onlyRefusal('main.pcl', reading('./docs/p.md'));
    expect(error.code).toBe('E_SEMANTIC_187');
  });

  it('R2: judges the real path — a link inside the project to a hidden folder', () => {
    write('.secrets/p.md', POLICY);
    try {
      symlinkSync(join(project, '.secrets'), join(project, 'docs'), 'junction');
    } catch {
      return;
    }
    const error = onlyRefusal('main.pcl', reading('./docs/p.md'));
    expect(error.code).toBe('E_SEMANTIC_187');
    expect(error.message).toContain('hidden');
  });

  it('R2: judges the real path — a link inside the project to an ignored folder', () => {
    write('.gitignore', 'private/\n');
    write('private/p.md', POLICY);
    try {
      symlinkSync(join(project, 'private'), join(project, 'docs'), 'junction');
    } catch {
      return;
    }
    const error = onlyRefusal('main.pcl', reading('./docs/p.md'));
    expect(error.code).toBe('E_SEMANTIC_187');
    expect(error.message).toContain('.gitignore');
  });

  it('refuses a different case', () => {
    write('Policy.md', POLICY);
    const error = onlyRefusal('main.pcl', reading('./policy.md'));
    // On a case-sensitive system the file is simply absent.
    expect(['E_SEMANTIC_187', 'E_SEMANTIC_186']).toContain(error.code);
  });

  it('R3: refuses a root marked only by a .pcl/ folder', () => {
    rmSync(join(project, 'pcl.json'));
    mkdirSync(join(project, '.pcl'));
    write('policy.md', POLICY);
    const error = onlyRefusal('main.pcl', reading('./policy.md'));
    expect(error.code).toBe('E_SEMANTIC_187');
    expect(error.message).toContain('pcl.json');
  });
});

describe('E_SEMANTIC_188 — a text refused for its bytes (D3 steps 7–10)', () => {
  it.each([
    ['NUL', 'a\u0000b', 'a control character'],
    ['a C1 control', 'a\u0085b', 'a control character'],
    ['a bidirectional control', 'abc\u202Edef', 'a bidirectional control'],
    ['a zero-width space', 'a\u200Bb', 'an invisible character'],
    [
      'a Tags character outside a flag',
      'a\u{E0041}b',
      'a Tags-block character',
    ],
    ['a lone carriage return', 'a\rb', 'a lone carriage return'],
    ['an empty text', '  \n\t\n', 'is empty'],
  ])('refuses %s', (_, text, words) => {
    write('a.md', text);
    const error = onlyRefusal('main.pcl', reading('./a.md'));
    expect(error.code).toBe('E_SEMANTIC_188');
    expect(error.message).toContain(words);
  });

  it('refuses invalid UTF-8', () => {
    write('a.md', Buffer.from([0x61, 0xff, 0x62]));
    expect(onlyRefusal('main.pcl', reading('./a.md')).code).toBe(
      'E_SEMANTIC_188'
    );
  });

  it('refuses more than 256 KiB', () => {
    write('a.md', 'x'.repeat(PROJECT_FILE_LIMITS.maxTextBytes + 1));
    const error = onlyRefusal('main.pcl', reading('./a.md'));
    expect(error.code).toBe('E_SEMANTIC_188');
    expect(error.message).toContain('256 KiB');
  });

  it('accepts exactly 256 KiB', () => {
    write('a.md', 'x'.repeat(PROJECT_FILE_LIMITS.maxTextBytes));
    expect(errorsOf(load('main.pcl', reading('./a.md')))).toEqual([]);
  });

  it('refuses a secret, naming the rule and place, never the secret', () => {
    write('a.md', 'line\nkey AKIAIOSFODNN7EXAMPLE here\n');
    const error = onlyRefusal('main.pcl', reading('./a.md'));
    expect(error.code).toBe('E_SEMANTIC_188');
    expect(error.message).toContain('aws-access-key-id');
    expect(error.message).toContain('line 2');
    expect(error.message).not.toContain('AKIAIOSFODNN7EXAMPLE');
  });

  it('names the place of an invisible character, never the text', () => {
    write('a.md', `${MARKER}\nsecond\u202Eline`);
    const error = onlyRefusal('main.pcl', reading('./a.md'));
    expect(error.message).toContain('line 2, column 7');
    expect(error.message).toContain('U+202E');
  });

  it.each([
    ['an emoji ZWJ sequence', 'family 👨\u200D👩\u200D👧 here'],
    [
      'a subdivision flag',
      'Scotland 🏴\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}',
    ],
    ['a Persian ZWNJ', 'می\u200Cخواهم'],
  ])('accepts %s', (_, text) => {
    write('a.md', text);
    expect(errorsOf(load('main.pcl', reading('./a.md')))).toEqual([]);
  });

  it('R4: judges an editor buffer — its path as for disk, its own length', () => {
    write('a.md', 'on disk');
    const big = 'y'.repeat(PROJECT_FILE_LIMITS.maxTextBytes + 1);
    const tooBig = loadProgramFile(
      write('main.pcl', reading('./a.md')),
      reading('./a.md'),
      { read: (real) => (real.endsWith('a.md') ? big : undefined) }
    );
    expect(codes(tooBig.files.flatMap((f) => f.errors))).toEqual([
      'E_SEMANTIC_188',
    ]);
    const lone = loadProgramFile(join(project, 'main.pcl'), reading('./a.md'), {
      read: (real) => (real.endsWith('a.md') ? 'a\uD800b' : undefined),
    });
    expect(codes(lone.files.flatMap((f) => f.errors))).toEqual([
      'E_SEMANTIC_188',
    ]);
    // A buffer does not make a forbidden path readable.
    write('.hidden/b.md', 'on disk');
    const hidden = loadProgramFile(
      join(project, 'main.pcl'),
      reading('./.hidden/b.md'),
      { read: (real) => (real.endsWith('b.md') ? 'buffer' : undefined) }
    );
    expect(codes(hidden.files.flatMap((f) => f.errors))).toEqual([
      'E_SEMANTIC_187',
    ]);
  });
});

describe('E_SEMANTIC_189 — relative links are counted, never followed (D5)', () => {
  it('warns with the count and lines, never the targets', () => {
    write(
      'a.md',
      'See [the guide](./guide.md).\nAn image ![x](img/a.png).\n[web](https://example.org) and [anchor](#top).\n[ref]: ../shared/b.md\n'
    );
    const loaded = load('main.pcl', reading('./a.md'));
    expect(errorsOf(loaded)).toEqual([]);
    const warnings = loaded.files.flatMap((f) => f.warnings);
    expect(codes(warnings)).toEqual(['E_SEMANTIC_189']);
    expect(warnings[0]!.message).toContain('3 relative links');
    expect(warnings[0]!.message).toContain('lines 1, 2, 4');
    expect(warnings[0]!.message).not.toContain('guide.md');
    expect(warnings[0]!.message).not.toContain('shared/b.md');
  });

  it('says nothing for a .txt, or a .md with only absolute links', () => {
    write('a.txt', 'See [x](./y.md).');
    write('b.md', 'See [x](https://example.org).');
    expect(
      load('a.pcl', reading('./a.txt')).files.flatMap((f) => f.warnings)
    ).toEqual([]);
    expect(
      load('b.pcl', reading('./b.md')).files.flatMap((f) => f.warnings)
    ).toEqual([]);
  });
});

describe('E_SEMANTIC_144 — aggregate bounds (D4)', () => {
  const big = 'word '.repeat(40_000); // 200 000 characters

  it('refuses two copies of a 200 Ki text in one value, without building it', () => {
    write('big.md', big);
    const errors = errorsOf(
      load(
        'main.pcl',
        'const Big from "./big.md"\npersona A { intent: `${Big}${Big}` }\n'
      )
    );
    expect(codes(errors)).toContain('E_SEMANTIC_144');
  });

  it('refuses a persona whose prompt would hold more than 512 Ki', () => {
    write('big.md', big);
    const errors = errorsOf(
      load(
        'main.pcl',
        `const Big from "./big.md"
persona A {
  intent: Big
  constraints { \`a \${Big}\`  \`b \${Big}\` }
}
`
      )
    );
    expect(codes(errors)).toEqual(['E_SEMANTIC_144']);
    expect(errors[0]!.message).toContain(
      `beyond the bound of ${PROMPT_TEXT_LIMITS.maxPersonaFoldedLength}`
    );
  });

  it('refuses forty reads of a 200 Ki text — once for the program', () => {
    write('big.md', big);
    const constraints = Array.from(
      { length: 40 },
      (_, i) => `\`r${i} \${Big}\``
    ).join('\n    ');
    const errors = errorsOf(
      load(
        'main.pcl',
        `const Big from "./big.md"
persona A {
  intent: "x"
  constraints {
    ${constraints}
  }
}
`
      )
    );
    const program = errors.filter((e) =>
      e.message.includes('this program folds')
    );
    expect(program).toHaveLength(1);
    expect(codes(errors).every((c) => c === 'E_SEMANTIC_144')).toBe(true);
  });

  it('accepts one 200 Ki text read once by two personas', () => {
    write('big.md', big);
    expect(
      errorsOf(
        load(
          'main.pcl',
          'const Big from "./big.md"\npersona A { intent: Big }\npersona B { intent: Big }\n'
        )
      )
    ).toEqual([]);
  });

  itByHost(
    'refuses at the prompt builder a persona an AST built past the analyzer',
    async () => {
      const intent = 'x'.repeat(PROMPT_TEXT_LIMITS.maxPersonaFoldedLength + 1);
      const program = programOf(`persona A { intent: "${intent}" }\n`);
      const runtime = createRuntime({});
      runtime.setDefaultProvider(
        new ScriptedProvider({ script: { A: [{ content: 'x' }] } })
      );
      runtime.load(program, hostVouched());
      runtime.activate('A');
      const result = await runtime.send('A', 'go');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.message).toContain('E_SEMANTIC_144');
    }
  );
});

describe('C3 — every .pcl read is bounded', () => {
  it('refuses an entry file over 1 MiB, by its base name', () => {
    const path = write(
      'huge.pcl',
      `// ${'x'.repeat(PROJECT_FILE_LIMITS.maxSourceBytes)}\n`
    );
    expect(() => readSourceText(path)).toThrow(
      /huge\.pcl is larger than 1024 KiB/
    );
    try {
      readSourceText(path);
    } catch (error) {
      expect(String(error)).not.toContain(project);
    }
  });

  it('refuses an import over 1 MiB (E_SEMANTIC_110)', () => {
    write(
      'lib.pcl',
      `// ${'x'.repeat(PROJECT_FILE_LIMITS.maxSourceBytes)}\nexport persona X { intent: "x" }\n`
    );
    const errors = errorsOf(
      load('main.pcl', 'import { X } from "./lib.pcl"\n')
    );
    expect(codes(errors)).toEqual(['E_SEMANTIC_110']);
    expect(errors[0]!.message).toContain('larger than 1024 KiB');
  });

  it('refuses an import that is a hard link (E_SEMANTIC_111)', () => {
    writeFileSync(join(outside, 'x.pcl'), 'export persona X { intent: "x" }\n');
    linkSync(join(outside, 'x.pcl'), join(project, 'x.pcl'));
    const errors = errorsOf(load('main.pcl', 'import { X } from "./x.pcl"\n'));
    expect(codes(errors)).toEqual(['E_SEMANTIC_111']);
  });
});

describe('documents carry the reference, never the text (ADR-006, D1)', () => {
  it('writes from "…" in YAML and JSON, and reads it back to a fixed point', () => {
    write('prompts/policy.md', POLICY);
    const loaded = load('main.pcl', reading('./prompts/policy.md'));
    expect(errorsOf(loaded)).toEqual([]);
    for (const [ext, write_] of [
      ['yaml', generateYAML],
      ['json', generateJSON],
    ] as const) {
      const first = write_(loaded.declared);
      expect(first).toContain(
        ext === 'json'
          ? 'from \\"./prompts/policy.md\\"'
          : 'from "./prompts/policy.md"'
      );
      expect(first).not.toContain(MARKER);
      const path = write(`doc.${ext}`, first);
      const reread = loadProgramFile(path, first);
      expect(errorsOf(reread)).toEqual([]);
      expect(write_(reread.declared)).toBe(first);
      expect(
        generatePrompt(personaOf(reread.program, 'Reviewer'), null)
      ).toContain(MARKER);
    }
  });

  it('refuses a document reference with no project to read it from', () => {
    const yaml =
      'constants:\n  Policy: from "./policy.md"\npersonas:\n  A:\n    properties:\n      intent: Policy\n';
    const read = parseSourceAnalysed(yaml, { file: 'doc.yaml' });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.errors).toEqual([]);
    const analysed = analyze(read.value.program);
    expect(codes(analysed.ok ? analysed.value.errors : [])).toEqual([
      'E_SEMANTIC_186',
    ]);
  });
});

describe('the surfaces that load a program', () => {
  it('pcl eval resolves a text from the case directory', async () => {
    write('policy.md', POLICY);
    const result = await runEvalCase({
      name: 'policy',
      source: `${reading('./policy.md')}workflow Review {
  steps: Reviewer
}
`,
      sourceName: 'case.pcl',
      projectDir: project,
      workflow: 'Review',
      input: 'review',
      script: { Reviewer: [{ content: 'reviewed' }] },
      expect: { status: 'completed', output: { equals: 'reviewed' } },
    });
    expect(result.failures).toEqual([]);
    expect(result.passed).toBe(true);
  });

  it('hot reload watches the text, swaps a valid change and refuses an invalid one', async () => {
    write('policy.md', 'FIRST-TEXT');
    const loaded = load('main.pcl', reading('./policy.md'));
    const runtime = createRuntime({});
    runtime.load(loaded.program);
    const refused: string[] = [];
    const reloader = createHotReloader({
      runtime,
      file: join(project, 'main.pcl'),
      debounceMs: 5,
      onRefused: (refusal) =>
        refused.push(...refusal.errors.map((error) => error.code)),
    });
    try {
      write('policy.md', 'SECOND-TEXT');
      const swapped = await reloader.reload();
      expect(swapped.ok).toBe(true);
      expect(runtime.getPersona('Reviewer')?.getState().config.intent).toBe(
        'SECOND-TEXT'
      );

      write('policy.md', 'bad\u202Etext');
      const invalid = await reloader.reload();
      expect(invalid.ok).toBe(false);
      expect(refused).toEqual(['E_SEMANTIC_188']);
      // The runtime keeps the version it loaded last.
      expect(runtime.getPersona('Reviewer')?.getState().config.intent).toBe(
        'SECOND-TEXT'
      );
    } finally {
      reloader.stop();
    }
  });

  it('a refused reload prints its code and relative path, never the text nor a machine path', async () => {
    write('policy.md', 'FIRST-TEXT');
    const loaded = load('main.pcl', reading('./policy.md'));
    const runtime = createRuntime({});
    runtime.load(loaded.program);
    const printed: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((line) => {
      printed.push(String(line));
    });
    const reloader = createHotReloader({
      runtime,
      file: join(project, 'main.pcl'),
      debounceMs: 5,
      onRefused: printRefusedReload,
    });
    try {
      // A secret added to the text (E_SEMANTIC_188).
      write('policy.md', 'deploy with AKIAIOSFODNN7EXAMPLE');
      expect((await reloader.reload()).ok).toBe(false);
      // A reference moved to a hidden folder (E_SEMANTIC_187).
      write('.hidden/p.md', 'HIDDEN-TEXT');
      write('main.pcl', reading('./.hidden/p.md'));
      expect((await reloader.reload()).ok).toBe(false);

      const output = printed.join('\n');
      expect(output).toContain('not reloaded');
      expect(output).toContain('keeps running the version it loaded last');
      expect(output).toContain('policy.md');
      expect(output).toContain('.hidden/p.md');
      expect(output).not.toContain('AKIAIOSFODNN7EXAMPLE');
      expect(output).not.toContain('HIDDEN-TEXT');
      expect(output).not.toContain(project);
      expect(runtime.getPersona('Reviewer')?.getState().config.intent).toBe(
        'FIRST-TEXT'
      );
    } finally {
      reloader.stop();
      log.mockRestore();
    }
  });

  it('hovers a text constant with its file, length and digest — never the text', () => {
    write('policy.md', POLICY);
    const source = reading('./policy.md');
    const loaded = load('main.pcl', source);
    const hover = namedValueHover(
      loaded.entry.program!,
      source.indexOf('Policy') + 1
    );
    expect(hover).toContain('from "./policy.md"');
    expect(hover).toContain('The text of `policy.md`');
    expect(hover).toContain(`${POLICY.length} characters`);
    expect(hover).not.toContain(MARKER);
  });

  it('explain states the file and digest of a text, never the whole text', async () => {
    write('policy.md', `${'Review with care. '.repeat(20)}${MARKER}`);
    const loaded = load(
      'main.pcl',
      'const Policy from "./policy.md"\npersona Reviewer { intent: `Rules: ${Policy}` }\n'
    );
    const runtime = createRuntime({});
    runtime.load(loaded.program);
    const { parseCommand } = await import('../../src/commands');
    const command = parseCommand('/persona explain Reviewer');
    if (!command.ok) throw new Error('command');
    const result = await runtime.execute(command.value);
    const text = JSON.stringify(result);
    expect(text).toContain('text of policy.md');
    expect(text).toMatch(/sha256 [0-9a-f]{12}/);
    expect(text).toMatch(/… \(\d+ characters\)/);
    expect(text).not.toContain(MARKER);
  });
});

it('a text that grows while it is read is refused, never cut', async () => {
  vi.resetModules();
  const real = await vi.importActual<typeof import('node:fs')>('node:fs');
  let grown = false;
  vi.doMock('node:fs', () => ({
    ...real,
    readSync: (...args: Parameters<typeof real.readSync>) => {
      const read = real.readSync(...args);
      if (!grown) {
        grown = true;
        appendFileSync(join(project, 'a.md'), ' and more');
      }
      return read;
    },
  }));
  try {
    const { readProjectText } = await import('../../src/loader/project-file');
    write('a.md', 'a text');
    const read = readProjectText(project, join(project, 'a.md'));
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.kind).toBe('invalid');
      expect(read.message).toContain('changed size while it was read');
    }
  } finally {
    vi.doUnmock('node:fs');
    vi.resetModules();
  }
});
