/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the mark of a program analyze() accepted (ADR-080)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `parse()` and `analyze()` answer `ok: true` with their diagnostics inside:
 * a host that never read `value.errors` loaded what the compiler refused.
 * `analyze()` now marks a program it accepted, and `Runtime.load` requires
 * the mark (ADR-080 D2), unless the host says, at that call, that it analysed
 * the program itself (D3).
 *
 * The mark is a `WeakMap` private to this module — not a field of the
 * program, not a public symbol: a field is copied by `{ ...program }`, by
 * JSON and by `structuredClone`, and anyone can write one; an entry of this
 * map is copied by nothing, and only PCL's own code writes it. It holds the
 * program's **canonical digest**, taken when it is marked and taken again by
 * every check: a program accepted and then changed — a persona added, a
 * router rule rewritten, a quorum removed — is not the program the analysis
 * accepted, and is refused (C1, CWE-367).
 *
 * It also holds the program's **origins** (D6): each program `analyze()`
 * accepted on the way to it, as it was given — before `programAsLoaded`
 * folded its values and desugared its `fn` — with the **journal** of every
 * resolution that analysis obtained (texts, SKILL.md files, implementations,
 * host resolver ids, the approval default). An analysis in the runtime's
 * context (an inline workflow) analyses those forms again with the journal
 * replayed: no file is read, and a question the journal does not answer is
 * refused.
 *
 * The threat model, said: a guard against the mistake of a host in good
 * faith, not a boundary. A host that shares the process can replace
 * `Runtime` or opt out, and no mark stops it.
 *
 * Not reachable from any entry point of the package (`package.json`
 * `exports`): `tests/compose/analysed.test.ts` holds that, and that the build
 * keeps one instance of this module across entry points (`--splitting`).
 *
 * @module pcl/compose/analysed
 */

import { createHash } from 'node:crypto';
import type * as AST from '../ast';
import type {
  AnalyzerOptions,
  SkillSourceResolution,
  SkillSourceResolver,
  TextReferenceKind,
  TextSourceResolution,
  TextSourceResolver,
} from '../semantic';
import { canonicalJsonBytes } from '../security/signature';
import { ErrorCode, type CapabilityImplementationResolver } from '../types';

/**
 * Every resolution one analysis obtained, keyed by what was asked and by the
 * file of the declaration that asked (D6): the same specifier written in two
 * files of one closure is two questions.
 */
export interface ResolutionJournal {
  readonly texts: ReadonlyMap<string, TextSourceResolution>;
  readonly skills: ReadonlyMap<string, SkillSourceResolution>;
  readonly implementations: ReadonlyMap<string, readonly string[]>;
  /**
   * Which optional questions the implementation resolver answered at all —
   * an analysis leaves a resolver id to the runtime when it could not ask —
   * and whether there was a resolver.
   */
  readonly implementationMethods: readonly string[];
  readonly hostResolverIds: readonly string[] | undefined;
  readonly approvalDefaultWithinMs: number | null | undefined;
}

/** A program `analyze()` accepted, as given, and what its analysis resolved. */
export interface AnalysisOrigin {
  readonly program: AST.Program;
  /** Its digest when it was accepted: a host may still hold it, and change it. */
  readonly digest: string;
  readonly journal: ResolutionJournal;
}

/** An origin built when `analyze()` accepts `program` with `journal`. */
export function analysisOrigin(
  program: AST.Program,
  journal: ResolutionJournal
): AnalysisOrigin {
  return Object.freeze({ program, digest: programDigest(program), journal });
}

/** True when the program an origin names is still what was accepted. */
export function originIntact(origin: AnalysisOrigin): boolean {
  return programDigest(origin.program) === origin.digest;
}

interface Mark {
  readonly digest: string;
  readonly origins: readonly AnalysisOrigin[];
}

/** Node → its digest when it was marked, and the analyses it comes from. */
const MARKS = new WeakMap<object, Mark>();

/**
 * The canonical digest of a program or a declaration: SHA-256 over the one
 * canonical JSON PCL signs with (sorted keys, `undefined` dropped). Positions
 * are content here: a copy that moved a declaration is another program.
 */
export function programDigest(node: object): string {
  return createHash('sha256').update(canonicalJsonBytes(node)).digest('hex');
}

/**
 * Marks `program` and each of its top-level statements as accepted, from
 * `origins`.
 *
 * Called by `analyze()` on a program it accepted with no error, and by
 * {@link derivedProgram}. A program the reader resumed past an error is never
 * marked (ADR-080 C4): its `recovered` is refused anyway, and the two checks
 * stay independent.
 */
export function markAnalysed(
  program: AST.Program,
  origins: readonly AnalysisOrigin[] = []
): void {
  if (program.recovered === true) return;
  MARKS.set(program, { digest: programDigest(program), origins });
  for (const statement of program.statements) {
    if (statement.recovered === true) continue;
    MARKS.set(statement, { digest: programDigest(statement), origins });
  }
}

/**
 * True when `node` was marked and is, to the digest, what was marked. An
 * unmarked node, a copy of a marked one and a marked one changed since are
 * all false.
 */
export function isAnalysed(node: object): boolean {
  const mark = MARKS.get(node);
  return mark !== undefined && mark.digest === programDigest(node);
}

/**
 * The analyses `node` comes from — null when it is not marked, or changed
 * since it was. An empty list when it was marked with none recorded.
 */
export function analysedOrigins(
  node: object
): readonly AnalysisOrigin[] | null {
  return isAnalysed(node) ? MARKS.get(node)!.origins : null;
}

/**
 * A deep copy of an accepted program, marked — or null when `program` is not
 * one `analyze()` accepted, unchanged. Checked and copied in one synchronous
 * call, nothing awaited in between (ADR-080 C6): the HTTP route's frozen
 * copy, which every request loads.
 */
export function analysedClone(program: AST.Program): AST.Program | null {
  const origins = analysedOrigins(program);
  if (origins === null) return null;
  const copy = structuredClone(program);
  markAnalysed(copy, origins);
  return copy;
}

/**
 * The one constructor of a program derived from others (ADR-080 C2): the
 * import merge, `programAsLoaded`'s steps, `expandTextSources`,
 * `expandSkillSources`, the desugaring, the HTTP route's clone.
 *
 * The result is `{ ...sources[0], ...fields, statements }` — every field of
 * the first source kept, `recovered` included (ADR-076) — and it is marked
 * only when **every** source is marked and unchanged, with the origins of
 * all of them. The caller states that the derivation adds nothing the
 * analysis did not cover (C3): it only removes or reorders declarations,
 * rewrites them as the analysis itself does, or inserts a text the
 * analysis's resolvers read (`const X from`, a SKILL.md). A derivation that
 * adds content the analysis never saw passes `covered: false`, and its
 * result is never marked.
 */
export function derivedProgram(
  sources: AST.Program | readonly AST.Program[],
  statements: readonly AST.Statement[],
  options: {
    readonly fields?: Partial<Omit<AST.Program, 'kind' | 'statements'>>;
    readonly covered?: boolean;
  } = {}
): AST.Program {
  const list: readonly AST.Program[] = Array.isArray(sources)
    ? sources
    : [sources as AST.Program];
  const first = list[0];
  if (first === undefined) {
    throw new Error('derivedProgram needs at least one source program');
  }
  const program: AST.Program = {
    ...first,
    ...options.fields,
    kind: 'Program',
    statements,
  };
  if (options.covered === false) return program;
  const origins: AnalysisOrigin[] = [];
  for (const source of list) {
    const from = analysedOrigins(source);
    if (from === null) return program;
    for (const origin of from)
      if (!origins.includes(origin)) origins.push(origin);
  }
  markAnalysed(program, origins);
  return program;
}

// ─────────────────────────────────────────────────────────────────────────────
//  The journal: recorded by the analysis, replayed by an analysis in context
// ─────────────────────────────────────────────────────────────────────────────

const SEPARATOR = '\u0000';

function textKey(
  from: string | undefined,
  specifier: string,
  as: TextReferenceKind | undefined
): string {
  return [from ?? '', as ?? 'text', specifier].join(SEPARATOR);
}

function skillKey(
  from: string | undefined,
  specifier: string,
  onDemand: boolean
): string {
  return [from ?? '', onDemand ? 'on-demand' : 'skill', specifier].join(
    SEPARATOR
  );
}

function implementationKey(method: string, name: string): string {
  return [method, name].join(SEPARATOR);
}

/**
 * `options`, its resolvers wrapped so that every answer is written in a
 * journal, and the journal — frozen by {@link sealJournal} once the analysis
 * is over. Called by `analyze()`; nothing else records.
 */
export function recordingOptions(options: AnalyzerOptions | undefined): {
  readonly options: AnalyzerOptions | undefined;
  readonly seal: () => ResolutionJournal;
} {
  const texts = new Map<string, TextSourceResolution>();
  const skills = new Map<string, SkillSourceResolution>();
  const implementations = new Map<string, readonly string[]>();
  const seal = (): ResolutionJournal =>
    Object.freeze({
      texts: new Map(texts),
      skills: new Map(skills),
      implementations: new Map(implementations),
      implementationMethods: Object.freeze(
        options?.capabilityImplementations === undefined
          ? []
          : [
              'resolve',
              ...(
                [
                  'resolveResolver',
                  'resolverCandidates',
                  'resolverIds',
                ] as const
              ).filter(
                (method) =>
                  options.capabilityImplementations![method] !== undefined
              ),
            ]
      ),
      hostResolverIds:
        options?.hostResolverIds === undefined
          ? undefined
          : Object.freeze([...options.hostResolverIds]),
      approvalDefaultWithinMs: options?.approvalDefaultWithinMs,
    });
  if (options === undefined) return { options, seal };

  const textSources = options.textSources;
  const skillSources = options.skillSources;
  const capability = options.capabilityImplementations;
  const record = <T>(map: Map<string, T>, key: string, value: T): T => {
    map.set(key, value);
    return value;
  };
  const recordedText: TextSourceResolver | undefined = textSources && {
    resolve: (specifier, as, from) =>
      record(
        texts,
        textKey(from, specifier, as),
        textSources.resolve(specifier, as, from)
      ),
  };
  const recordedSkill: SkillSourceResolver | undefined = skillSources && {
    resolve: (specifier, resolveOptions) =>
      record(
        skills,
        skillKey(
          resolveOptions?.from,
          specifier,
          resolveOptions?.onDemand === true
        ),
        skillSources.resolve(specifier, resolveOptions)
      ),
  };
  const recordedImplementations: CapabilityImplementationResolver | undefined =
    capability && {
      resolve: (name) =>
        record(
          implementations,
          implementationKey('resolve', name),
          capability.resolve(name)
        ),
      candidates: (name) =>
        record(
          implementations,
          implementationKey('candidates', name),
          capability.candidates(name)
        ),
      ...(capability.resolveResolver !== undefined && {
        resolveResolver: (id: string) =>
          record(
            implementations,
            implementationKey('resolveResolver', id),
            capability.resolveResolver!(id)
          ),
      }),
      ...(capability.resolverCandidates !== undefined && {
        resolverCandidates: (id: string) =>
          record(
            implementations,
            implementationKey('resolverCandidates', id),
            capability.resolverCandidates!(id)
          ),
      }),
      ...(capability.resolverIds !== undefined && {
        resolverIds: () =>
          record(
            implementations,
            implementationKey('resolverIds', ''),
            capability.resolverIds!()
          ),
      }),
    };
  return {
    options: {
      ...options,
      ...(recordedText !== undefined && { textSources: recordedText }),
      ...(recordedSkill !== undefined && { skillSources: recordedSkill }),
      ...(recordedImplementations !== undefined && {
        capabilityImplementations: recordedImplementations,
      }),
    },
    seal,
  };
}

/** Why the journals of several analyses cannot be replayed as one. */
export interface ReplayConflict {
  readonly ok: false;
  /** What was asked, named: the kind and the specifier — never an answer. */
  readonly question: string;
}

function sameAnswer(a: unknown, b: unknown): boolean {
  return canonicalJsonBytes(a).equals(canonicalJsonBytes(b));
}

/**
 * Analyzer options that answer every question exactly as the analyses of
 * `origins` were answered, and nothing else (D6): no file is read. Their
 * journals are united on their keys; one key answered two ways is a
 * conflict, named. A question no journal recorded is answered as unreadable,
 * so the analysis refuses it — closed.
 *
 * The approval default is passed when every origin agrees on it, and left
 * out otherwise: each context approval was checked against its own by its
 * own analysis, and leaving the option out refuses nothing they declare. An
 * inline approval with no timeout of its own is refused before analysis.
 */
export function replayOptions(
  origins: readonly AnalysisOrigin[]
): { readonly ok: true; readonly options: AnalyzerOptions } | ReplayConflict {
  const texts = new Map<string, TextSourceResolution>();
  const skills = new Map<string, SkillSourceResolution>();
  const implementations = new Map<string, readonly string[]>();
  const unite = <T>(
    into: Map<string, T>,
    from: ReadonlyMap<string, T>,
    kind: string
  ): string | null => {
    for (const [key, value] of from) {
      const held = into.get(key);
      if (held !== undefined && !sameAnswer(held, value)) {
        const parts = key.split(SEPARATOR);
        return `${kind} "${parts.at(-1)}"${parts[0] ? ` from ${parts[0]}` : ''}`;
      }
      into.set(key, value);
    }
    return null;
  };
  const hostIds = new Set<string>();
  let anyHostIds = false;
  const approvalDefaults = new Set<number | null | undefined>();
  for (const origin of origins) {
    const conflict =
      unite(texts, origin.journal.texts, 'the text') ??
      unite(skills, origin.journal.skills, 'the skill') ??
      unite(
        implementations,
        origin.journal.implementations,
        'the implementation of'
      );
    if (conflict !== null) return { ok: false, question: conflict };
    if (origin.journal.hostResolverIds !== undefined) {
      anyHostIds = true;
      for (const id of origin.journal.hostResolverIds) hostIds.add(id);
    }
    approvalDefaults.add(origin.journal.approvalDefaultWithinMs);
  }

  const unread = (what: string) => ({
    ok: false as const,
    message: `${what} was not read when the program was loaded, and an analysis in the runtime's context reads no file`,
    suggestion:
      'Declare it in a file and load that file: an inline workflow names what the runtime already holds (ADR-080 D6)',
  });
  const textSources: TextSourceResolver = {
    resolve: (specifier, as, from) =>
      texts.get(textKey(from, specifier, as)) ?? {
        ...unread(`"${specifier}"`),
        code:
          as === 'table'
            ? ErrorCode.SEMANTIC_PINNED_TABLE_UNRESOLVED
            : ErrorCode.SEMANTIC_TEXT_SOURCE_UNRESOLVED,
      },
  };
  const skillSources: SkillSourceResolver = {
    resolve: (specifier, resolveOptions) =>
      skills.get(
        skillKey(
          resolveOptions?.from,
          specifier,
          resolveOptions?.onDemand === true
        )
      ) ?? {
        ...unread(`"${specifier}"`),
        code: ErrorCode.SEMANTIC_SKILL_SOURCE_UNRESOLVED,
      },
  };
  const answered = (method: string, name: string): readonly string[] =>
    implementations.get(implementationKey(method, name)) ?? [];
  // An optional question is asked again only if every analysis could ask
  // it: one that could not left resolver ids to the runtime's load check.
  const every = (method: string): boolean =>
    origins.length > 0 &&
    origins.every((origin) =>
      origin.journal.implementationMethods.includes(method)
    );
  const capabilityImplementations: CapabilityImplementationResolver = {
    resolve: (name) => answered('resolve', name),
    candidates: (name) => answered('candidates', name),
    ...(every('resolveResolver') && {
      resolveResolver: (id: string) => answered('resolveResolver', id),
    }),
    ...(every('resolverCandidates') && {
      resolverCandidates: (id: string) => answered('resolverCandidates', id),
    }),
    ...(every('resolverIds') && {
      resolverIds: () => answered('resolverIds', ''),
    }),
  };
  const [approval] = approvalDefaults;
  return {
    ok: true,
    options: {
      textSources,
      skillSources,
      // Absent when no analysis had one: "nothing is implemented" either way.
      ...(origins.some(
        (origin) => origin.journal.implementationMethods.length > 0
      ) && {
        capabilityImplementations,
      }),
      ...(anyHostIds && { hostResolverIds: [...hostIds] }),
      ...(approvalDefaults.size === 1 &&
        approval !== undefined && { approvalDefaultWithinMs: approval }),
    },
  };
}
