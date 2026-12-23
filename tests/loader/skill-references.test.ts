/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * ADR-081 — `skills: [ … ]` references, resolved by the loader and composed
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * What these hold, each with an exact code and span:
 *
 * - D2, both columns: the bracket form references, the brace form describes;
 * - D3: a resolved reference is `skill <provenance> from "<spec>"` +
 *   `requires(<provenance>)` — the compiled prompt is the executed prompt,
 *   attributed to the provenance, and a reference that nobody desugared is
 *   refused by every consumer;
 * - D5 (local steps): project, then standard library — the project wins with
 *   a warning (E_SEMANTIC_224), except when its install pin records the real
 *   stdlib text (R6b);
 * - R5: the install pin is checked on the canonical text (CRLF passes), a
 *   malformed or linked pin refuses, never throws;
 * - D9: one skill composed twice into one persona is refused;
 * - D10: the JSON and YAML targets write and read back both roles.
 */

import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

import type * as AST from '../../src/ast';
import { generate, generateMarkdown } from '../../src/codegen';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import { compile } from '../../src/index';
import { loadProgramFile } from '../../src/loader/program-loader';
import {
  canonicalSkillDigest,
  readInstalledPin,
  skillSourcesFor,
} from '../../src/loader/skill-source';
import { createRuntime } from '../../src/runtime';
import { assertNoSkillReference } from '../../src/runtime/persona-config';
import { parse } from '../../src/parser';
import { parseSource } from '../../src/loader';
import { analyze } from '../../src/semantic';
import { defaultStdlibDir } from '../../src/skills/skill-resolver';
import { hostVouched, itByHost } from '../helpers/analysed';

let project: string;

/** Whether this host may create a symbolic link (Windows needs a privilege). */
const CAN_SYMLINK = (() => {
  const probe = mkdtempSync(join(tmpdir(), 'pcl-adr081-link-'));
  try {
    writeFileSync(join(probe, 'a'), 'x');
    symlinkSync(join(probe, 'a'), join(probe, 'b'));
    return true;
  } catch {
    return false;
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})();

function write(name: string, text: string): string {
  const path = join(project, name);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
  return path;
}

function load(name: string, text: string) {
  return loadProgramFile(write(name, text), text);
}

const skillMd = (name: string, body: string, extra = '') =>
  `---\nname: ${name}\ndescription: The ${name} skill.\n${extra}---\n\n${body}\n`;

function install(
  name: string,
  body: string,
  pin?: { source: string; sha256?: string }
) {
  const text = skillMd(name, body);
  write(`.claude/skills/${name}/SKILL.md`, text);
  if (pin !== undefined) {
    write(
      `.claude/skills/${name}/.pcl-install.json`,
      JSON.stringify({
        source: pin.source,
        sha256: pin.sha256 ?? canonicalSkillDigest(text),
      })
    );
  }
  return text;
}

type Loaded = ReturnType<typeof load>;
const errors = (loaded: Loaded) => loaded.files.flatMap((file) => file.errors);
const warnings = (loaded: Loaded) =>
  loaded.files.flatMap((file) => file.warnings);
const coded = (
  list: readonly { code?: unknown; span?: AST.ASTNode['span'] }[]
) =>
  list.map((d) => [String(d.code), d.span?.start.offset, d.span?.end.offset]);
const at = (source: string, text: string, from = 0): [number, number] => {
  const start = source.indexOf(text, from);
  if (start < 0) throw new Error(`"${text}" not in the source`);
  return [start, start + text.length];
};

async function executedPrompt(
  program: AST.Program,
  persona: string
): Promise<string> {
  const runtime = createRuntime({});
  const provider = new ScriptedProvider({
    script: { [persona]: [{ content: 'ok' }] },
  });
  runtime.setDefaultProvider(provider);
  runtime.load(program);
  runtime.activate(persona);
  const result = await runtime.send(persona, 'hello');
  expect(result.ok).toBe(true);
  return provider.requests[0]?.systemPrompt ?? '';
}

/** A line of a shipped stdlib SKILL.md's body: its text, not its path. */
function stdlibIntro(category: string, name: string): string {
  const text = readFileSync(
    join(defaultStdlibDir(), category, name, 'SKILL.md'),
    'utf8'
  );
  const line = text
    .split(/\r?\n/)
    .find((l) => l.startsWith('You are an expert'));
  if (line === undefined) throw new Error(`${name} has no intro line`);
  return line;
}

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'pcl-adr081-'));
  writeFileSync(join(project, 'pcl.json'), '{"name":"p","version":"0.0.1"}');
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('the user’s declaration composes every skill, to the prompt sent', () => {
  it('composes project skills and standard library skills, compiled === executed', async () => {
    const names = [
      'python-basics',
      'python-typing',
      'python-async',
      'flask-framework',
      'sqlalchemy-orm',
      'pytest-testing',
      'rest-api-design',
      'authentication-patterns',
      'data-validation',
    ];
    for (const name of names) install(name, `MARKER-${name}`);
    const source = `persona PythonWebDeveloper {
  intent: "Expert Python web developer"

  skills: [
    // Layer 1: Foundation
    python-basics,
    python-typing,
    python-async,

    // Layer 2: Technical
    flask-framework,
    sqlalchemy-orm,
    pytest-testing,

    // Layer 3: Domain
    rest-api-design,
    authentication-patterns,
    data-validation
  ]
}
`;
    const loaded = load('dev.pcl', source);
    expect(errors(loaded)).toEqual([]);
    const executed = await executedPrompt(loaded.program, 'PythonWebDeveloper');
    for (const name of names) {
      expect(executed).toContain(`MARKER-${name}`);
      expect(executed).toContain(
        `From the .claude/skills/${name}/SKILL.md skill:`
      );
    }
    // A reference is no expertise label: it never reaches that line.
    expect(executed).not.toContain('Your expertise includes');
    expect(generate(loaded.program, { target: 'prompt' })).toContain(executed);
  });

  it('composes a standard library skill by its bare name', async () => {
    const loaded = load(
      's.pcl',
      'persona P {\n  intent: "x"\n  skills: [go-expert]\n}\n'
    );
    expect(errors(loaded)).toEqual([]);
    const executed = await executedPrompt(loaded.program, 'P');
    expect(executed).toContain(stdlibIntro('languages', 'go-expert'));
    expect(executed).toContain('From the stdlib/languages/go-expert skill:');
  });

  it('desugars into skill <provenance> from "<spec>" + requires(<provenance>) (D3)', () => {
    install('python-basics', 'MARKER');
    const loaded = load(
      'd.pcl',
      'persona P {\n  intent: "x"\n  skills: [python-basics]\n}\n'
    );
    expect(errors(loaded)).toEqual([]);
    const skill = loaded.program.statements.find(
      (s) => s.kind === 'SkillDeclaration'
    ) as AST.SkillDeclaration;
    expect(skill.id.name).toBe('.claude/skills/python-basics/SKILL.md');
    expect(skill.source?.specifier.value).toBe('python-basics');
    expect(skill.source?.file).toBe('.claude/skills/python-basics/SKILL.md');
    expect(skill.source?.skillDigest).toMatch(/^[0-9a-f]{64}$/);
    const persona = loaded.program.statements.find(
      (s) => s.kind === 'PersonaDeclaration'
    ) as AST.PersonaDeclaration;
    expect(persona.requires.map((r) => r.typeName.parts[0]!.name)).toEqual([
      '.claude/skills/python-basics/SKILL.md',
    ]);
    // The bracket block is consumed: no reference reaches a consumer.
    expect(persona.body.members.some((m) => m.kind === 'SkillBlock')).toBe(
      false
    );
  });

  it('records, for explain, the reference written, the file read and its digest (D10)', () => {
    const text = install('python-basics', 'MARKER');
    const loaded = load(
      'e.pcl',
      'persona P {\n  intent: "x"\n  skills: [python-basics]\n}\n'
    );
    expect(errors(loaded)).toEqual([]);
    const runtime = createRuntime({});
    runtime.load(loaded.program);
    expect(runtime.getPersona('P')!.getState().config.composedSources).toEqual([
      {
        fragment: '.claude/skills/python-basics/SKILL.md',
        specifier: 'python-basics',
        file: '.claude/skills/python-basics/SKILL.md',
        digest: canonicalSkillDigest(text),
      },
    ]);
  });

  it('keeps the reference in the documents (declared), resolved in the program', () => {
    install('python-basics', 'MARKER');
    const loaded = load(
      'w.pcl',
      'persona P {\n  intent: "x"\n  skills: [python-basics]\n}\n'
    );
    const json = JSON.parse(generate(loaded.declared, { target: 'json' }));
    expect(json.personas.P.skills).toEqual([{ skill: 'python-basics' }]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('D2 — the two columns', () => {
  it('refuses a description in brackets (E_SEMANTIC_222), with the brace correction', () => {
    const source =
      'persona P {\n  intent: "x"\n  skills: ["Python expertise"]\n}\n';
    const loaded = load('a.pcl', source);
    expect(coded(errors(loaded))).toEqual([
      ['E_SEMANTIC_222', ...at(source, '"Python expertise"')],
    ]);
    expect(errors(loaded)[0]!.message).toContain(
      'skills { "Python expertise" }'
    );
  });

  it('keeps the same string a description in braces, with no diagnostic', () => {
    const loaded = load(
      'b.pcl',
      'persona P {\n  intent: "x"\n  skills { "Python expertise" }\n}\n'
    );
    expect(errors(loaded)).toEqual([]);
    expect(warnings(loaded)).toEqual([]);
  });

  it('resolves a quoted name in brackets like a bare one', async () => {
    install('python-basics', 'MARKER-Q');
    const loaded = load(
      'q.pcl',
      'persona P {\n  intent: "x"\n  skills: ["python-basics"]\n}\n'
    );
    expect(errors(loaded)).toEqual([]);
    expect(await executedPrompt(loaded.program, 'P')).toContain('MARKER-Q');
  });

  it('says a brace description that names a resolvable skill (E_SEMANTIC_229, a warning)', () => {
    install('python-basics', 'MARKER');
    const source =
      'persona P {\n  intent: "x"\n  skills { "python-basics" }\n}\n';
    const loaded = load('c.pcl', source);
    expect(errors(loaded)).toEqual([]);
    expect(coded(warnings(loaded))).toEqual([
      ['E_SEMANTIC_229', ...at(source, '"python-basics"')],
    ]);
    expect(warnings(loaded)[0]!.message).toContain('skills: [python-basics]');
  });

  it('never resolves skills { review }, even with .claude/skills/review/ present', async () => {
    install('review', 'MARKER-REVIEW');
    const loaded = load(
      'r.pcl',
      'persona P {\n  intent: "x"\n  skills { review }\n}\n'
    );
    expect(errors(loaded)).toEqual([]);
    expect(warnings(loaded)).toEqual([]);
    const executed = await executedPrompt(loaded.program, 'P');
    expect(executed).not.toContain('MARKER-REVIEW');
    expect(executed).toContain('Your expertise includes: review');
  });

  it('keeps A2 in braces: an unread path warns (E_SEMANTIC_201) and stays a label', () => {
    const source =
      'persona P {\n  intent: "x"\n  skills { "./missing/SKILL.md" }\n}\n';
    const loaded = load('p.pcl', source);
    expect(errors(loaded)).toEqual([]);
    expect(coded(warnings(loaded))).toEqual([
      ['E_SEMANTIC_201', ...at(source, '"./missing/SKILL.md"')],
    ]);
  });

  it('refuses the same unread path in brackets (E_SEMANTIC_165, an error)', () => {
    const source =
      'persona P {\n  intent: "x"\n  skills: ["./missing/SKILL.md"]\n}\n';
    const loaded = load('p2.pcl', source);
    expect(coded(errors(loaded))).toEqual([
      ['E_SEMANTIC_165', ...at(source, '"./missing/SKILL.md"')],
    ]);
  });

  it.each([
    ['"https://example.com/SKILL.md"', 'is a URL'],
    ['"/etc/skills/SKILL.md"', 'absolute path'],
    ['"skills/review.md"', 'neither an installed skill name'],
  ])(
    'refuses %s in brackets with referenceForm’s correction (E_SEMANTIC_165)',
    (written, words) => {
      const source = `persona P {\n  intent: "x"\n  skills: [${written}]\n}\n`;
      const loaded = load('f.pcl', source);
      expect(coded(errors(loaded))).toEqual([
        ['E_SEMANTIC_165', ...at(source, written)],
      ]);
      expect(errors(loaded)[0]!.message).toContain(words);
    }
  );

  it('refuses a name found nowhere, saying what was searched (E_SEMANTIC_165)', () => {
    const source = 'persona P {\n  intent: "x"\n  skills: [nowhere-skill]\n}\n';
    const loaded = load('n.pcl', source);
    expect(coded(errors(loaded))).toEqual([
      ['E_SEMANTIC_165', ...at(source, 'nowhere-skill')],
    ]);
    expect(errors(loaded)[0]!.message).toContain(
      'searched .claude/skills/nowhere-skill/SKILL.md and the standard library; no remote registry is configured in pcl.json'
    );
  });

  it('refuses "@org/…" in brackets with no registry configured (E_SEMANTIC_226)', () => {
    const source =
      'persona P {\n  intent: "x"\n  skills: ["@acme/skills/x"]\n}\n';
    const loaded = load('o.pcl', source);
    expect(coded(errors(loaded))).toEqual([
      ['E_SEMANTIC_226', ...at(source, '"@acme/skills/x"')],
    ]);
  });

  it('refuses a bracket reference with no project to read it from (compile, HTTP, registry)', () => {
    const result = compile(
      'persona P {\n  intent: "x"\n  skills: [python-basics]\n}\n'
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.map((e) => e.code)).toEqual(['E_SEMANTIC_165']);
    expect(result.error[0]!.message).toContain('no project to read it from');
  });

  it('holds the tool policy at the reference (ADR-009 D5)', () => {
    write(
      '.claude/skills/tooly/SKILL.md',
      skillMd('tooly', 'Use tools.', 'allowed-tools: Bash\n')
    );
    const source = `persona P {
  intent: "x"
  tools: { allowlist: [{ id: "Read", purpose: "read files" }] }
  skills: [tooly]
}
`;
    const loaded = load('t.pcl', source);
    expect(coded(errors(loaded))).toEqual([
      ['E_SEMANTIC_184', ...at(source, 'tooly', source.indexOf('skills'))],
    ]);
    expect(errors(loaded)[0]!.message).toContain(
      'remove tooly from skills: [ … ]'
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('D5 — project first, then the standard library', () => {
  it('lets a project skill hide the stdlib one, said (E_SEMANTIC_224)', async () => {
    install('go-expert', 'MARKER-LOCAL-GO');
    const source = 'persona P {\n  intent: "x"\n  skills: [go-expert]\n}\n';
    const loaded = load('g.pcl', source);
    expect(errors(loaded)).toEqual([]);
    expect(
      coded(warnings(loaded).filter((w) => w.code === 'E_SEMANTIC_224'))
    ).toEqual([['E_SEMANTIC_224', ...at(source, 'go-expert')]]);
    expect(await executedPrompt(loaded.program, 'P')).toContain(
      'MARKER-LOCAL-GO'
    );
  });

  it('says nothing when the install pin records the real stdlib text (R6b)', () => {
    const real = readFileSync(
      join(defaultStdlibDir(), 'languages', 'go-expert', 'SKILL.md'),
      'utf8'
    );
    write('.claude/skills/go-expert/SKILL.md', real);
    write(
      '.claude/skills/go-expert/.pcl-install.json',
      JSON.stringify({
        source: 'stdlib:languages/go-expert',
        sha256: canonicalSkillDigest(real),
      })
    );
    const loaded = load(
      'g2.pcl',
      'persona P {\n  intent: "x"\n  skills: [go-expert]\n}\n'
    );
    expect(errors(loaded)).toEqual([]);
    expect(warnings(loaded).filter((w) => w.code === 'E_SEMANTIC_224')).toEqual(
      []
    );
  });

  it('never believes a pin’s source text: a stdlib source with another digest warns (R6b)', () => {
    install('go-expert', 'A different text.', {
      source: 'stdlib:languages/go-expert',
    });
    const loaded = load(
      'g3.pcl',
      'persona P {\n  intent: "x"\n  skills: [go-expert]\n}\n'
    );
    expect(errors(loaded)).toEqual([]);
    expect(
      warnings(loaded).filter((w) => w.code === 'E_SEMANTIC_224')
    ).toHaveLength(1);
  });

  it('lets skill X from "name" find the standard library too (D5)', () => {
    const loaded = load(
      'from.pcl',
      'skill Go from "go-expert"\npersona P requires(Go) { intent: "x" }\n'
    );
    expect(errors(loaded)).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('R5 — the install pin is checked at load', () => {
  it('refuses a SKILL.md that no longer matches its pin (E_SEMANTIC_225), at the reference', () => {
    install('python-basics', 'original', { source: 'stdlib:x/python-basics' });
    write(
      '.claude/skills/python-basics/SKILL.md',
      skillMd('python-basics', 'tampered')
    );
    const source = 'persona P {\n  intent: "x"\n  skills: [python-basics]\n}\n';
    const loaded = load('pin.pcl', source);
    expect(coded(errors(loaded))).toEqual([
      ['E_SEMANTIC_225', ...at(source, 'python-basics')],
    ]);
    expect(errors(loaded)[0]!.message).toContain(
      'no longer matches its install pin'
    );
  });

  it('refuses the same for skill X from "name" (E_SEMANTIC_225)', () => {
    install('python-basics', 'original', { source: 'x' });
    write(
      '.claude/skills/python-basics/SKILL.md',
      skillMd('python-basics', 'tampered')
    );
    const source =
      'skill PB from "python-basics"\npersona P requires(PB) { intent: "x" }\n';
    const loaded = load('pin2.pcl', source);
    expect(coded(errors(loaded))).toEqual([
      ['E_SEMANTIC_225', ...at(source, '"python-basics"')],
    ]);
  });

  it('hashes the canonical text: a CRLF checkout of an LF-pinned file passes', () => {
    const lf = skillMd('python-basics', 'line one\nline two');
    write('.claude/skills/python-basics/SKILL.md', lf.replace(/\n/g, '\r\n'));
    write(
      '.claude/skills/python-basics/.pcl-install.json',
      JSON.stringify({
        source: 'x',
        sha256: createHash('sha256').update(lf).digest('hex'),
      })
    );
    const loaded = load(
      'crlf.pcl',
      'persona P {\n  intent: "x"\n  skills: [python-basics]\n}\n'
    );
    expect(errors(loaded)).toEqual([]);
  });

  it('refuses a malformed pin (E_SEMANTIC_225), never throwing', () => {
    install('python-basics', 'text');
    write('.claude/skills/python-basics/.pcl-install.json', '{ "source": 1 }');
    const source = 'persona P {\n  intent: "x"\n  skills: [python-basics]\n}\n';
    let loaded: Loaded | undefined;
    expect(() => {
      loaded = load('bad.pcl', source);
    }).not.toThrow();
    expect(coded(errors(loaded!))).toEqual([
      ['E_SEMANTIC_225', ...at(source, 'python-basics')],
    ]);
    expect(
      readInstalledPin(join(project, '.claude/skills/python-basics')).kind
    ).toBe('malformed');
  });

  // A host without the symlink privilege reports this test as skipped, never
  // as passed.
  it.skipIf(!CAN_SYMLINK)(
    'refuses a pin that is a symbolic link (E_SEMANTIC_225)',
    () => {
      install('python-basics', 'text');
      const elsewhere = write(
        'elsewhere.json',
        JSON.stringify({ source: 'x', sha256: 'f'.repeat(64) })
      );
      symlinkSync(
        elsewhere,
        join(project, '.claude/skills/python-basics/.pcl-install.json')
      );
      expect(
        readInstalledPin(join(project, '.claude/skills/python-basics'))
      ).toEqual({
        kind: 'malformed',
        reason: '.pcl-install.json is a link',
      });
      const loaded = load(
        'link.pcl',
        'persona P {\n  intent: "x"\n  skills: [python-basics]\n}\n'
      );
      expect(errors(loaded).map((e) => e.code)).toEqual(['E_SEMANTIC_225']);
    }
  );

  it('canonicalSkillDigest removes a BOM and turns CRLF into LF', () => {
    const lf = 'a\nb\n';
    const digest = createHash('sha256').update(lf).digest('hex');
    expect(canonicalSkillDigest(lf)).toBe(digest);
    expect(canonicalSkillDigest('\r\n'.length === 2 ? 'a\r\nb\r\n' : lf)).toBe(
      digest
    );
    expect(canonicalSkillDigest(`${String.fromCharCode(0xfeff)}a\nb\n`)).toBe(
      digest
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('D9 — one skill composed twice into one persona is refused', () => {
  it('a reference and a requires of the same SKILL.md', () => {
    install('python-basics', 'MARKER');
    const source = `skill PB from "python-basics"
persona P requires(PB) {
  intent: "x"
  skills: [python-basics]
}
`;
    const loaded = load('t1.pcl', source);
    expect(coded(errors(loaded))).toEqual([
      [
        'E_SEMANTIC_227',
        ...at(source, 'python-basics', source.indexOf('skills')),
      ],
    ]);
  });

  it('a reference repeated in the list', () => {
    install('python-basics', 'MARKER');
    const source =
      'persona P {\n  intent: "x"\n  skills: [python-basics, "python-basics"]\n}\n';
    const loaded = load('t2.pcl', source);
    expect(coded(errors(loaded))).toEqual([
      ['E_SEMANTIC_227', ...at(source, '"python-basics"')],
    ]);
  });

  it('a child recomposing by reference what its parent composes', () => {
    install('python-basics', 'MARKER');
    const source = `persona Base {
  intent: "x"
  skills: [python-basics]
}
persona Child extends Base {
  intent: "y"
  skills: [python-basics]
}
`;
    const loaded = load('t3.pcl', source);
    const second = source.indexOf('python-basics', source.indexOf('Child'));
    expect(coded(errors(loaded))).toEqual([
      ['E_SEMANTIC_227', second, second + 'python-basics'.length],
    ]);
    expect(errors(loaded)[0]!.message).toContain("inherited from 'Base'");
  });

  it('two personas composing one skill declare it once in the program', () => {
    install('python-basics', 'MARKER');
    const loaded = load(
      't4.pcl',
      'persona A { intent: "x" skills: [python-basics] }\npersona B { intent: "y" skills: [python-basics] }\n'
    );
    expect(errors(loaded)).toEqual([]);
    expect(
      loaded.program.statements.filter((s) => s.kind === 'SkillDeclaration')
    ).toHaveLength(1);
  });

  it('a declared skill named like nothing a path could be never collides', () => {
    install('python-basics', 'MARKER');
    const loaded = load(
      't5.pcl',
      'skill python_basics { instructions: "own" }\npersona P requires(python_basics) { intent: "x" skills: [python-basics] }\n'
    );
    expect(errors(loaded)).toEqual([]);
  });

  it('describing and referencing in one persona is the intended use', () => {
    install('python-basics', 'MARKER');
    const loaded = load(
      't6.pcl',
      'persona P {\n  intent: "x"\n  skills { "Python expertise" }\n  skills: [python-basics]\n}\n'
    );
    expect(errors(loaded)).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('D3 — a reference nobody desugared reaches no consumer', () => {
  const unresolved = (): AST.Program => {
    const parsed = parse(
      'persona P {\n  intent: "x"\n  skills: [python-basics]\n}\n'
    );
    if (!parsed.ok) throw new Error('parse');
    return parsed.value.program;
  };

  it('the runtime and the prompt builder refuse it, naming the two loaders', () => {
    const persona = unresolved().statements[0] as AST.PersonaDeclaration;
    const block = persona.body.members.find(
      (m) => m.kind === 'SkillBlock'
    ) as AST.SkillBlock;
    expect(() => assertNoSkillReference('P', block)).toThrow(
      /loadProgramFile\(\) returns, or compile\(source, \{ skillSources \}\)/
    );
  });

  // Vouched for by its host (ADR-080), so nothing but this guard refuses it.
  itByHost('Runtime.load refuses it, whatever vouched for the program', () => {
    expect(() => createRuntime({}).load(unresolved(), hostVouched())).toThrow(
      /still lists the skill reference python-basics in skills: \[ … \]/
    );
  });

  it('the Markdown target refuses it', () => {
    expect(() => generateMarkdown(unresolved())).toThrow(/skills: \[ … \]/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('D10 — both roles written and read back (ADR-006)', () => {
  const SOURCE = `persona P {
  intent: "x"
  skills { "Python expertise" }
  skills: [python-basics, "stdlib/languages/go-expert"]
}
`;

  it.each(['json', 'yaml'] as const)(
    'reaches a fixed point in %s',
    (format) => {
      install('python-basics', 'MARKER');
      const loaded = load('fp.pcl', SOURCE);
      expect(errors(loaded)).toEqual([]);
      const first = generate(loaded.declared, { target: format });
      const doc = write(`fp.${format}`, first);
      const again = loadProgramFile(doc, first);
      expect(errors(again)).toEqual([]);
      expect(generate(again.declared, { target: format })).toBe(first);
      if (format === 'json') {
        expect(JSON.parse(first).personas.P.skills).toEqual([
          'Python expertise',
          { skill: 'python-basics' },
          { skill: 'stdlib/languages/go-expert' },
        ]);
      }
    }
  );

  it('documents a reference in Markdown by what it was written and what it read', () => {
    install('python-basics', 'MARKER');
    const loaded = load('md.pcl', SOURCE);
    expect(errors(loaded)).toEqual([]);
    const markdown = generate(loaded.program, { target: 'markdown' });
    expect(markdown).toContain(
      '**Requires:** python-basics — composed from .claude/skills/python-basics/SKILL.md, stdlib/languages/go-expert — composed from stdlib/languages/go-expert/SKILL.md'
    );
    expect(markdown).toContain('- Python expertise');
  });

  it('reads an object with the single key skill as a reference, refuses any other object', () => {
    const ok = parseSource(
      '{"personas":{"P":{"intent":"x","skills":[{"skill":"python-basics"}]}}}',
      {
        format: 'json',
      }
    );
    if (!ok.ok) throw new Error('parseSource');
    expect(ok.value.errors).toEqual([]);
    const persona = ok.value.program.statements[0] as AST.PersonaDeclaration;
    const block = persona.body.members.find(
      (m) => m.kind === 'SkillBlock'
    ) as AST.SkillBlock;
    expect(block.items).toEqual([
      expect.objectContaining({
        kind: 'SkillReference',
        specifier: 'python-basics',
        quoted: false,
      }),
    ]);
    const bad = parseSource(
      '{"personas":{"P":{"intent":"x","skills":[{"skill":"a","extra":1}]}}}',
      { format: 'json' }
    );
    if (!bad.ok) throw new Error('parseSource');
    expect(bad.value.errors.map((e) => e.code)).toContain('E_PARSE_012');
  });

  it('judges a document reference like a written one (E_SEMANTIC_222 on a description)', () => {
    const doc = write(
      'd.json',
      '{"personas":{"P":{"intent":"x","skills":[{"skill":"Python expertise"}]}}}'
    );
    const loaded = loadProgramFile(doc, readFileSync(doc, 'utf8'));
    expect(errors(loaded).map((e) => e.code)).toEqual(['E_SEMANTIC_222']);
  });
});

describe('the resolver of one file is read once per specifier', () => {
  it('answers a repeated specifier from its cache, with digest and provenance', () => {
    install('python-basics', 'MARKER');
    const host = skillSourcesFor(join(project, 'x.pcl'));
    const first = host.resolver.resolve('python-basics');
    const second = host.resolver.resolve('python-basics');
    expect(first).toBe(second);
    expect(first.ok && first.skill.provenance).toBe(
      '.claude/skills/python-basics/SKILL.md'
    );
    expect(first.ok && first.skill.digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('analysis alone never resolves: without a resolver it refuses (pure analyzer)', () => {
    const parsed = parse(
      'persona P {\n  intent: "x"\n  skills: [python-basics]\n}\n'
    );
    if (!parsed.ok) throw new Error('parse');
    const analysis = analyze(parsed.value.program);
    if (!analysis.ok) throw new Error('analyze');
    expect(analysis.value.errors.map((e) => e.code)).toEqual([
      'E_SEMANTIC_165',
    ]);
  });
});
