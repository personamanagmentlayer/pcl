/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a module crosses a file by `import`, its members by path (ADR-041 D8)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A file is crossed by `import` (ADR-037): it is a location. A module is a name
 * boundary inside a loaded program: an exported module is imported, and its
 * members are named by path — never imported by name, which would give a
 * member a local name other than the one it runs under (ADR-037 D1).
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as AST from '../../src/ast';
import { resolveNamedValues } from '../../src/compose/named-values';
import { ScriptedProvider } from '../../src/eval/scripted-provider';
import {
  loadProgramFile,
  type LoadedProgram,
} from '../../src/loader/program-loader';
import { createRuntime } from '../../src/runtime';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pcl-module-import-'));
  writeFileSync(
    join(root, 'pcl.json'),
    JSON.stringify({ name: 'p', version: '1.0.0' })
  );
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function write(relative: string, text: string): string {
  const path = join(root, relative);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
  return path;
}

function load(relative: string, text: string): LoadedProgram {
  return loadProgramFile(write(relative, text), text, { display: relative });
}

/** Every error of the closure, as `file: code text`. */
function errorsOf(loaded: LoadedProgram): string[] {
  return loaded.files.flatMap((file) =>
    file.errors.map(
      (error) =>
        `${file.display}: ${error.code} ${file.source.slice(
          error.span!.start.offset,
          error.span!.end.offset
        )}`
    )
  );
}

const LIB = `export module Review {
  export persona Critic { intent: "Find the weak argument" }
  persona Helper { intent: "Private to Review" }
}
`;

describe('scenario 19 — import the module, name the member by path', () => {
  it('checks, loads, and the team runs with the member', async () => {
    write('lib.pcl', LIB);
    const loaded = load(
      'main.pcl',
      'import { Review } from "./lib.pcl"\nteam Board { members: [Review::Critic] }\n'
    );
    expect(errorsOf(loaded)).toEqual([]);

    const runtime = createRuntime();
    runtime.setDefaultProvider(
      new ScriptedProvider({ script: { '*': [{ content: 'weak point' }] } })
    );
    runtime.load(loaded.program);
    expect(
      runtime
        .getTeam('Board')!
        .getState()
        .members.map((member) => member.name)
    ).toEqual(['Review::Critic']);
    expect(runtime.activate('Review::Critic').ok).toBe(true);
    const answer = await runtime.sendToTeam('Board', 'review this');
    if (!answer.ok) throw answer.error;
    expect(answer.value.content).toContain('weak point');
  });

  it('refuses a member the imported module does not export (E_SEMANTIC_137)', () => {
    write('lib.pcl', LIB);
    const loaded = load(
      'main.pcl',
      'import { Review } from "./lib.pcl"\nteam Board { members: [Review::Helper] }\n'
    );
    expect(errorsOf(loaded)).toEqual([
      'main.pcl: E_SEMANTIC_137 Review::Helper',
    ]);
  });
});

describe('a member of an imported module resolves its own names in its file', () => {
  it('its parent, private to the module, is found where the member is declared', () => {
    write(
      'lib.pcl',
      `export module Review {
  persona Base { intent: "base" tone: formal }
  export persona Critic extends Base { intent: "Find the weak argument" }
}
`
    );
    const loaded = load(
      'main.pcl',
      'import { Review } from "./lib.pcl"\nteam Board { members: [Review::Critic] }\npersona Child extends Review::Critic { intent: "c" }\n'
    );
    expect(errorsOf(loaded)).toEqual([]);

    const runtime = createRuntime();
    runtime.load(loaded.program);
    const child = runtime.getPersona('Child')!.getState() as unknown as {
      config: { tone?: string };
    };
    expect(child.config.tone).toBe('formal');
  });
});

describe('scenario 20 — a module member is not imported by name', () => {
  it('is E_SEMANTIC_113, naming the module and the import that works', () => {
    write('lib.pcl', LIB);
    const loaded = load(
      'main.pcl',
      'import { Critic } from "./lib.pcl"\npersona P { intent: "p" }\n'
    );
    expect(errorsOf(loaded)).toEqual(['main.pcl: E_SEMANTIC_113 Critic']);
    const message = loaded.entry.errors[0]!.message;
    expect(message).toContain(
      "'Critic' is declared in module Review of lib.pcl"
    );
    expect(message).toContain('import { Review } from');
    expect(message).toContain('name it Review::Critic');
  });
});

describe('scenario 21 — a module that is not exported is not importable', () => {
  it('is E_SEMANTIC_113, unchanged', () => {
    write(
      'lib.pcl',
      'module Review { export persona Critic { intent: "c" } }\n'
    );
    const loaded = load(
      'main.pcl',
      'import { Review } from "./lib.pcl"\npersona P { intent: "p" }\n'
    );
    expect(errorsOf(loaded)).toEqual(['main.pcl: E_SEMANTIC_113 Review']);
  });
});

describe('scenario 22 — one top-level namespace across a closure', () => {
  it('two files declaring module Review is E_SEMANTIC_115, unchanged', () => {
    write('lib.pcl', `${LIB}export persona Top { intent: "t" }\n`);
    const loaded = load(
      'main.pcl',
      'import { Top } from "./lib.pcl"\nmodule Review { persona Other { intent: "o" } }\n'
    );
    expect(errorsOf(loaded)).toEqual(['main.pcl: E_SEMANTIC_115 Review']);
  });

  it('a module imported and declared again is the duplicate it always was (E_SEMANTIC_104)', () => {
    write('lib.pcl', LIB);
    const loaded = load(
      'main.pcl',
      'import { Review } from "./lib.pcl"\nmodule Review { persona Other { intent: "o" } }\n'
    );
    expect(errorsOf(loaded)).toEqual(['main.pcl: E_SEMANTIC_104 Review']);
  });
});

describe('ADR-041 A — an imported module’s enum member, named by its path in a value', () => {
  const ENUM_LIB = (exported: boolean) =>
    `export module Review {\n  ${exported ? 'export ' : ''}enum Channel { Email, Sms = "text" }\n}\n`;
  const MAIN =
    'import { Review } from "./lib.pcl"\npersona A { intent: "a" }\nworkflow W {\n  input: { c: String }\n  when: input.c == Review::Channel.Sms\n  steps: A\n}\n';

  it('I1 — checks, and the loaded program carries the literal for the path', () => {
    write('lib.pcl', ENUM_LIB(true));
    const loaded = load('main.pcl', MAIN);
    expect(errorsOf(loaded)).toEqual([]);

    // `loaded.program` is the loaded form: the path is its literal there.
    const workflow = loaded.program.statements.find(
      (s): s is AST.WorkflowDeclaration => s.kind === 'WorkflowDeclaration'
    )!;
    const when = workflow.body.members.find(
      (m): m is AST.WorkflowConditionDeclaration =>
        m.kind === 'WorkflowConditionDeclaration'
    )!.condition as AST.BinaryExpression;
    expect(when.right).toMatchObject({ kind: 'StringLiteral', value: 'text' });
    expect(resolveNamedValues(loaded.program)).toBe(loaded.program);

    const runtime = createRuntime();
    expect(() => runtime.load(loaded.program)).not.toThrow();
  });

  it('I2 — an enum Review does not export is E_SEMANTIC_137 in main.pcl', () => {
    write('lib.pcl', ENUM_LIB(false));
    const loaded = load('main.pcl', MAIN);
    expect(errorsOf(loaded)).toEqual([
      'main.pcl: E_SEMANTIC_137 Review::Channel',
    ]);
  });
});
