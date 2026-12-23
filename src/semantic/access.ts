/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the analyzer's half of resource authorization (ADR-015 D5, D8)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Every refusal here is decidable from the file, so every one is an error with
 * a span rather than a runtime surprise:
 *
 *   E_SEMANTIC_066  a resource argument nobody governs, a block governing nothing
 *   E_SEMANTIC_067  an allow rule a deny rule wholly covers
 *   E_SEMANTIC_068  two rules sharing an `as` name
 *   E_SEMANTIC_069  a `matches` pattern outside the linear subset
 *   E_SEMANTIC_070  a containment claim with no resolver
 *   E_SEMANTIC_071  a topic, or a subject, with no vocabulary
 *   E_SEMANTIC_072  a child widening an inherited rule (reported by the caller,
 *                   from the inheritance problems)
 *   E_SEMANTIC_100  a construct that means nothing
 *
 * What it cannot know is whether the host registered a resolver or a subject
 * verifier: that is decided at load, fail-closed, exactly as a verifier id is.
 *
 * Kept out of `./index.ts` on purpose: the decisions all live in `src/access`,
 * and this module only maps them to codes and spans.
 *
 * @module @pcl/semantic/access
 */

import type * as AST from '../ast';
import { compileAccessPolicy, type AccessProblemCode } from '../access/compile';
import { accessPolicyFromDeclaration } from '../access/from-ast';
import { kindsGoverned, ungovernedArguments } from '../access/governed';
import { kindLabel } from '../access/policy';
import type { EffectivePersona } from '../compose/persona-inheritance';
import { builtinResolverKinds } from '../access/vocabulary';
import type {
  CapabilityImplementationResolver,
  ErrorCodeType,
  Span,
} from '../types';
import { ErrorCode } from '../types';

export interface AccessDiagnostic {
  readonly code: ErrorCodeType;
  readonly message: string;
  readonly span: Span;
  readonly suggestion?: string;
}

const CODE_OF: Readonly<Record<AccessProblemCode, ErrorCodeType>> = {
  malformed: ErrorCode.SEMANTIC_ACCESS_MALFORMED,
  unreachable: ErrorCode.SEMANTIC_ACCESS_UNREACHABLE_ALLOW,
  'duplicate-name': ErrorCode.SEMANTIC_ACCESS_DUPLICATE_RULE_NAME,
  regex: ErrorCode.SEMANTIC_ACCESS_PATTERN_NOT_LINEAR,
  'missing-resolver': ErrorCode.SEMANTIC_ACCESS_MISSING_RESOLVER,
  'missing-vocabulary': ErrorCode.SEMANTIC_ACCESS_MISSING_VOCABULARY,
};

/**
 * Where resolvers may come from, as far as the analyzer can know (A17): the
 * project — when one is injected and can answer about resolvers — and the ids
 * a host promises to register.
 */
export interface ResolverSources {
  readonly project: CapabilityImplementationResolver | undefined;
  readonly host: readonly string[];
}

/**
 * One granted capability, with where it reached the persona: its own entry,
 * or the clause it inherits it through (ADR-040).
 */
export interface GrantedCapability {
  readonly span: Span;
  readonly decl: AST.CapabilityDeclaration;
}

/**
 * Checks one persona's access declaration and the resource arguments of its
 * capabilities.
 *
 * `descendantKinds` are the block labels the persona's descendants consume: an
 * ancestor's `path { }` governs its children's file capabilities even when the
 * ancestor grants none itself, which is how a family's boundary is written.
 */
export function checkPersonaAccess(
  decl: AST.PersonaDeclaration,
  effective: EffectivePersona,
  granted: readonly GrantedCapability[],
  descendantKinds: ReadonlySet<string>,
  resolvers: ResolverSources = { project: undefined, host: [] }
): readonly AccessDiagnostic[] {
  const out: AccessDiagnostic[] = [];
  const own = decl.body.members.filter(
    (member): member is AST.PersonaAccessDeclaration =>
      member.kind === 'PersonaAccessDeclaration'
  );

  for (const extra of own.slice(1)) {
    out.push({
      code: ErrorCode.SEMANTIC_ACCESS_MALFORMED,
      message: `Persona "${decl.id.name}" declares access twice`,
      span: extra.span,
      suggestion: 'Merge them: one access block, one decision order',
    });
  }

  const first = own[0];
  if (first) {
    const read = accessPolicyFromDeclaration(first);
    for (const problem of read.problems) {
      out.push({
        code: CODE_OF[problem.code],
        message: `Persona "${decl.id.name}" access: ${problem.message}`,
        span: problem.span,
        ...(problem.suggestion ? { suggestion: problem.suggestion } : {}),
      });
    }
    for (const problem of compileAccessPolicy(read.policy).problems) {
      out.push({
        code: CODE_OF[problem.code],
        message: `Persona "${decl.id.name}" access: ${problem.message}`,
        span: read.spanOf(problem.at),
        ...(problem.suggestion ? { suggestion: problem.suggestion } : {}),
      });
    }

    out.push(...checkResolverSources(decl, read, resolvers));

    // The other half of E_SEMANTIC_066: a block of the persona's own that no
    // capability — its own or a descendant's — takes an argument of.
    const consumed = kindsGoverned(
      granted.map((entry) => entry.decl),
      (effective.access?.subjects.length ?? 0) > 0
    );
    read.policy.kinds.forEach((block, index) => {
      const label = kindLabel(block.kind, block.namespace);
      if (consumed.has(label) || descendantKinds.has(label)) return;
      out.push({
        code: ErrorCode.SEMANTIC_ACCESS_UNGOVERNED,
        message: `Persona "${decl.id.name}" declares a ${label} access block that governs nothing: no capability it grants takes a ${label} argument`,
        span: read.spanOf({ block: index }),
        suggestion:
          block.kind === 'topic'
            ? 'A topic block is consumed by a Topic argument or a subject: contract'
            : `Type the argument that carries it as ${
                block.kind === 'resource'
                  ? `Resource<${block.namespace}>`
                  : block.kind.charAt(0).toUpperCase() + block.kind.slice(1)
              } — an argument typed String is outside resource authorization, so this rule applies to nothing`,
      });
    });
  }

  // The first half: a resource argument with no block of its kind in the
  // persona's effective policy. Every call would be refused, while the file
  // reads as governed.
  for (const { span, decl: capability } of granted) {
    for (const missing of ungovernedArguments(effective.access, [capability])) {
      out.push({
        code: ErrorCode.SEMANTIC_ACCESS_UNGOVERNED,
        message: `Capability "${missing.capability}" takes ${missing.field}: ${missing.type}, and persona "${decl.id.name}" declares no ${missing.kind} access — every call would be refused`,
        span,
        suggestion: `Add access { ${missing.kind} { allow … } } to "${decl.id.name}", stating what it may touch — a resource with no block is refused by default`,
      });
    }
  }

  return out;
}

/**
 * Every `resolve_with` id the persona's own rules name, against its sources
 * (ADR-015 A17): one source exactly. None is `E_SEMANTIC_108` — decided only
 * when the analyzer knows the project, because a library host may register an
 * id at run time; two (or two project files) is `E_SEMANTIC_109`, decided
 * whenever both sides are known.
 */
function checkResolverSources(
  decl: AST.PersonaDeclaration,
  read: ReturnType<typeof accessPolicyFromDeclaration>,
  sources: ResolverSources
): AccessDiagnostic[] {
  const out: AccessDiagnostic[] = [];
  const seen = new Set<string>();
  const project = sources.project;
  const knowsProject = typeof project?.resolveResolver === 'function';

  read.policy.kinds.forEach((block, blockIndex) => {
    block.rules.forEach((rule, ruleIndex) => {
      const id = rule.resolver;
      if (id === null || seen.has(id)) return;
      seen.add(id);
      const span = read.spanOf({ block: blockIndex, rule: ruleIndex });

      const owners: string[] = [];
      if (builtinResolverKinds(id) !== null) owners.push('built-in');
      if (sources.host.includes(id)) owners.push('the host');

      let files: readonly string[] = [];
      if (knowsProject) {
        try {
          files = project!.resolveResolver!(id);
        } catch (error) {
          out.push({
            code: ErrorCode.SEMANTIC_ACCESS_RESOLVER_NOT_FOUND,
            message: `Persona "${decl.id.name}" access: resolver "${id}" cannot be resolved — ${error instanceof Error ? error.message : String(error)}`,
            span,
          });
          return;
        }
      }
      if (files.length > 1) {
        out.push({
          code: ErrorCode.SEMANTIC_ACCESS_RESOLVER_COLLISION,
          message: `Persona "${decl.id.name}" access: resolver "${id}" has ${files.length} files in the project — ${files.join(', ')}`,
          span,
          suggestion:
            'One id, one implementation: keep exactly one of them. Which one wins is not decided for you',
        });
        return;
      }
      if (files.length === 1) owners.push(`the project (${files[0]})`);

      if (owners.length > 1) {
        out.push({
          code: ErrorCode.SEMANTIC_ACCESS_RESOLVER_COLLISION,
          message: `Persona "${decl.id.name}" access: resolver "${id}" is defined by ${owners.join(' and ')}`,
          span,
          suggestion: owners.includes('built-in')
            ? `"${id}" is a resolver PCL ships, and a shipped security resolver is never replaced: give yours another id`
            : 'One id from two sources is refused, never overridden: remove or rename one of them',
        });
        return;
      }

      if (owners.length === 0 && knowsProject) {
        const candidates = project!.resolverCandidates?.(id) ?? [];
        out.push({
          code: ErrorCode.SEMANTIC_ACCESS_RESOLVER_NOT_FOUND,
          message: `Persona "${decl.id.name}" access: resolver "${id}" is not available — not built in, not implemented in this project, not declared as registered by a host`,
          span,
          suggestion:
            `Create ${candidates[0] ?? `capabilities/${id}.resolver.ts`} (or .js, .mjs, or a .resolver.cap.json for another language), ` +
            'whose default export is `async (request, { signal }) => ({ verdict: "allow" | "deny" })` — or use a built-in: fs.realpath-inside-root, net.resolves-public',
        });
      }
    });
  });
  return out;
}
