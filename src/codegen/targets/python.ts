/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The `python` target: a program's types for a Python host (ADR-073 D5 amended)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `pcl gen -t python` writes one module per program — the entry file and its
 * imports, as the loader loads them — holding the program's **types only**:
 * the records, enums and handler protocols a Python host writes against, and
 * the handles (`PROGRAM`, one per persona, workflow, team and template) that
 * carry them to `pcl_sdk`. No contract, no prompt, no logic, no validation:
 * the one engine validates every value, and Python re-implements none of PCL
 * (the TypeScript-only rule).
 *
 * What it writes is read from the type surface (`compose/type-surface`), the
 * shapes the engine's own checkers read — never a second reading of the AST.
 * So an enum is its member **names** on the wire (ADR-043 A1, M1/M6):
 * `type E = Literal[<names>]`, and `class EValues` gives each name's value,
 * the text a prompt shows.
 *
 * Records are `TypedDict`s with **verbatim** keys: the class form when every
 * key is an ASCII identifier, no keyword and not `__`-prefixed (Python would
 * mangle it), the functional form for the whole record otherwise. No key is
 * ever renamed. Declarations become identifiers (`A::B` → `A__B`, a keyword
 * or an imported name taking a final `_`), reversible through
 * `__pcl_names__`; two declarations taking one name refuse the generation,
 * naming both (`E_CODEGEN_001`).
 *
 * The module imports `pcl_sdk` and `typing` only, and is byte-identical from
 * one generation to the next: every list is sorted, nothing reads a clock.
 *
 * @module @pcl/codegen/targets/python
 */

import type * as AST from '../../ast';
import {
  readTypeSurface,
  typeSurfaceDigest,
  type SurfaceField,
  type SurfaceReading,
  type SurfaceType,
  type SurfaceTypeDeclaration,
  type TypeSurface,
} from '../../compose/type-surface';
import { packageVersion } from '../../package-version';
import { ErrorCode, type Span } from '../../types';

// ─────────────────────────────────────────────────────────────────────────────
//                              Options, refusals
// ─────────────────────────────────────────────────────────────────────────────

export interface PythonTargetOptions {
  /** The module's name: a Python identifier (`pythonModuleName`). */
  readonly module: string;
  /** The entry file, relative to the project root, `/`-separated. */
  readonly entry: string;
  /** The engine version the header states; this package's by default. */
  readonly engineVersion?: string;
}

type PythonRefusalCode =
  | typeof ErrorCode.CODEGEN_PYTHON_NAME_COLLISION
  | typeof ErrorCode.CODEGEN_PYTHON_INTERSECTION
  | typeof ErrorCode.CODEGEN_PYTHON_TYPE_UNSPELLABLE
  | typeof ErrorCode.CODEGEN_PYTHON_FN_REFUSED
  | typeof ErrorCode.CODEGEN_PYTHON_MODULE_NAME;

/** A refusal of the Python target: its code, where, what, and the fix. */
export class PythonTargetError extends Error {
  constructor(
    readonly code: PythonRefusalCode,
    what: string,
    suggestion: string,
    readonly span: Span | null = null
  ) {
    super(`${code}: ${what}${where(span)}. ${suggestion}`);
    this.name = 'PythonTargetError';
  }
}

function where(span: Span | null): string {
  if (span === null) return '';
  const file = span.source === undefined ? '' : `${span.source}:`;
  return ` (at ${file}${span.start.line}:${span.start.column})`;
}

// ─────────────────────────────────────────────────────────────────────────────
//                                   Names
// ─────────────────────────────────────────────────────────────────────────────

/** Python 3.13's hard keywords (`keyword.kwlist`). */
const KEYWORDS: ReadonlySet<string> = new Set([
  'False',
  'None',
  'True',
  'and',
  'as',
  'assert',
  'async',
  'await',
  'break',
  'class',
  'continue',
  'def',
  'del',
  'elif',
  'else',
  'except',
  'finally',
  'for',
  'from',
  'global',
  'if',
  'import',
  'in',
  'is',
  'lambda',
  'nonlocal',
  'not',
  'or',
  'pass',
  'raise',
  'return',
  'try',
  'while',
  'with',
  'yield',
]);

/** What the module imports from `typing`: reserved whether used or not. */
const TYPING_NAMES = [
  'Final',
  'Literal',
  'Mapping',
  'Never',
  'NotRequired',
  'Protocol',
  'TypedDict',
] as const;

/**
 * Every name the module's own text reads besides its declarations: the
 * `typing` names, the module `pcl_sdk`, the builtins a spelling writes, and
 * `type` (the alias statement's word). A declaration spelled like one of
 * them takes a final `_` (PEP 8), so a `type str` never shadows `str`.
 */
const RESERVED: ReadonlySet<string> = new Set([
  ...KEYWORDS,
  ...TYPING_NAMES,
  'pcl_sdk',
  'bool',
  'dict',
  'float',
  'int',
  'list',
  'str',
  'tuple',
  'type',
]);

/** Names the module defines for itself; a declaration taking one is refused. */
const OWN_NAMES = [
  'PROGRAM',
  'Capabilities',
  'SyncCapabilities',
  '__all__',
  '__pcl_names__',
] as const;

const ASCII_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** `A::B::C` → `A__B__C`, then a final `_` for a reserved word. */
function pythonName(base: string): string {
  const joined = base.split('::').join('__');
  return RESERVED.has(joined) ? `${joined}_` : joined;
}

/** `Review::CodeCritic` → `REVIEW__CODE_CRITIC`: a handle's name. */
function handleName(key: string): string {
  return pythonName(
    key
      .split('::')
      .map((part) => part.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase())
      .join('::')
  );
}

/**
 * The module a generated file is imported as: the stem of its file name,
 * which must be a Python identifier, no keyword, and none of the modules
 * the generated code imports.
 */
export function pythonModuleName(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  const stem = base.replace(/\.(py|pcl|ya?ml|json|md)$/i, '');
  const refuse = (why: string): never => {
    throw new PythonTargetError(
      ErrorCode.CODEGEN_PYTHON_MODULE_NAME,
      `The Python module would be named "${stem}", which ${why}`,
      'Name the output after an identifier: pcl gen -t python -o my_program.py'
    );
  };
  if (!ASCII_IDENTIFIER.test(stem)) {
    refuse(
      'is not a Python identifier (letters, digits and _, not starting with a digit)'
    );
  }
  if (KEYWORDS.has(stem)) refuse('is a Python keyword');
  if (stem === 'typing' || stem === 'pcl_sdk') {
    refuse('would shadow a module the generated code imports');
  }
  return stem;
}

/** A Python string literal: JSON's escapes are Python's. */
function pyString(text: string): string {
  return JSON.stringify(text);
}

/** True when a record can be written as `class X(TypedDict)` (D5 amended). */
function isClassKey(key: string): boolean {
  return (
    ASCII_IDENTIFIER.test(key) && !KEYWORDS.has(key) && !key.startsWith('__')
  );
}

// ─────────────────────────────────────────────────────────────────────────────
//                                The generator
// ─────────────────────────────────────────────────────────────────────────────

/** A type parameter as a Python 3.13 parameter list writes it. */
interface PyParameter {
  readonly name: string;
  readonly text: string;
}

/** One field, spelled. */
interface PyField {
  readonly key: string;
  readonly annotation: string;
}

interface PyRecord {
  readonly name: string;
  readonly parameters: readonly PyParameter[];
  readonly fields: readonly PyField[];
  readonly span: Span | null;
  readonly what: string;
}

/** Where a spelling is: the record names a nested object is named from. */
interface Site {
  /** The Python name nested records are named after. */
  readonly base: string;
  /** Path segments below `base`. */
  readonly path: readonly string[];
  /** The PCL name, for `__pcl_names__` and messages: `Review#input.meta`. */
  readonly pcl: string;
  /** The type parameters in scope, by PCL name. */
  readonly parameters: ReadonlyMap<string, PyParameter>;
  readonly span: Span | null;
}

interface Spelled {
  readonly text: string;
  /** True when the text names a declaration of the module: quoted in a record. */
  readonly named: boolean;
}

class PythonGenerator {
  private readonly claims = new Map<string, string>();
  private readonly pclNames = new Map<string, string>();
  private readonly records: PyRecord[] = [];
  private readonly aliases: string[][] = [];
  private readonly typing = new Set<string>();
  private readonly declared = new Map<
    string,
    { readonly name: string; readonly decl: SurfaceTypeDeclaration | null }
  >();

  constructor(private readonly surface: TypeSurface) {}

  /** Takes `name` for `what`, or refuses, naming both claimants. */
  private claim(
    name: string,
    what: string,
    pcl: string | null,
    span: Span | null
  ): string {
    const holder = this.claims.get(name);
    if (holder !== undefined) {
      throw new PythonTargetError(
        ErrorCode.CODEGEN_PYTHON_NAME_COLLISION,
        `${what} and ${holder} would both be named ${name} in Python`,
        'Rename one of the two declarations: the Python target picks no winner, and renaming one in the module would break the table that maps it back',
        span
      );
    }
    this.claims.set(name, what);
    if (pcl !== null) this.pclNames.set(name, pcl);
    return name;
  }

  private use(name: (typeof TYPING_NAMES)[number]): string {
    this.typing.add(name);
    return name;
  }

  generate(options: PythonTargetOptions): string {
    this.refuseFunctions();
    for (const own of OWN_NAMES)
      this.claim(own, `the module's own ${own}`, null, null);
    this.claimDeclarations();

    this.emitTypes();
    this.emitWorkflows();
    this.emitCapabilities();
    this.emitPersonas();
    return this.render(options);
  }

  /** A `fn` is project code the engine never loads for a Python host. */
  private refuseFunctions(): void {
    const functions = this.surface.capabilities.filter(
      (capability) => capability.spelling === 'fn'
    );
    if (functions.length === 0) return;
    throw new PythonTargetError(
      ErrorCode.CODEGEN_PYTHON_FN_REFUSED,
      `The program declares fn ${functions.map((capability) => capability.key).join(', ')}: a fn is implemented by project code (capabilities/), which the engine a Python host runs never loads (ADR-073 D4 amended G)`,
      'Declare it as capability <name> { input { … } output { … } } and register its handler from Python in Runtime.open(…, capabilities=…)',
      functions[0]!.node.span ?? null
    );
  }

  /** Every name a declaration gives the module, claimed before any is spelled. */
  private claimDeclarations(): void {
    for (const type of this.surface.types) {
      const name = this.claim(
        pythonName(type.key),
        `${type.kind} ${type.key}`,
        type.key,
        type.node.span ?? null
      );
      this.declared.set(type.key, {
        name,
        decl: type.kind === 'type' ? type : null,
      });
      if (type.kind === 'enum') {
        this.claim(
          pythonName(`${type.key}Values`),
          `the values of enum ${type.key}`,
          `${type.key}#values`,
          type.node.span ?? null
        );
      }
    }
    for (const workflow of this.surface.workflows) {
      const span = workflow.node.span ?? null;
      this.claim(
        pythonName(`${workflow.key}Input`),
        `the input of workflow ${workflow.key}`,
        `${workflow.key}#input`,
        span
      );
      this.claim(
        pythonName(`${workflow.key}Output`),
        `the output of workflow ${workflow.key}`,
        `${workflow.key}#output`,
        span
      );
      this.claim(
        handleName(workflow.key),
        `the handle of workflow ${workflow.key}`,
        workflow.key,
        span
      );
    }
    for (const capability of this.surface.capabilities) {
      const span = capability.node.span ?? null;
      for (const [suffix, role] of [
        ['Input', 'arguments'],
        ['Output', 'result'],
        ['Handler', 'handler'],
        ['SyncHandler', 'synchronous handler'],
      ] as const) {
        this.claim(
          pythonName(`${capability.key}${suffix}`),
          `the ${role} of capability ${capability.key}`,
          `${capability.key}#${role.replace(' ', '_')}`,
          span
        );
      }
    }
    for (const persona of this.surface.personas) {
      const span = persona.node.span ?? null;
      const suffix = persona.template ? 'Slots' : 'Args';
      const kind = persona.template ? 'template' : 'persona';
      this.claim(
        pythonName(`${persona.key}${suffix}`),
        `the ${suffix.toLowerCase()} of ${kind} ${persona.key}`,
        `${persona.key}#${suffix.toLowerCase()}`,
        span
      );
      this.claim(
        handleName(persona.key),
        `the handle of ${kind} ${persona.key}`,
        persona.key,
        span
      );
    }
    for (const team of this.surface.teams) {
      this.claim(
        handleName(team.key),
        `the handle of team ${team.key}`,
        team.key,
        team.node.span ?? null
      );
    }
  }

  // ── types and enums ────────────────────────────────────────────────────────

  /** Every `type` and `enum` of the program. */
  private emitTypes(): void {
    for (const type of this.surface.types) {
      const name = this.declared.get(type.key)!.name;
      const span = type.node.span ?? null;
      if (type.kind === 'enum') {
        this.emitEnum(name, type.key, type.members, span);
        continue;
      }
      if (type.body.kind !== 'declared') {
        throw new PythonTargetError(
          ErrorCode.CODEGEN_PYTHON_TYPE_UNSPELLABLE,
          `${type.body.kind === 'refused' ? type.body.message : `type ${type.key} has no body`}`,
          'Write the type with String, Int, Float, Bool, literals, an enum, an object, Array, Set, Map, Tuple, Option or Result',
          span
        );
      }
      const site0: Site = {
        base: name,
        path: [],
        pcl: type.key,
        parameters: new Map(),
        span,
      };
      const parameters = this.parametersOf(type, site0);
      const site: Site = {
        ...site0,
        parameters: new Map(
          parameters.map((p, i) => [type.parameters[i]!.name, p])
        ),
      };
      this.emitRoot(name, type.body.type, site, parameters, `type ${type.key}`);
    }
  }

  /** `T: Bound = Default`, each spelled in the scope of those before it. */
  private parametersOf(
    type: SurfaceTypeDeclaration,
    site: Site
  ): PyParameter[] {
    const out: PyParameter[] = [];
    const scope = new Map<string, PyParameter>();
    for (const parameter of type.parameters) {
      const name = pythonName(parameter.name);
      const at: Site = { ...site, parameters: scope };
      const bound =
        parameter.constraint === null
          ? ''
          : `: ${this.spell(parameter.constraint, at).text}`;
      const fallback =
        parameter.default === null
          ? ''
          : ` = ${this.spell(parameter.default, at).text}`;
      const entry = { name, text: `${name}${bound}${fallback}` };
      out.push(entry);
      scope.set(parameter.name, entry);
    }
    return out;
  }

  private emitEnum(
    name: string,
    key: string,
    members: readonly {
      readonly name: string;
      readonly value: AST.LiteralTypeValue;
    }[],
    span: Span | null
  ): void {
    const literal =
      members.length === 0
        ? this.use('Never')
        : `${this.use('Literal')}[${members.map((member) => pyString(member.name)).join(', ')}]`;
    const values = pythonName(`${key}Values`);
    const lines = [`type ${name} = ${literal}`, '', '', `class ${values}:`];
    lines.push(
      `    """Each member of ${key} by name, and the value it stands for — the text a prompt shows. On the wire a ${key} is its name."""`
    );
    if (members.length > 0) lines.push('');
    for (const member of members) {
      if (member.name.startsWith('__')) {
        throw new PythonTargetError(
          ErrorCode.CODEGEN_PYTHON_TYPE_UNSPELLABLE,
          `Member ${member.name} of enum ${key} begins with "__", which Python mangles inside a class body`,
          'Rename the member so it does not begin with two underscores',
          span
        );
      }
      const attribute = KEYWORDS.has(member.name)
        ? `${member.name}_`
        : member.name;
      lines.push(
        `    ${attribute}: ${this.use('Final')} = ${this.pyValue(member.value)}`
      );
    }
    this.aliases.push(lines);
  }

  private pyValue(value: AST.LiteralTypeValue): string {
    if (typeof value === 'string') return pyString(value);
    if (typeof value === 'boolean') return value ? 'True' : 'False';
    return Number.isInteger(value)
      ? String(value)
      : String(value).replace('e+', 'e');
  }

  /**
   * A declared type or a workflow end under `name`: a record when it is an
   * object (an intersection of objects merged), an alias statement otherwise.
   */
  private emitRoot(
    name: string,
    type: SurfaceType,
    site: Site,
    parameters: readonly PyParameter[],
    what: string
  ): void {
    const shape = type.kind === 'intersection' ? this.merge(type, site) : type;
    if (shape.kind === 'object' && shape.index === null) {
      this.records.push({
        name,
        parameters,
        fields: this.fieldsOf(shape.fields, site),
        span: site.span,
        what,
      });
      return;
    }
    const list =
      parameters.length === 0
        ? ''
        : `[${parameters.map((p) => p.text).join(', ')}]`;
    this.aliases.push([
      `type ${name}${list} = ${this.spell(shape, site).text}`,
    ]);
  }

  // ── spelling ───────────────────────────────────────────────────────────────

  private spell(type: SurfaceType, site: Site): Spelled {
    const plain = (text: string): Spelled => ({ text, named: false });
    const within = (segment: string, inner: SurfaceType): Spelled =>
      this.spell(inner, { ...site, path: [...site.path, segment] });
    switch (type.kind) {
      case 'any':
        return plain('pcl_sdk.JsonValue');
      case 'never':
        return plain(this.use('Never'));
      case 'scalar':
        return plain(
          {
            String: 'str',
            Int: 'int',
            Float: 'float',
            Bool: 'bool',
            null: 'None',
            Void: 'None',
          }[type.name]
        );
      case 'resource':
        // Decided by the access policy, carried as a string (`Port` a number).
        return plain(type.name === 'Port' ? 'int' : 'str');
      case 'literals':
        return plain(this.literal(type.values, site));
      case 'array':
      case 'set': {
        // A Set is a list on both sides: `frozenset([1, True])` holds one item.
        const items = within('item', type.items);
        return { text: `list[${items.text}]`, named: items.named };
      }
      case 'tuple': {
        const elements = type.elements.map((element, index) =>
          within(String(index), element)
        );
        return {
          text: `tuple[${elements.map((element) => element.text).join(', ')}]`,
          named: elements.some((element) => element.named),
        };
      }
      case 'option': {
        const inner = this.spell(type.inner, site);
        return { text: `${inner.text} | None`, named: inner.named };
      }
      case 'union': {
        const members = type.members.map((member, index) =>
          within(String(index), member)
        );
        return {
          text: members.map((member) => member.text).join(' | '),
          named: members.some((member) => member.named),
        };
      }
      case 'map': {
        const key = within('key', type.key);
        const value = within('value', type.value);
        return {
          text: `dict[${key.text}, ${value.text}]`,
          named: key.named || value.named,
        };
      }
      case 'result': {
        const value = within('ok', type.value);
        const error = within('error', type.error);
        return {
          text: `pcl_sdk.Ok[${value.text}] | pcl_sdk.Err[${error.text}]`,
          named: value.named || error.named,
        };
      }
      case 'ref':
        return this.reference(type, site);
      case 'parameter': {
        const parameter = site.parameters.get(type.name);
        if (parameter === undefined) {
          throw new PythonTargetError(
            ErrorCode.CODEGEN_PYTHON_TYPE_UNSPELLABLE,
            `${site.pcl} names type parameter ${type.name} outside its declaration`,
            'Use the parameter inside the generic type that declares it',
            site.span
          );
        }
        return plain(parameter.name);
      }
      case 'intersection':
        return this.spell(this.merge(type, site), site);
      case 'object':
        return this.nested(type, site);
    }
  }

  private literal(values: readonly AST.LiteralTypeValue[], site: Site): string {
    const spelled = values.map((value) => {
      if (typeof value === 'number' && !Number.isInteger(value)) {
        throw new PythonTargetError(
          ErrorCode.CODEGEN_PYTHON_TYPE_UNSPELLABLE,
          `${site.pcl} admits the number ${value}, and a Python Literal holds integers only`,
          'Use Float, or integer literals',
          site.span
        );
      }
      return this.pyValue(value);
    });
    return `${this.use('Literal')}[${spelled.join(', ')}]`;
  }

  private reference(
    type: Extract<SurfaceType, { kind: 'ref' }>,
    site: Site
  ): Spelled {
    const target = this.declared.get(type.key);
    if (target === undefined) {
      throw new PythonTargetError(
        ErrorCode.CODEGEN_PYTHON_TYPE_UNSPELLABLE,
        `${site.pcl} names ${type.key}, which the program does not declare as a type`,
        'Declare the type in the program, or import it',
        site.span
      );
    }
    if (type.arguments.length === 0) return { text: target.name, named: true };
    const args = type.arguments.map((argument, index) =>
      this.spell(argument, { ...site, path: [...site.path, `arg${index}`] })
    );
    return {
      text: `${target.name}[${args.map((arg) => arg.text).join(', ')}]`,
      named: true,
    };
  }

  /** An object below the root: a record of its own, named by its path. */
  private nested(
    type: Extract<SurfaceType, { kind: 'object' }>,
    site: Site
  ): Spelled {
    if (type.index !== null) {
      if (type.fields.length === 0) {
        const value = this.spell(type.index, {
          ...site,
          path: [...site.path, 'value'],
        });
        return { text: `dict[str, ${value.text}]`, named: value.named };
      }
      throw new PythonTargetError(
        ErrorCode.CODEGEN_PYTHON_TYPE_UNSPELLABLE,
        `${pclPath(site)} declares fields and an index type at once, which a TypedDict cannot hold`,
        'Move the open keys into a field of their own: { known: T, extra: Map<String, V> }',
        site.span
      );
    }
    const path = site.path.length === 0 ? ['value'] : site.path;
    const name = this.claim(
      `${site.base}_${path.map(pathSegment).join('_')}`,
      `the object at ${pclPath({ ...site, path })}`,
      pclPath({ ...site, path }),
      site.span
    );
    // A nested record is generic over the parameters it uses, in order.
    const used = new Set<string>();
    collectParameters(type, used);
    const parameters = [...site.parameters.entries()]
      .filter(([pcl]) => used.has(pcl))
      .map(([, parameter]) => parameter);
    this.records.push({
      name,
      parameters,
      fields: this.fieldsOf(type.fields, {
        ...site,
        base: name,
        path: [],
        pcl: pclPath({ ...site, path }),
      }),
      span: site.span,
      what: `the object at ${pclPath({ ...site, path })}`,
    });
    const list =
      parameters.length === 0
        ? ''
        : `[${parameters.map((p) => p.name).join(', ')}]`;
    return { text: `${name}${list}`, named: true };
  }

  /** `a: T`, `a: NotRequired[T]`, `a: T | None`, `a: NotRequired[T | None]`. */
  private fieldsOf(fields: readonly SurfaceField[], site: Site): PyField[] {
    return fields.map((field) => {
      const spelled = this.spell(field.type, {
        ...site,
        path: [...site.path, field.name],
      });
      // Quoted when it names a declaration: a record's annotations are
      // evaluated where it is defined, and the name may be defined later.
      const text = spelled.named ? pyString(spelled.text) : spelled.text;
      return {
        key: field.name,
        annotation: field.optional
          ? `${this.use('NotRequired')}[${text}]`
          : text,
      };
    });
  }

  // ── intersections ──────────────────────────────────────────────────────────

  /**
   * An intersection merged into one object, as the engine's check merges it
   * (`mergeIntersection`): fields of both sides, a field both declare kept
   * when its type is the same on each, required when either requires it.
   */
  private merge(
    type: Extract<SurfaceType, { kind: 'intersection' }>,
    site: Site
  ): Extract<SurfaceType, { kind: 'object' }> {
    const objects: Extract<SurfaceType, { kind: 'object' }>[] = [];
    const flatten = (member: SurfaceType, depth: number): void => {
      const resolved = this.resolve(member, depth);
      if (resolved.kind === 'intersection') {
        for (const inner of resolved.members) flatten(inner, depth + 1);
        return;
      }
      if (resolved.kind !== 'object') {
        throw new PythonTargetError(
          ErrorCode.CODEGEN_PYTHON_INTERSECTION,
          `${pclPath(site)} intersects a ${describeKind(resolved)}: only objects merge into one TypedDict`,
          'Intersect object types only — { a: A } & { b: B } — or write the type it denotes',
          site.span
        );
      }
      objects.push(resolved);
    };
    for (const member of type.members) flatten(member, 0);

    const fields = new Map<string, SurfaceField>();
    let index: SurfaceType | null = null;
    for (const object of objects) {
      for (const field of object.fields) {
        const previous = fields.get(field.name);
        if (previous === undefined) {
          fields.set(field.name, field);
          continue;
        }
        if (JSON.stringify(previous.type) !== JSON.stringify(field.type)) {
          throw new PythonTargetError(
            ErrorCode.CODEGEN_PYTHON_INTERSECTION,
            `${pclPath(site)} intersects two types of field "${field.name}", and a TypedDict field has one type`,
            `Give "${field.name}" the same type on both sides of the &, or declare the merged object yourself`,
            site.span
          );
        }
        fields.set(field.name, {
          ...previous,
          optional: previous.optional && field.optional,
        });
      }
      if (object.index !== null) {
        if (
          index !== null &&
          JSON.stringify(index) !== JSON.stringify(object.index)
        ) {
          throw new PythonTargetError(
            ErrorCode.CODEGEN_PYTHON_INTERSECTION,
            `${pclPath(site)} intersects two different index types`,
            'Intersect objects with one index type at most',
            site.span
          );
        }
        index = object.index;
      }
    }
    return { kind: 'object', fields: [...fields.values()], index };
  }

  /** A reference followed to the type it names, its arguments substituted. */
  private resolve(type: SurfaceType, depth: number): SurfaceType {
    let current = type;
    for (let hops = depth; current.kind === 'ref' && hops < 64; hops += 1) {
      const decl = this.declared.get(current.key)?.decl;
      if (decl === undefined || decl === null || decl.body.kind !== 'declared')
        return current;
      const bindings = new Map<string, SurfaceType>();
      decl.parameters.forEach((parameter, at) => {
        const given =
          (current as Extract<SurfaceType, { kind: 'ref' }>).arguments[at] ??
          parameter.default;
        if (given !== null && given !== undefined)
          bindings.set(parameter.name, given);
      });
      current = substitute(decl.body.type, bindings);
    }
    return current;
  }

  // ── workflows, capabilities, personas ─────────────────────────────────────

  private emitWorkflows(): void {
    for (const workflow of this.surface.workflows) {
      const span = workflow.node.span ?? null;
      for (const [end, reading] of [
        ['input', workflow.input],
        ['output', workflow.output],
      ] as const) {
        const name = pythonName(
          `${workflow.key}${end === 'input' ? 'Input' : 'Output'}`
        );
        const site: Site = {
          base: name,
          path: [],
          pcl: `${workflow.key}#${end}`,
          parameters: new Map(),
          span,
        };
        this.emitEnd(
          name,
          reading,
          site,
          `the ${end} of workflow ${workflow.key}`
        );
      }
    }
  }

  private emitEnd(
    name: string,
    reading: SurfaceReading,
    site: Site,
    what: string
  ): void {
    if (reading.kind === 'refused') {
      throw new PythonTargetError(
        ErrorCode.CODEGEN_PYTHON_TYPE_UNSPELLABLE,
        reading.message,
        'Declare it with a type a value can be checked against',
        site.span
      );
    }
    // Undeclared: the engine checks nothing, and the value is any JSON.
    const type: SurfaceType =
      reading.kind === 'declared' ? reading.type : { kind: 'any' };
    this.emitRoot(name, type, site, [], what);
  }

  private emitCapabilities(): void {
    for (const capability of this.surface.capabilities) {
      const span = capability.node.span ?? null;
      for (const [suffix, fields, role] of [
        ['Input', capability.input, 'arguments'],
        ['Output', capability.output, 'result'],
      ] as const) {
        const name = pythonName(`${capability.key}${suffix}`);
        if (fields === null) {
          throw new PythonTargetError(
            ErrorCode.CODEGEN_PYTHON_TYPE_UNSPELLABLE,
            `The ${role} of capability ${capability.key} hold a field whose type a tool schema does not carry (E_SEMANTIC_043)`,
            'Run pcl check for the field and its fix',
            span
          );
        }
        const site: Site = {
          base: name,
          path: [],
          pcl: `${capability.key}#${role}`,
          parameters: new Map(),
          span,
        };
        this.records.push({
          name,
          parameters: [],
          fields: this.fieldsOf(fields, site),
          span,
          what: `the ${role} of capability ${capability.key}`,
        });
      }
    }
  }

  private emitPersonas(): void {
    for (const persona of this.surface.personas) {
      const span = persona.node.span ?? null;
      if (persona.template) {
        const name = pythonName(`${persona.key}Slots`);
        this.records.push({
          name,
          parameters: [],
          fields: persona.slots.map((slot) => ({
            key: slot,
            annotation: 'str',
          })),
          span,
          what: `the slots of template ${persona.key}`,
        });
        continue;
      }
      const name = pythonName(`${persona.key}Args`);
      this.records.push({
        name,
        parameters: [],
        // A parameter is bound by a member's **name** (ADR-043 D5).
        fields: persona.args.map((arg) => {
          const literal = `${this.use('Literal')}[${arg.members.map(pyString).join(', ')}]`;
          return {
            key: arg.name,
            annotation: arg.optional
              ? `${this.use('NotRequired')}[${literal}]`
              : literal,
          };
        }),
        span,
        what: `the args of persona ${persona.key}`,
      });
    }
  }

  // ── rendering ──────────────────────────────────────────────────────────────

  private renderRecord(record: PyRecord): string[] {
    const functional = record.fields.some((field) => !isClassKey(field.key));
    if (functional) {
      if (record.parameters.length > 0) {
        throw new PythonTargetError(
          ErrorCode.CODEGEN_PYTHON_TYPE_UNSPELLABLE,
          `${record.what} is generic and has a key that is not a Python identifier, and the functional TypedDict form takes no type parameter`,
          'Name every key of a generic object with an identifier',
          record.span
        );
      }
      this.use('TypedDict');
      const body = record.fields.map(
        (field) => `${pyString(field.key)}: ${field.annotation}`
      );
      return body.length === 0
        ? [`${record.name} = TypedDict(${pyString(record.name)}, {})`]
        : [
            `${record.name} = TypedDict(`,
            `    ${pyString(record.name)},`,
            '    {',
            ...body.map((line) => `        ${line},`),
            '    },',
            ')',
          ];
    }
    this.use('TypedDict');
    const list =
      record.parameters.length === 0
        ? ''
        : `[${record.parameters.map((p) => p.text).join(', ')}]`;
    const lines = [`class ${record.name}${list}(TypedDict):`];
    if (record.fields.length === 0) lines.push('    pass');
    for (const field of record.fields)
      lines.push(`    ${field.key}: ${field.annotation}`);
    return lines;
  }

  private renderCapabilities(
    name: string,
    suffix: 'Handler' | 'SyncHandler'
  ): string[] {
    this.use('TypedDict');
    const entries = this.surface.capabilities.map((capability) => ({
      key: capability.key,
      annotation: pythonName(`${capability.key}${suffix}`),
    }));
    return this.renderRecord({
      name,
      parameters: [],
      fields: entries,
      span: null,
      what: name,
    });
  }

  private render(options: PythonTargetOptions): string {
    const digest = typeSurfaceDigest(this.surface);
    const engine = options.engineVersion ?? packageVersion();
    const blocks: string[][] = [];

    for (const alias of this.aliases) blocks.push(alias);
    for (const record of [...this.records].sort((a, b) =>
      compare(a.name, b.name)
    )) {
      blocks.push(this.renderRecord(record));
    }

    for (const capability of this.surface.capabilities) {
      const input = pythonName(`${capability.key}Input`);
      const output = pythonName(`${capability.key}Output`);
      const signature = `(self, args: ${input}, context: pcl_sdk.CapabilityContext, /) -> ${output}: ...`;
      this.use('Protocol');
      blocks.push([
        `class ${pythonName(`${capability.key}Handler`)}(Protocol):`,
        `    """The handler of capability ${capability.key}, as a coroutine."""`,
        '',
        `    async def __call__${signature}`,
      ]);
      blocks.push([
        `class ${pythonName(`${capability.key}SyncHandler`)}(Protocol):`,
        `    """The handler of capability ${capability.key}, as a plain function."""`,
        '',
        `    def __call__${signature}`,
      ]);
    }
    blocks.push(this.renderCapabilities('Capabilities', 'Handler'));
    blocks.push(this.renderCapabilities('SyncCapabilities', 'SyncHandler'));

    const final = this.use('Final');
    const handles: [string, string][] = [];
    for (const workflow of this.surface.workflows) {
      handles.push([
        handleName(workflow.key),
        `${final}[pcl_sdk.Workflow[${pythonName(`${workflow.key}Input`)}, ${pythonName(`${workflow.key}Output`)}]] = pcl_sdk.Workflow(${pyString(workflow.key)})`,
      ]);
    }
    for (const persona of this.surface.personas) {
      handles.push(
        persona.template
          ? [
              handleName(persona.key),
              `${final}[pcl_sdk.Template[${pythonName(`${persona.key}Slots`)}]] = pcl_sdk.Template(${pyString(persona.key)})`,
            ]
          : [
              handleName(persona.key),
              `${final}[pcl_sdk.Persona[${pythonName(`${persona.key}Args`)}]] = pcl_sdk.Persona(${pyString(persona.key)})`,
            ]
      );
    }
    for (const team of this.surface.teams) {
      handles.push([
        handleName(team.key),
        `${final}[pcl_sdk.Team] = pcl_sdk.Team(${pyString(team.key)})`,
      ]);
    }
    handles.sort((a, b) => compare(a[0], b[0]));
    blocks.push([
      `PROGRAM: ${final}[pcl_sdk.Program[Capabilities]] = pcl_sdk.Program(`,
      `    entry=${pyString(options.entry)},`,
      `    surface=${pyString(digest)},`,
      ')',
      ...handles.map(([name, rest]) => `${name}: ${rest}`),
    ]);

    const names = [...this.pclNames.entries()].sort((a, b) =>
      compare(a[0], b[0])
    );
    this.use('Mapping');
    blocks.push([
      `__pcl_names__: ${final}[Mapping[str, str]] = {`,
      ...names.map(([py, pcl]) => `    ${pyString(py)}: ${pyString(pcl)},`),
      '}',
    ]);
    const exported = [...this.claims.keys()]
      .filter((name) => !name.startsWith('__'))
      .sort(compare);
    blocks.push([
      '__all__ = [',
      ...exported.map((name) => `    ${pyString(name)},`),
      ']',
    ]);

    const header = [
      `# Generated by \`pcl gen -t python\` for ${options.entry}. Do not edit: regenerate.`,
      `# Module: ${options.module}`,
      `# Engine: ${engine}`,
      `# Type surface: ${digest}`,
      '#',
      '# Types only (ADR-073 D5): no contract, no prompt, no logic. The engine',
      '# validates every value; a type here never replaces that check.',
      '',
      `from typing import ${[...this.typing].sort(compare).join(', ')}`,
      '',
      'import pcl_sdk',
    ];
    return `${[header.join('\n'), ...blocks.map((block) => block.join('\n'))].join('\n\n\n')}\n`;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//                                  Helpers
// ─────────────────────────────────────────────────────────────────────────────

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A path segment as part of a Python name: the key when it is one, else its position. */
function pathSegment(segment: string, index: number): string {
  return /^[A-Za-z0-9_]+$/.test(segment) ? segment : `f${index}`;
}

/** `Review#input.meta`: where an object sits, as a reader writes it. */
function pclPath(site: Site): string {
  return site.path.length === 0
    ? site.pcl
    : `${site.pcl}.${site.path.join('.')}`;
}

function describeKind(type: SurfaceType): string {
  switch (type.kind) {
    case 'scalar':
    case 'resource':
      return type.name;
    case 'ref':
      return type.key;
    default:
      return type.kind;
  }
}

/** Every type parameter `type` uses, references' arguments included. */
function collectParameters(type: SurfaceType, out: Set<string>): void {
  switch (type.kind) {
    case 'parameter':
      out.add(type.name);
      return;
    case 'array':
    case 'set':
      collectParameters(type.items, out);
      return;
    case 'tuple':
      type.elements.forEach((element) => collectParameters(element, out));
      return;
    case 'object':
      type.fields.forEach((field) => collectParameters(field.type, out));
      if (type.index !== null) collectParameters(type.index, out);
      return;
    case 'union':
    case 'intersection':
      type.members.forEach((member) => collectParameters(member, out));
      return;
    case 'option':
      collectParameters(type.inner, out);
      return;
    case 'map':
      collectParameters(type.key, out);
      collectParameters(type.value, out);
      return;
    case 'result':
      collectParameters(type.value, out);
      collectParameters(type.error, out);
      return;
    case 'ref':
      type.arguments.forEach((argument) => collectParameters(argument, out));
      return;
    default:
      return;
  }
}

/** `type` with each parameter of `bindings` replaced. */
function substitute(
  type: SurfaceType,
  bindings: ReadonlyMap<string, SurfaceType>
): SurfaceType {
  const recur = (inner: SurfaceType): SurfaceType =>
    substitute(inner, bindings);
  switch (type.kind) {
    case 'parameter':
      return bindings.get(type.name) ?? type;
    case 'array':
    case 'set':
      return { kind: type.kind, items: recur(type.items) };
    case 'tuple':
      return { kind: 'tuple', elements: type.elements.map(recur) };
    case 'object':
      return {
        kind: 'object',
        fields: type.fields.map((field) => ({
          ...field,
          type: recur(field.type),
        })),
        index: type.index === null ? null : recur(type.index),
      };
    case 'union':
    case 'intersection':
      return { kind: type.kind, members: type.members.map(recur) };
    case 'option':
      return { kind: 'option', inner: recur(type.inner) };
    case 'map':
      return { kind: 'map', key: recur(type.key), value: recur(type.value) };
    case 'result':
      return {
        kind: 'result',
        value: recur(type.value),
        error: recur(type.error),
      };
    case 'ref':
      return { ...type, arguments: type.arguments.map(recur) };
    default:
      return type;
  }
}

/**
 * The Python module of a program's types (ADR-073 D5 amended): `program` is
 * the loaded closure — the entry and its imports, as `pcl gen` loads them.
 * Throws a {@link PythonTargetError} when the target cannot write it.
 */
export function generatePython(
  program: AST.Program,
  options: PythonTargetOptions
): string {
  pythonModuleName(options.module);
  return new PythonGenerator(readTypeSurface(program)).generate(options);
}
