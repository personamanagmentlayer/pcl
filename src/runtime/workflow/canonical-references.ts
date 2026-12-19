/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — A workflow or router with every name it runs replaced by its key
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The executor runs steps by name against the runtime's maps, which hold each
 * declaration under its canonical key (`Review::Critic`). A name is resolved
 * where it is written (ADR-041 D3) — `Critic` inside module Review is
 * `Review::Critic` — and only the runtime knows where a workflow is declared.
 * So the runtime resolves every name once, when the workflow or router is
 * loaded, through this rewrite; the executor then reads keys and never
 * resolves anything. Before it, a step written bare inside a module ran the
 * top-level declaration of that name, or nothing.
 *
 * The rewrite is only what is executed: the declaration a host reads back
 * (`getWorkflow`, `getRouter`) stays as written.
 *
 * - a path step (`Review::Critic`) becomes the key it designates;
 * - the composition `A :: B` (a head that is a persona, team or workflow,
 *   D6) becomes a `WorkflowComposeExpr` of keys, so no key containing `::` is
 *   ever split again;
 * - a name the runtime does not hold is kept as written, and the executor
 *   refuses it before the first step, as it always has.
 *
 * @module pcl/runtime/workflow/canonical-references
 */

import type * as AST from '../../ast';
import type { Span } from '../../types';
import { qualifiedCompositionParts } from '../../compose/scope';
import { WorkflowConfigurationError } from './errors';

/** How the runtime resolves the names of one declaration, from its scope. */
export interface ReferenceResolver {
  /** The key a step, member or target name designates; itself when none. */
  readonly name: (written: string) => string;
  /** The canonical key of the enum `written` names here, or null (ADR-043). */
  readonly enumKey: (written: string) => string | null;
  readonly headIsModule: (head: string) => boolean;
  readonly headIsStep: (head: string) => boolean;
}

export function canonicalWorkflow(
  decl: AST.WorkflowDeclaration,
  resolver: ReferenceResolver
): AST.WorkflowDeclaration {
  return rewrite(decl, resolver) as AST.WorkflowDeclaration;
}

export function canonicalRouter(
  decl: AST.RouterDeclaration,
  resolver: ReferenceResolver
): AST.RouterDeclaration {
  return rewrite(decl, resolver) as AST.RouterDeclaration;
}

/** An experiment with every arm's target replaced by its key (ADR-067 D6). */
export function canonicalExperiment(
  decl: AST.ExperimentDeclaration,
  resolver: ReferenceResolver
): AST.ExperimentDeclaration {
  return rewrite(decl, resolver) as AST.ExperimentDeclaration;
}

function identifier(name: string, span: Span): AST.Identifier {
  return { kind: 'Identifier', name, span };
}

/** A reference to the key `written` designates, never qualified again. */
function keyReference(
  reference: AST.PersonaReference,
  resolver: ReferenceResolver
): AST.PersonaReference {
  const ref = reference.ref;
  switch (ref.type) {
    case 'id':
      return {
        ...reference,
        ref: {
          type: 'id',
          id: identifier(resolver.name(ref.id.name), ref.id.span),
        },
      };
    case 'qualified':
      return {
        ...reference,
        ref: {
          type: 'id',
          id: identifier(
            resolver.name(ref.path.parts.map((part) => part.name).join('::')),
            ref.path.span
          ),
        },
      };
    case 'spawn':
      return {
        ...reference,
        ref: {
          ...ref,
          persona: identifier(
            resolver.name(ref.persona.name),
            ref.persona.span
          ),
        },
      };
  }
}

/**
 * A step argument with its enum named by key (ADR-043 D7): `Rigor.Audit`
 * written in module Review becomes `Review::Rigor.Audit`, so the runtime
 * compares the enum with the parameter's by key and resolves nothing. An
 * `input.<field>` and a name that is no enum here are kept as written: the
 * runtime refuses what names no member of the parameter's enum.
 */
function canonicalArgument(
  arg: AST.WorkflowStepArgument,
  resolver: ReferenceResolver
): AST.WorkflowStepArgument {
  const value = arg.value;
  if (value.kind !== 'MemberExpression' || value.optional) return arg;
  const object = value.object;
  const written =
    object.kind === 'Identifier'
      ? object.name
      : object.kind === 'QualifiedIdentifier'
        ? object.parts.map((part) => part.name).join('::')
        : null;
  if (written === null || written === 'input') return arg;
  const key = resolver.enumKey(written);
  if (key === null) return arg;
  return {
    ...arg,
    value: { ...value, object: identifier(key, object.span) },
  };
}

function rewrite(node: unknown, resolver: ReferenceResolver): unknown {
  if (Array.isArray(node)) return node.map((item) => rewrite(item, resolver));
  if (typeof node !== 'object' || node === null) return node;
  const kind = (node as { kind?: unknown }).kind;

  if (kind === 'WorkflowPersonaRef') {
    const step = node as AST.WorkflowPersonaRef;
    const parts = qualifiedCompositionParts(
      step.ref,
      resolver.headIsModule,
      resolver.headIsStep
    );
    if (parts !== null && step.ref.ref.type === 'qualified') {
      // A composition runs workflows and steps by name; a parameter is a
      // persona's. Arguments on it would bind nobody, and are refused rather
      // than dropped (ADR-043 D7).
      if ((step.arguments ?? []).length > 0) {
        throw new WorkflowConfigurationError(
          `A composition A :: B binds no parameter, and this step binds ${step.arguments.map((arg) => arg.name.name).join(', ')} (E_SEMANTIC_153): bind them on the persona step itself`
        );
      }
      const segments = step.ref.ref.path.parts;
      return {
        kind: 'WorkflowComposeExpr',
        workflows: segments.map((segment) =>
          identifier(resolver.name(segment.name), segment.span)
        ),
        span: step.span,
      } satisfies AST.WorkflowComposeExpr;
    }
    return {
      ...step,
      ref: keyReference(step.ref, resolver),
      arguments: (step.arguments ?? []).map((arg) =>
        canonicalArgument(arg, resolver)
      ),
    };
  }
  if (kind === 'PersonaReference') {
    return keyReference(node as AST.PersonaReference, resolver);
  }
  if (kind === 'WorkflowComposeExpr') {
    const compose = node as AST.WorkflowComposeExpr;
    return {
      ...compose,
      workflows: compose.workflows.map((operand) =>
        operand.kind === 'Identifier'
          ? identifier(resolver.name(operand.name), operand.span)
          : (rewrite(operand, resolver) as AST.WorkflowExpression)
      ),
    };
  }
  if (kind === 'WorkflowRouteExpr') {
    const route = node as AST.WorkflowRouteExpr;
    return {
      ...route,
      router: identifier(resolver.name(route.router.name), route.router.span),
    };
  }

  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    copy[key] = key === 'span' ? value : rewrite(value, resolver);
  }
  return copy;
}
