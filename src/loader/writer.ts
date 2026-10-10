/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Writing a persona back out (ADR-006 D6)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The exact inverse of `./persona-builder`: a `PersonaDeclaration` becomes the
 * PCL-native document the reader accepts, so *read → write → read* is a fixed
 * point.
 *
 * This exists because import exists. A lossy YAML writer was merely incomplete
 * while YAML was output-only; the moment YAML is an input, export-then-import
 * **destroys a persona's contracts without a word** — a governed persona
 * quietly becoming an ungoverned one. Every member the grammar has is written
 * here, and the round-trip test is what notices when a new one is not.
 *
 * @module @pcl/loader/writer
 */

import type * as AST from '../ast';
import { isAralDiscriminator, isAralSection } from '../semantic/aral-persona';
import { NATIVE_PERSONA_KEYS } from './persona-builder';
import {
  CAPABILITY_LIST_KEY,
  CONSTRAINT_BLOCK_KEY,
  DISPLAY_NAME_KEY,
} from './document';

/** A plain JSON-compatible value: what a YAML or JSON serialiser takes. */
export type PlainValue =
  | string
  | number
  | boolean
  | null
  | readonly PlainValue[]
  | { readonly [key: string]: PlainValue };

export type PlainObject = { [key: string]: PlainValue };

// Declared in `./document`, which imports nothing from this module or from
// `./persona-builder`: the three document-only key spellings are needed by the
// reader and the writer alike, and defining them in either one would make the
// two modules import each other.
export { CAPABILITY_LIST_KEY, CONSTRAINT_BLOCK_KEY, DISPLAY_NAME_KEY };

/**
 * One persona as the PCL-native document body, **without** its name — the
 * caller decides whether the name is a `name:` field (a standalone document) or
 * the key it sits under (a program document).
 */
export function personaToNative(decl: AST.PersonaDeclaration): PlainObject {
  const out: PlainObject = {};
  const constraints: PlainValue[] = [];

  // The header clauses first, in the order the `.pcl` grammar writes them
  // (ADR-010). `requires` was written by the JSON and YAML targets while the
  // reader dropped it: a round trip silently removed every verifier a composed
  // fragment contributed. All three are read back now.
  if (decl.extends != null) {
    out.extends = referenceToPlain(decl.extends);
  }
  if ((decl.implements ?? []).length > 0) {
    out.implements = decl.implements.map(referenceToPlain);
  }
  if ((decl.requires ?? []).length > 0) {
    out.requires = decl.requires.map(referenceToPlain);
  }
  let sawConstraintBlock = false;

  // `constraints` and `capabilities` each name two different things: an ARAL
  // manifest **section**, whose name the standard fixes, and a PCL
  // **construct** — the `constraints { }` block and the `capabilities: [...]`
  // list. A persona may legitimately declare both, and both used to be written
  // to the one key: the construct overwrote the section, so an export of the
  // shipped ARAL manifest **destroyed its `hard_constraints` outright** and
  // then failed to re-read as well.
  //
  // One of the two has to move, and it is the construct: the section keeps the
  // name the standard gives it so the document stays a manifest other readers
  // accept, and the construct moves only when the collision actually occurs —
  // so a persona declaring just the block keeps the plain `constraints` key and
  // no existing document changes spelling.
  const sections = new Set(
    decl.body.members
      .filter(
        (member): member is AST.PropertyDeclaration =>
          member.kind === 'PropertyDeclaration' &&
          isAralSection((member as AST.PropertyDeclaration).name.name)
      )
      .map((member) => member.name.name)
  );
  const constraintsKey = sections.has('constraints')
    ? CONSTRAINT_BLOCK_KEY
    : 'constraints';
  const capabilitiesKey = sections.has('capabilities')
    ? CAPABILITY_LIST_KEY
    : 'capabilities';

  for (const member of decl.body.members) {
    switch (member.kind) {
      case 'PropertyDeclaration': {
        const prop = member as AST.PropertyDeclaration;
        const value = prop.initializer;
        if (!value) break;
        // Only what the document schema can read back. The `.pcl` grammar is
        // looser than the document one — `PersonaMember ::= Assignment` lets a
        // persona declare any property — and writing such a property produced a
        // document PCL refuses: `examples/personas/simple-assistant.pcl`
        // exported to JSON and failed to re-read with four E_PARSE_011 errors,
        // for a source that checks clean.
        //
        // So it is not written, and `unwritableMembers` names it, exactly as it
        // names a method or a hook. A reported loss is the contract here; a
        // document that cannot be re-read is not.
        if (!isWritableProperty(prop.name.name)) break;
        // ARAL sections and discriminators travel as-is; a native scalar is
        // written as the scalar the reader expects back. `name` is the one
        // property whose own spelling is taken by the persona's identity.
        out[prop.name.name === 'name' ? DISPLAY_NAME_KEY : prop.name.name] =
          expressionToPlain(value);
        break;
      }

      case 'SkillBlock':
        out.skills = (member as AST.SkillBlock).items
          .map((item) =>
            item.kind === 'StringSkill'
              ? item.value
              : item.kind === 'IdentifierSkill'
                ? item.name.name
                : null
          )
          .filter((item): item is string => item !== null);
        break;

      case 'TagBlock':
        out.tags = (member as AST.TagBlock).items
          .map((item) =>
            item.kind === 'StringTag'
              ? item.value
              : item.kind === 'IdentifierTag'
                ? item.name.name
                : null
          )
          .filter((item): item is string => item !== null);
        break;

      case 'ConstraintBlock':
        // Assigned at the point the block appears, not at the end: object keys
        // keep insertion order, and an export that reordered a persona's
        // members would not diff against the source it came from.
        if (!sawConstraintBlock) {
          sawConstraintBlock = true;
          out[constraintsKey] = constraints;
        }
        for (const item of (member as AST.ConstraintBlock).items) {
          constraints.push(constraintToPlain(item));
        }
        break;

      case 'PersonaVerifyDeclaration': {
        const verify: PlainObject = {};
        for (const binding of (member as AST.PersonaVerifyDeclaration)
          .bindings) {
          verify[binding.name.name] = binding.verifier.value;
        }
        out.verify = verify;
        break;
      }

      case 'PersonaOnViolationDeclaration': {
        const policy = (member as AST.PersonaOnViolationDeclaration).policy;
        out.on_violation =
          policy.kind === 'ViolationPolicyRegenerate'
            ? // A null bound is refused by the analyzer, so it never reaches a
              // valid persona; written as 0 it would come back as a *different*
              // and legal policy, which is worse than an absent one.
              { regenerate: policy.attempts ? policy.attempts.value : null }
            : 'fail';
        break;
      }

      case 'PersonaOnStreamDeclaration':
        out.on_stream = (member as AST.PersonaOnStreamDeclaration).mode;
        break;

      case 'PersonaCapabilitiesDeclaration':
        // A list, which is also what tells it apart from the ARAL
        // `capabilities:` **section** — the same one-token rule the `.pcl`
        // grammar uses, so a document and a file disambiguate identically.
        out[capabilitiesKey] = (
          member as AST.PersonaCapabilitiesDeclaration
        ).capabilities.map(referenceToPlain);
        break;

      case 'PersonaProvidersDeclaration':
        // Written since 2026-10-08. It was silently dropped before: a YAML
        // export of a multi-provider persona came back running on the host
        // default, which is the same class of loss as the dropped `verify`
        // block this module was written for (ADR-011, ADR-006 D6).
        out.providers = providersToPlain(
          member as AST.PersonaProvidersDeclaration
        );
        break;

      // Hooks, methods and nested personas have no document spelling. They are
      // not silently dropped: `canRoundTrip` reports them, and the writers ask
      // before claiming an export is complete.
      default:
        break;
    }
  }

  return out;
}

/**
 * `providers { }` as a plain object (ADR-011).
 *
 * The sources are a **list**, never a map: their order is the fallback policy,
 * and a format whose order depended on a serialiser's key handling would change
 * which provider answers first. A source with no weight is written as its bare
 * name, which is what a chain and a routing candidate are.
 */
function providersToPlain(block: AST.PersonaProvidersDeclaration): PlainObject {
  const out: PlainObject = {
    sources: block.sources.map((source) =>
      source.weight === null
        ? source.name.name
        : { name: source.name.name, weight: source.weight.value }
    ),
  };

  if (block.order) out.order = block.order.value.name;
  if (block.retries) out.retries = block.retries.value;
  if (block.route) out.route = block.route.value.name;
  if (block.quorum !== null) out.quorum = block.quorum.value;

  if (block.fuse) {
    out.fuse =
      block.fuse.kind === 'PersonaFusionJudge'
        ? { judge: referenceToPlain(block.fuse.judge) }
        : {
            weighted_vote: block.fuse.options.map((option) => option.name),
          };
  }

  return out;
}

/**
 * One `capability` declaration as a document body, **without** its name — the
 * caller decides whether the name is a key or a `name:` field (ADR-013 D1).
 *
 * The shapes are written as mappings of field name to the type's **source
 * spelling**, `?` included: `{ query: String, limit: "Int?" }`. A shape carries
 * only scalars and arrays of scalars, so the spelling is small, exact and
 * re-readable — and a document that lost the optional marker would re-import as
 * a capability whose arguments are all required.
 */
export function capabilityToNative(
  decl: AST.CapabilityDeclaration
): PlainObject {
  const out: PlainObject = {};
  if (decl.description) out.description = decl.description.value;
  if (decl.input) out.input = shapeToPlain(decl.input);
  if (decl.output) out.output = shapeToPlain(decl.output);
  return out;
}

/** The same capability as a standalone document, name included. */
export function capabilityToDocument(
  decl: AST.CapabilityDeclaration
): PlainObject {
  return { name: decl.id.name, ...capabilityToNative(decl) };
}

function shapeToPlain(shape: AST.CapabilityShape): PlainObject {
  const out: PlainObject = {};
  for (const field of shape.fields) {
    out[field.name.name] = capabilityTypeName(field);
  }
  return out;
}

/** `String`, `Array<String>`, and `?` when the field is optional. */
export function capabilityTypeName(field: AST.CapabilityField): string {
  const reference = field.type as AST.TypeReference;
  const name = reference.typeName.parts.map((part) => part.name).join('::');
  const [item] = reference.typeArguments ?? [];
  const inner =
    name === 'Array' && item && item.kind === 'TypeReference'
      ? `<${(item as AST.TypeReference).typeName.parts
          .map((part) => part.name)
          .join('::')}>`
      : '';
  return `${name}${inner}${field.optional ? '?' : ''}`;
}

/** A persona or interface reference as the document spells it. */
function referenceToPlain(reference: AST.TypeReference): string {
  return reference.typeName.parts.map((part) => part.name).join('::');
}

/** The same persona as a standalone document, name included. */
export function personaToDocument(decl: AST.PersonaDeclaration): PlainObject {
  // The identity is written **after** the body, not before it: spread first, a
  // `name` property in the body overwrote the identity and the document became
  // unreadable. It cannot collide now — the body writes a `name` property as
  // `display_name` — and this order is what keeps that true if it ever can.
  return { ...personaToNative(decl), name: decl.id.name };
}

/**
 * Members that have no document spelling, by name.
 *
 * A caller writing a `.yaml` export of a persona with methods or hooks is
 * losing them, and is told so rather than discovering it on re-import.
 */
export function unwritableMembers(decl: AST.PersonaDeclaration): string[] {
  const lost: string[] = [];
  for (const member of decl.body.members) {
    if (member.kind === 'MethodDeclaration') {
      lost.push(`fn ${(member as AST.MethodDeclaration).name.name}`);
    } else if (member.kind === 'HookDeclaration') {
      lost.push('a hook');
    } else if (member.kind === 'PersonaDeclaration') {
      lost.push(`nested persona ${(member as AST.PersonaDeclaration).id.name}`);
    } else if (
      member.kind === 'PropertyDeclaration' &&
      !isWritableProperty((member as AST.PropertyDeclaration).name.name)
    ) {
      // A property the `.pcl` grammar allows and the document schema has no
      // spelling for. Named here rather than written, because a document
      // carrying it is one PCL refuses to read back.
      lost.push(`property ${(member as AST.PropertyDeclaration).name.name}`);
    }
  }
  return lost;
}

/**
 * True when a persona property has a document spelling the reader accepts.
 *
 * The native keys, the ARAL sections and the ARAL discriminators — the three
 * sets `./persona-builder` dispatches on. Anything else is an unwritable
 * member, not a silent one.
 */
function isWritableProperty(name: string): boolean {
  return (
    NATIVE_PERSONA_KEYS.includes(name) ||
    isAralSection(name) ||
    isAralDiscriminator(name)
  );
}

/** True when nothing this persona declares would be lost by a document export. */
export function canRoundTrip(decl: AST.PersonaDeclaration): boolean {
  // `extends`, `implements` and `requires(...)` now have a document spelling and
  // are read back by `./persona-builder`, so composing or inheriting no longer
  // costs a round trip (ADR-010). What still has none: methods, hooks and nested
  // personas — reported by `unwritableMembers`, never dropped in silence.
  return unwritableMembers(decl).length === 0;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              VALUES
// ═══════════════════════════════════════════════════════════════════════════════

function constraintToPlain(item: AST.ConstraintItem): PlainValue {
  if (item.kind === 'StringConstraint') return item.value;
  if (item.kind === 'BoundConstraint') {
    return { text: item.value, contract: item.contract.name };
  }
  return {
    field: item.field.name,
    op: item.op,
    value: expressionToPlain(item.value),
  };
}

/**
 * An expression as a plain value.
 *
 * Only the literal forms a document can carry are written. Anything else — a
 * call, a template, an operator expression — is refused rather than
 * approximated: a document that read back as a *different* expression would be
 * the silent corruption this module exists to prevent.
 */
export function expressionToPlain(expression: AST.Expression): PlainValue {
  switch (expression.kind) {
    case 'StringLiteral':
      return (expression as AST.StringLiteral).value;
    case 'NumberLiteral':
      return (expression as AST.NumberLiteral).value;
    case 'BooleanLiteral':
      return (expression as AST.BooleanLiteral).value;
    case 'NullLiteral':
      return null;
    case 'Identifier':
      // `tone: rigorous` — a bare word, which the reader turns back into an
      // Identifier because the analyzer validates it against an enumeration.
      return (expression as AST.Identifier).name;
    case 'ArrayExpression':
      return (expression as AST.ArrayExpression).elements
        .filter(
          (element): element is AST.Expression =>
            element !== null && element.kind !== 'SpreadElement'
        )
        .map((element) => expressionToPlain(element));
    case 'ObjectExpression': {
      const out: PlainObject = {};
      for (const property of (expression as AST.ObjectExpression).properties) {
        if (property.kind !== 'ObjectKeyValueProperty') continue;
        const key = property.key;
        const name =
          key.kind === 'Identifier'
            ? (key as AST.Identifier).name
            : key.kind === 'StringLiteral'
              ? (key as AST.StringLiteral).value
              : String((key as AST.NumberLiteral).value);
        out[name] = expressionToPlain(property.value);
      }
      return out;
    }
    default:
      throw new Error(
        `Cannot write ${expression.kind} to a persona document: only literal values have a document spelling`
      );
  }
}

/** True when the key belongs to the ARAL manifest vocabulary. */
export function isManifestKey(key: string): boolean {
  return isAralDiscriminator(key) || isAralSection(key);
}
