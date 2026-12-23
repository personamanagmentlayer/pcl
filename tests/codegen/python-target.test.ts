/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the `python` target writes a program's types, and nothing else (ADR-073 D5)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Every row of D5 amended's table, the two `TypedDict` forms, the enum as its
 * member names with `EValues` beside it (ADR-043 A1, M6), each refusal with
 * its code, byte determinism, the type-surface digest, and `pcl gen -t
 * python` end to end. Whether the module type-checks is proven on the Python
 * side (`sdk/python/tests/test_generated_module_typing.py`, mypy --strict).
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { execFile } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type * as AST from '../../src/ast';
import { generate } from '../../src/codegen';
import {
  generatePython,
  pythonModuleName,
  PythonTargetError,
} from '../../src/codegen/targets/python';
import {
  readTypeSurface,
  typeSurfaceDigest,
} from '../../src/compose/type-surface';
import { transpile } from '../../src';
import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import { ErrorCode } from '../../src/types';

const OPTIONS = { module: 'app', entry: 'app.pcl', engineVersion: '9.9.9' };

/** A program that parses and, unless `checked` is false, analyses clean. */
function program(source: string, checked = true): AST.Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  if (checked) {
    const analysis = analyze(parsed.value.program);
    if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
    expect(analysis.value.errors.map((error) => error.message)).toEqual([]);
  }
  return parsed.value.program;
}

function py(source: string, checked = true): string {
  return generatePython(program(source, checked), OPTIONS);
}

/**
 * The lines of the top-level statement that starts with `start`: its
 * indented body (blank lines inside it kept) and a closing `)` or `]`.
 */
function block(text: string, start: string): string[] {
  const lines = text.split('\n');
  const at = lines.findIndex((line) => line.startsWith(start));
  expect(at, `no line starts with ${start}`).toBeGreaterThanOrEqual(0);
  let end = at + 1;
  while (end < lines.length) {
    const line = lines[end]!;
    if (line.startsWith(' ') || line === ')' || line === ']' || line === '}') {
      end += 1;
      continue;
    }
    if (line === '' && (lines[end + 1] ?? '').startsWith(' ')) {
      end += 1;
      continue;
    }
    break;
  }
  return lines.slice(at, end);
}

function refusal(run: () => unknown): PythonTargetError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(PythonTargetError);
    return error as PythonTargetError;
  }
  throw new Error('expected a refusal');
}

const PERSONA = 'persona Helper {\n  intent: "help"\n}\n';

// ─────────────────────────────────────────────────────────────────────────────

describe('python target: the type table (D5 amended)', () => {
  it('writes String, Int, Float and Bool as str, int, float and bool', () => {
    expect(
      block(py('type S = { s: String, i: Int, f: Float, b: Bool }'), 'class S(')
    ).toEqual([
      'class S(TypedDict):',
      '    s: str',
      '    i: int',
      '    f: float',
      '    b: bool',
    ]);
  });

  it('writes a literal set as one Literal, true as True', () => {
    expect(py('type P = "a" | 1 | true')).toContain(
      'type P = Literal["a", 1, True]'
    );
  });

  it("writes an enum as its member names, and EValues as each name's value, mixed", () => {
    const text = py(
      'enum Channel { Email, Sms = "text", Fax = 3, Pager = true }'
    );
    expect(text).toContain(
      'type Channel = Literal["Email", "Sms", "Fax", "Pager"]'
    );
    expect(
      block(text, 'class ChannelValues:').filter((line) =>
        line.includes('Final')
      )
    ).toEqual([
      '    Email: Final = "Email"',
      '    Sms: Final = "text"',
      '    Fax: Final = 3',
      '    Pager: Final = True',
    ]);
    expect(text).not.toContain('ChannelMembers');
  });

  it("types a persona's args by member names, optional when the parameter has a default", () => {
    const text =
      py(`enum Rigor { Quick = "a quick pass", Audit = "a line-by-line audit" }
enum Region { Eu = "eu", Us = "us" }
persona Reviewer {
  param rigor: Rigor
  param region: Region = Region.Eu
  intent: \`Review with \${rigor} in \${region}\`
}
`);
    expect(block(text, 'class ReviewerArgs(')).toEqual([
      'class ReviewerArgs(TypedDict):',
      '    region: NotRequired[Literal["Eu", "Us"]]',
      '    rigor: Literal["Quick", "Audit"]',
    ]);
    expect(text).toContain(
      'REVIEWER: Final[pcl_sdk.Persona[ReviewerArgs]] = pcl_sdk.Persona("Reviewer")'
    );
  });

  it('writes a governed argument as str, a Port as int', () => {
    const text = py(`capability fetch {
  input { url: Url, port: Port }
  output { body: String }
}
`);
    expect(block(text, 'class fetchInput(')).toEqual([
      'class fetchInput(TypedDict):',
      '    url: str',
      '    port: int',
    ]);
  });

  it('writes Array<T> and Set<T> both as list[T]: a frozenset would merge 1 and true', () => {
    const text = py('type L = { a: Array<String>, s: Set<Int | Bool> }');
    expect(block(text, 'class L(')).toEqual([
      'class L(TypedDict):',
      '    a: list[str]',
      '    s: list[int | bool]',
    ]);
  });

  it('writes the four cases of ? and Option exactly', () => {
    expect(
      block(
        py('type O = { a: Int, b?: Int, c: Option<Int>, d?: Option<Int> }'),
        'class O('
      )
    ).toEqual([
      'class O(TypedDict):',
      '    a: int',
      '    b: NotRequired[int]',
      '    c: int | None',
      '    d: NotRequired[int | None]',
    ]);
  });

  it('writes Tuple, Map<String, V>, Map<E, V> and Result', () => {
    const text = py(`enum Lang { Python, Go }
type T = Tuple<String, Int>
type M = Map<String, Int>
type K = Map<Lang, Int>
type Q = Map<"a" | "b", Int>
type R = Result<Int, String>
`);
    expect(text).toContain('type T = tuple[str, int]');
    expect(text).toContain('type M = dict[str, int]');
    expect(text).toContain('type K = dict[Lang, int]');
    expect(text).toContain('type Q = dict[Literal["a", "b"], int]');
    expect(text).toContain('type R = pcl_sdk.Ok[int] | pcl_sdk.Err[str]');
  });

  it('writes a union of objects as a union of TypedDicts, each nested object named by its path', () => {
    const text = py('type U = { a: Int } | { b: String }');
    expect(text).toContain('type U = U_0 | U_1');
    expect(block(text, 'class U_0(')).toEqual([
      'class U_0(TypedDict):',
      '    a: int',
    ]);
    expect(block(text, 'class U_1(')).toEqual([
      'class U_1(TypedDict):',
      '    b: str',
    ]);
  });

  it('merges an intersection of objects into one TypedDict, aliases followed', () => {
    const text = py(`type Named = { name: String, id: Int }
type Aged = { age: Int, id: Int }
type Person = Named & Aged
`);
    expect(block(text, 'class Person(')).toEqual([
      'class Person(TypedDict):',
      '    name: str',
      '    id: int',
      '    age: int',
    ]);
  });

  it('quotes a reference to a declaration, so a forward one and a recursive one evaluate', () => {
    // A recursive alias is refused by the analyzer (E_SEMANTIC_107); the
    // target still writes one it is handed as a forward reference.
    const text = py('type Node = { value: Int, next: Option<Node> }', false);
    expect(block(text, 'class Node(')).toEqual([
      'class Node(TypedDict):',
      '    value: int',
      '    next: "Node | None"',
    ]);
    const forward = py('type A = { b: B }\ntype B = { c: Int }');
    expect(block(forward, 'class A(')).toEqual([
      'class A(TypedDict):',
      '    b: "B"',
    ]);
  });

  it('writes a generic alias as a generic class or a generic type statement, its default kept', () => {
    const text = py(`type Box<T = Int> = { value: T, meta: { tag: T } }
type Pairs<T> = Array<Tuple<T, T>>
type Uses = { b: Box<String>, d: Box }
`);
    expect(block(text, 'class Box[')).toEqual([
      'class Box[T = int](TypedDict):',
      '    value: T',
      '    meta: "Box_meta[T]"',
    ]);
    expect(block(text, 'class Box_meta[')).toEqual([
      'class Box_meta[T = int](TypedDict):',
      '    tag: T',
    ]);
    expect(text).toContain('type Pairs[T] = list[tuple[T, T]]');
    expect(block(text, 'class Uses(')).toEqual([
      'class Uses(TypedDict):',
      '    b: "Box[str]"',
      '    d: "Box[int]"',
    ]);
  });

  it('writes Any, Unknown and an undeclared workflow output as pcl_sdk.JsonValue, never typing.Any', () => {
    const text = py(`type A = { x: Any, y: Unknown }
${PERSONA}
workflow Echo {
  input: String
  steps: Helper
}
`);
    expect(block(text, 'class A(')).toEqual([
      'class A(TypedDict):',
      '    x: pcl_sdk.JsonValue',
      '    y: pcl_sdk.JsonValue',
    ]);
    expect(text).toContain('type EchoInput = str');
    expect(text).toContain('type EchoOutput = pcl_sdk.JsonValue');
    expect(text).not.toMatch(/\bAny\b/);
  });

  it('types a workflow end with the enum by its names, and its handle with both ends', () => {
    const text = py(`enum Rigor { Quick = "q", Audit = "a" }
${PERSONA}
workflow Triage {
  input: { rigor: Rigor }
  output: { done: Bool }
  steps: Helper
}
`);
    expect(block(text, 'class TriageInput(')).toEqual([
      'class TriageInput(TypedDict):',
      '    rigor: "Rigor"',
    ]);
    expect(text).toContain(
      'TRIAGE: Final[pcl_sdk.Workflow[TriageInput, TriageOutput]] = pcl_sdk.Workflow("Triage")'
    );
  });
});

describe('python target: TypedDict class or functional form', () => {
  it('uses the functional form for a keyword, a quoted and a __-prefixed key, keys verbatim', () => {
    const text = py(`${PERSONA}
workflow W {
  input: { "class": Int, "first-name"?: String, __hidden: Bool, plain: Int }
  steps: Helper
}
`);
    expect(block(text, 'WInput = TypedDict(')).toEqual([
      'WInput = TypedDict(',
      '    "WInput",',
      '    {',
      '        "class": int,',
      '        "first-name": NotRequired[str],',
      '        "__hidden": bool,',
      '        "plain": int,',
      '    },',
      ')',
    ]);
  });

  it('uses the functional form for a __-prefixed key alone: a class body would mangle it', () => {
    expect(
      block(py('type H = { __hidden: Bool, plain: Int }'), 'H = TypedDict(')
    ).toEqual([
      'H = TypedDict(',
      '    "H",',
      '    {',
      '        "__hidden": bool,',
      '        "plain": int,',
      '    },',
      ')',
    ]);
  });

  it('keeps the class form for builtins and soft keywords: id, type, match', () => {
    expect(
      block(py('type T = { id: Int, type: String, match: Bool }'), 'class T(')
    ).toEqual([
      'class T(TypedDict):',
      '    id: int',
      '    type: str',
      '    match: bool',
    ]);
  });
});

describe('python target: names', () => {
  it('joins a module path with __ and gives a keyword or an imported name a final _', () => {
    const text = py(`module Review {
  export type Report = { body: String }
}
type None = { a: Int }
type Literal = { b: Int }
`);
    expect(text).toContain('class Review__Report(TypedDict):');
    expect(text).toContain('class None_(TypedDict):');
    expect(text).toContain('class Literal_(TypedDict):');
    expect(text).toContain('"Review__Report": "Review::Report",');
    expect(text).toContain('"None_": "None",');
  });

  it("names a capability's handler protocols, both colours, and keys Capabilities by run key", () => {
    const text = py(`capability search {
  input { query: String }
  output { hits: Array<String> }
}
module Tools {
  export capability lookup {
    input { key: String }
    output { value: String }
  }
}
`);
    expect(block(text, 'class searchHandler(')).toEqual([
      'class searchHandler(Protocol):',
      '    """The handler of capability search, as a coroutine."""',
      '',
      '    async def __call__(self, args: searchInput, context: pcl_sdk.CapabilityContext, /) -> searchOutput: ...',
    ]);
    expect(text).toContain(
      '    def __call__(self, args: Tools__lookupInput, context: pcl_sdk.CapabilityContext, /) -> Tools__lookupOutput: ...'
    );
    expect(block(text, 'Capabilities = TypedDict(')).toEqual([
      'Capabilities = TypedDict(',
      '    "Capabilities",',
      '    {',
      '        "Tools::lookup": Tools__lookupHandler,',
      '        "search": searchHandler,',
      '    },',
      ')',
    ]);
    expect(text).toContain('        "search": searchSyncHandler,');
  });

  it('writes handles for templates and teams, and a sorted __all__', () => {
    const text = py(`persona Concierge {
  slot customer: Name(max: 48)
  intent: \`Assist \${customer}\`
}
${PERSONA}
team Desk { members: [Helper] }
`);
    expect(block(text, 'class ConciergeSlots(')).toEqual([
      'class ConciergeSlots(TypedDict):',
      '    customer: str',
    ]);
    expect(text).toContain(
      'CONCIERGE: Final[pcl_sdk.Template[ConciergeSlots]] = pcl_sdk.Template("Concierge")'
    );
    expect(text).toContain('DESK: Final[pcl_sdk.Team] = pcl_sdk.Team("Desk")');
    const all = block(text, '__all__ = [')
      .slice(1, -1)
      .map((line) => line.trim().replace(/[",]/g, ''));
    expect(all).toEqual([...all].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    expect(all).toContain('PROGRAM');
  });

  it('imports pcl_sdk and typing only, and states the entry, the engine and the digest', () => {
    const source = `type A = { a: Int }\n${PERSONA}`;
    const text = py(source);
    const imports = text
      .split('\n')
      .filter((line) => /^(import|from) /.test(line));
    expect(imports).toEqual([
      'from typing import Final, Mapping, TypedDict',
      'import pcl_sdk',
    ]);
    const digest = typeSurfaceDigest(readTypeSurface(program(source)));
    expect(text).toContain(`# Type surface: ${digest}`);
    expect(block(text, 'PROGRAM: ')).toEqual(
      expect.arrayContaining([
        '    entry="app.pcl",',
        `    surface="${digest}",`,
      ])
    );
  });
});

describe('python target: refusals, each with its code', () => {
  it('E_CODEGEN_001: a capability Search and a type SearchInput, naming both', () => {
    const error = refusal(() =>
      py(`type searchInput = { a: Int }
capability search {
  input { q: String }
  output { r: String }
}
`)
    );
    expect(error.code).toBe(ErrorCode.CODEGEN_PYTHON_NAME_COLLISION);
    expect(error.message).toContain('the arguments of capability search');
    expect(error.message).toContain('type searchInput');
    expect(error.span?.start.line).toBe(2);
  });

  it('E_CODEGEN_001: A::B and A__B, and class and class_', () => {
    const modules = refusal(() =>
      py(
        'module A {\n  export type B = { x: Int }\n}\ntype A__B = { y: Int }\n'
      )
    );
    expect(modules.code).toBe(ErrorCode.CODEGEN_PYTHON_NAME_COLLISION);
    expect(modules.message).toMatch(
      /type A__B and type A::B|type A::B and type A__B/
    );

    const keyword = refusal(() =>
      py('type None = { a: Int }\ntype None_ = { b: Int }\n')
    );
    expect(keyword.code).toBe(ErrorCode.CODEGEN_PYTHON_NAME_COLLISION);
    expect(keyword.message).toContain('None_');
  });

  it('E_CODEGEN_001: a declaration taking a name the module defines', () => {
    const error = refusal(() => py('type Capabilities = { a: Int }'));
    expect(error.code).toBe(ErrorCode.CODEGEN_PYTHON_NAME_COLLISION);
    expect(error.message).toContain("the module's own Capabilities");
  });

  it('E_CODEGEN_002: a field both sides of an intersection type differently, named', () => {
    const error = refusal(() =>
      py('type A = { x: Int }\ntype B = { x: String }\ntype C = A & B\n')
    );
    expect(error.code).toBe(ErrorCode.CODEGEN_PYTHON_INTERSECTION);
    expect(error.message).toContain('field "x"');
    expect(error.span?.start.line).toBe(3);
  });

  it('E_CODEGEN_002: an intersection of something other than objects', () => {
    const error = refusal(() =>
      py('type A = { x: Int }\ntype C = A & String\n')
    );
    expect(error.code).toBe(ErrorCode.CODEGEN_PYTHON_INTERSECTION);
    expect(error.message).toContain('intersects a String');
    // The engine checks an object and a Map of one intersection apart, each
    // strictly: no one TypedDict is that type.
    const map = refusal(() => py('type I = { a: Int } & Map<String, Int>'));
    expect(map.code).toBe(ErrorCode.CODEGEN_PYTHON_INTERSECTION);
    expect(map.message).toContain('intersects a map');
  });

  it('E_CODEGEN_003: a non-integer number literal, fields beside an index type, a generic functional record', () => {
    // The parser refuses a float literal type; an AST built by hand reaches
    // the target with one, and is refused rather than written as Literal[1.5].
    const built = structuredClone(program('type F = 1 | 2'));
    const union = (built.statements[0] as AST.TypeDeclaration)
      .type as AST.UnionType;
    ((union.types[0] as AST.LiteralType).literal as { value: number }).value =
      1.5;
    const float = refusal(() => generatePython(built, OPTIONS));
    expect(float.code).toBe(ErrorCode.CODEGEN_PYTHON_TYPE_UNSPELLABLE);
    expect(float.message).toContain('1.5');

    // An index type has no source spelling (Map<String, V> is the one); an
    // AST built by hand may hold one beside fields.
    const object = structuredClone(program('type I = { a: Int, b: Int }'));
    const shape = (object.statements[0] as AST.TypeDeclaration)
      .type as AST.ObjectType;
    const second = shape.members[1] as AST.PropertySignature;
    (shape.members as AST.ObjectTypeMember[])[1] = {
      kind: 'IndexSignature',
      readonly: false,
      parameter: null as unknown as AST.Parameter,
      type: second.type,
      span: second.span,
    } as AST.IndexSignature;
    const indexed = refusal(() => generatePython(object, OPTIONS));
    expect(indexed.code).toBe(ErrorCode.CODEGEN_PYTHON_TYPE_UNSPELLABLE);
    expect(indexed.message).toContain('fields and an index type');

    const generic = refusal(() => py('type G<T> = { "x-y": T }'));
    expect(generic.code).toBe(ErrorCode.CODEGEN_PYTHON_TYPE_UNSPELLABLE);
    expect(generic.message).toContain('functional TypedDict form');
  });

  it('E_CODEGEN_003: an enum member Python would mangle', () => {
    const error = refusal(() => py('enum E { __x, y }'));
    expect(error.code).toBe(ErrorCode.CODEGEN_PYTHON_TYPE_UNSPELLABLE);
    expect(error.message).toContain('__x');
  });

  it('E_CODEGEN_004: a fn, which the engine never loads for a Python host', () => {
    const error = refusal(() =>
      py(
        `persona P {
  intent: "x"
  fn search(q: String) -> { hits: Array<String> }
}
`,
        false
      )
    );
    expect(error.code).toBe(ErrorCode.CODEGEN_PYTHON_FN_REFUSED);
    expect(error.message).toContain('fn search');
    expect(error.message).toContain('capability');
  });

  it('E_CODEGEN_005: a module name that is no identifier, a keyword, or typing', () => {
    expect(pythonModuleName('out/my_app.py')).toBe('my_app');
    expect(pythonModuleName('C:\\x\\triage.pcl')).toBe('triage');
    for (const name of [
      'my-app.py',
      '1app.py',
      'class.py',
      'typing.py',
      'pcl_sdk.py',
      'é.py',
    ]) {
      const error = refusal(() => pythonModuleName(name));
      expect(error.code).toBe(ErrorCode.CODEGEN_PYTHON_MODULE_NAME);
    }
  });

  it('generate() refuses the python target without a module and an entry, rather than inventing them', () => {
    expect(() => generate(program(PERSONA), { target: 'python' })).toThrow(
      /needs \{ python: \{ module, entry \} \}/
    );
    expect(
      generate(program(PERSONA), { target: 'python', python: OPTIONS })
    ).toBe(py(PERSONA));
  });

  it("transpile() keeps the target's code", () => {
    const result = transpile(
      'type None = { a: Int }\ntype None_ = { b: Int }\n',
      {
        target: 'python',
        python: OPTIONS,
      }
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.map((error) => error.code)).toEqual([
      ErrorCode.CODEGEN_PYTHON_NAME_COLLISION,
    ]);
  });
});

describe('python target: determinism and the type-surface digest', () => {
  const SOURCE = readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      '../../sdk/python/tests/fixtures/typed_program.pcl'
    ),
    'utf8'
  );

  it('writes the same bytes on every generation', () => {
    expect(py(SOURCE)).toBe(py(SOURCE));
  });

  it('writes the same module and digest whatever order the file declares in', () => {
    const a = 'type A = { a: Int }\ntype B = { b: String }\n';
    const b = 'type B = { b: String }\ntype A = { a: Int }\n';
    expect(py(a)).toBe(py(b));
  });

  it('keeps the digest for an unchanged surface, and changes it when a type changes', () => {
    const digest = (source: string): string =>
      typeSurfaceDigest(readTypeSurface(program(source)));
    const base = digest('type A = { a: Int }');
    expect(digest('type A = { a: Int }')).toBe(base);
    expect(base).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(digest('type A = { a: String }')).not.toBe(base);
    expect(digest('type A = { a?: Int }')).not.toBe(base);
    expect(digest('enum E { X = "1" }')).not.toBe(digest('enum E { X = "2" }'));
    // A prompt change is not a type change.
    expect(digest(`${PERSONA}`)).toBe(
      digest(PERSONA.replace('"help"', '"assist"'))
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const TSX = resolve(ROOT, 'node_modules/tsx/dist/cli.mjs');
const TIMEOUT = 120_000;

function cli(
  cwd: string,
  ...args: string[]
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [TSX, CLI, ...args, '--no-color'],
      { cwd, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code =
          error && typeof (error as { code?: unknown }).code === 'number'
            ? ((error as { code?: number }).code as number)
            : error
              ? 1
              : 0;
        done({ code, stdout, stderr });
      }
    );
  });
}

describe('pcl gen -t python, end to end', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pcl-gen-python-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(
    join(dir, 'pcl.json'),
    JSON.stringify({ name: 'probe', version: '1.0.0' })
  );
  const file = join(dir, 'src', 'triage.pcl');
  writeFileSync(file, `enum Rigor { Quick = "q", Audit = "a" }\n${PERSONA}`);

  it(
    'writes the module to -o, named after it, the entry relative to the project',
    async () => {
      const out = join(dir, 'gen', 'triage_types.py');
      const run = await cli(dir, 'gen', file, '-t', 'python', '-o', out);
      expect(run.stderr).toBe('');
      expect(run.code).toBe(0);
      const text = readFileSync(out, 'utf8');
      expect(text).toContain('# Module: triage_types');
      expect(text).toContain('    entry="src/triage.pcl",');
      expect(text).toContain('type Rigor = Literal["Quick", "Audit"]');
    },
    TIMEOUT
  );

  it(
    'names the module after the source on stdout',
    async () => {
      const run = await cli(dir, 'gen', file, '-t', 'python');
      expect(run.code).toBe(0);
      expect(run.stdout).toContain('# Module: triage');
    },
    TIMEOUT
  );

  it(
    'refuses an output name that is no Python identifier, with E_CODEGEN_005, writing nothing',
    async () => {
      const out = join(dir, 'gen', 'triage-types.py');
      const run = await cli(dir, 'gen', file, '-t', 'python', '-o', out);
      expect(run.code).toBe(1);
      expect(run.stderr).toContain('E_CODEGEN_005');
      expect(existsSync(out)).toBe(false);
    },
    TIMEOUT
  );

  it(
    'pcl build --target python writes <name>.py',
    async () => {
      const project = mkdtempSync(join(tmpdir(), 'pcl-build-python-'));
      mkdirSync(join(project, 'src'));
      writeFileSync(join(project, 'src', 'desk.pcl'), PERSONA);
      writeFileSync(
        join(project, 'pcl.json'),
        JSON.stringify({
          name: 'probe',
          version: '1.0.0',
          build: { targets: ['python'] },
        })
      );
      const run = await cli(project, 'build');
      expect(run.code).toBe(0);
      const text = readFileSync(join(project, 'dist', 'desk.py'), 'utf8');
      expect(text).toContain(
        'HELPER: Final[pcl_sdk.Persona[HelperArgs]] = pcl_sdk.Persona("Helper")'
      );
      expect(text).toContain('    entry="src/desk.pcl",');
    },
    TIMEOUT
  );
});
