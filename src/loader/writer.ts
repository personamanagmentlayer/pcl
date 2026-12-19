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
import {
  enumInitializerValue,
  literalSetSource,
  literalValuesOf,
  skillItemName,
} from '../ast';
import { isAralDiscriminator, isAralSection } from '../semantic/aral-persona';
import { assertNoRefusedForms } from '../compose/refused-forms';
import { implementationKey } from '../compose/capability-identity';
import { constantValue } from '../compose/named-values';
import { PLAIN_PROPERTY_KEYS } from './persona-builder';
import { expressionToSource, templateBodyToSource } from './expression-source';
import { canonicalPersonaProperty } from '../types';
import { pinnedTableToPlain } from './pinned-table-document';
import {
  settingEntriesToPlain,
  settingValueToPlain,
} from './session-settings-document';
import {
  CAPABILITY_LIST_KEY,
  CONSTRAINT_BLOCK_KEY,
  DISPLAY_NAME_KEY,
  PROPERTY_SOURCE_KEY,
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
export function personaToNative(
  decl: AST.PersonaDeclaration,
  folded: AST.PersonaDeclaration = decl
): PlainObject {
  // A document has no spelling for the five forms ADR-039 refuses, and a
  // writer that skipped them would export a persona its source does not
  // describe. Refused, as `Runtime.load` and the targets refuse them.
  assertNoRefusedForms(decl, 'Document export');
  const out: PlainObject = {};
  const constraints: PlainValue[] = [];
  const sources: PlainObject = {};
  const constants: PlainObject = {};
  const params: PlainObject = {};
  const slots: PlainObject = {};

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

  // Lifecycle hooks: `hooks: { onActivate: notify }` (ADR-027 D8). A body,
  // which the analyzer refuses, has no spelling and is reported instead.
  const hooks = hooksToPlain(decl.body.members);
  if (hooks !== null) out.hooks = hooks;
  // The risk level (ADR-030): canonical, with the spelling when it differs.
  const risk = riskToPlain(decl.body.members);
  if (risk !== null) out.risk = risk;

  decl.body.members.forEach((member, index) => {
    switch (member.kind) {
      case 'ConstDeclaration':
        // ADR-042 D8: before `properties`, in declaration order.
        if (Object.keys(constants).length === 0) out.constants = constants;
        constants[member.id.name] = constantToSource(member);
        break;

      case 'ParamDeclaration':
        // ADR-043 D11: `{ type, default? }`, each the PCL source the
        // grammar's `param` rule reads back, in declaration order.
        if (Object.keys(params).length === 0) out.params = params;
        params[member.id.name] = paramToPlain(member);
        break;

      case 'SlotDeclaration':
        // ADR-044 D12: `{ shape, max }`, read back by the grammar's `slot`
        // rule. Agents are not program: no document holds one.
        if (Object.keys(slots).length === 0) out.slots = slots;
        slots[member.id.name] = slotToPlain(member);
        break;

      case 'PropertyDeclaration': {
        // A plain value under the key the reader reads it from; anything else
        // — a property an interface declares, a type annotation, an enum
        // member, an expression — as its PCL source under `properties:`. The
        // `.pcl` grammar is looser than a plain document value, and a property
        // dropped here once came back as a persona that no longer satisfied
        // the interface it implements. Only what has neither spelling is left
        // out, and `unwritableMembers` names it.
        const prop = member as AST.PropertyDeclaration;
        const plain = plainProperty(prop);
        if (plain !== null) {
          out[plain.key] = plain.value;
          break;
        }
        const source = propertySource(prop);
        if (source !== null) sources[prop.name.name] = source;
        break;
      }

      // A persona may declare several skill or tag blocks, and the runtime
      // applies their union (ADR-010 D3). Assigning here kept the last block
      // only, so an export silently dropped every earlier one.
      case 'SkillBlock':
        out.skills = unionInOrder(
          out.skills,
          (member as AST.SkillBlock).items.map(skillItemName)
        );
        break;

      case 'TagBlock':
        out.tags = unionInOrder(
          out.tags,
          (member as AST.TagBlock).items.map((item) =>
            item.kind === 'StringTag' ? item.value : item.name.name
          )
        );
        break;

      case 'ConstraintBlock':
        // Assigned at the point the block appears, not at the end: object keys
        // keep insertion order, and an export that reordered a persona's
        // members would not diff against the source it came from.
        if (!sawConstraintBlock) {
          sawConstraintBlock = true;
          out[constraintsKey] = constraints;
        }
        (member as AST.ConstraintBlock).items.forEach((item, at) => {
          constraints.push(
            constraintToPlain(item, foldedItem(folded, index, at))
          );
        });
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

      case 'PersonaAccessDeclaration':
        // ADR-015. Written beside its reader from the first day: an access
        // block an export dropped would re-import as a persona whose every
        // resource argument is refused — or, worse, read back by a host that
        // trusted the document as the full policy.
        out.access = accessToPlain(member as AST.PersonaAccessDeclaration);
        break;

      case 'PersonaApprovalDeclaration':
        // ADR-031, written beside its reader: an approval an export dropped
        // would re-import as a persona that runs Deploy with nobody asked.
        out.approval = approvalToPlain(
          member as AST.PersonaApprovalDeclaration
        );
        break;

      case 'PersonaMemoryDeclaration':
      case 'PersonaShareDeclaration':
        // ADR-020: written beside its reader, so a document keeps what a
        // persona sees, shares and keeps — a dropped `share { }` would
        // re-import as a persona that silently stopped receiving.
        out[member.kind === 'PersonaMemoryDeclaration' ? 'memory' : 'share'] =
          settingEntriesToPlain(
            (
              member as
                | AST.PersonaMemoryDeclaration
                | AST.PersonaShareDeclaration
            ).entries
          );
        break;

      case 'PersonaRetrievalDeclaration':
        // ADR-066 D6, beside its reader: a retrieval an export dropped would
        // re-import as a persona that answers without its corpus.
        out.retrieval = settingEntriesToPlain(
          (member as AST.PersonaRetrievalDeclaration).entries
        );
        break;

      case 'PersonaCacheDeclaration':
        out.cache = settingValueToPlain(
          (member as AST.PersonaCacheDeclaration).value
        );
        break;

      // ADR-067 D11: the reference, never the table's text.
      case 'PersonaCalibrationDeclaration':
        out.calibration = {
          table: pinnedTableToPlain(
            (member as AST.PersonaCalibrationDeclaration).table
          ),
        };
        break;

      // ADR-067 D10: the threshold as written, a string, so `0.60` stays
      // `0.60` and is held to the same form a `.pcl` is.
      case 'PersonaLowConfidenceDeclaration': {
        const escalation = member as AST.PersonaLowConfidenceDeclaration;
        out.on_low_confidence = {
          policy: escalation.action.name,
          persona: escalation.target.name,
          below: escalation.below.raw,
        };
        break;
      }

      case 'PersonaProvidersDeclaration':
        // Written since 2026-10-08. It was silently dropped before: a YAML
        // export of a multi-provider persona came back running on the host
        // default, which is the same class of loss as the dropped `verify`
        // block this module was written for (ADR-011, ADR-006 D6).
        out.providers = providersToPlain(
          member as AST.PersonaProvidersDeclaration
        );
        break;

      // Hooks and methods have no document spelling. They are
      // not silently dropped: `canRoundTrip` reports them, and the writers ask
      // before claiming an export is complete.
      default:
        break;
    }
  });

  if (Object.keys(sources).length > 0) out[PROPERTY_SOURCE_KEY] = sources;
  return out;
}

/** The folded counterpart of a constraint item, by position. */
function foldedItem(
  folded: AST.PersonaDeclaration | AST.SkillDeclaration,
  member: number,
  item: number
): AST.ConstraintItem | undefined {
  const block = folded.body.members[member];
  return block?.kind === 'ConstraintBlock' ? block.items[item] : undefined;
}

/**
 * A constant as a document's `constants:` entry (ADR-042 D8): the PCL source
 * after `const Name`, `[override] [Type =] value` — read back by the parser,
 * never evaluated.
 */
/**
 * One parameter as its document value (ADR-043 D11): its type and default as
 * PCL source — `{ type: Language, default: Language.TypeScript }`.
 */
export function paramToPlain(decl: AST.ParamDeclaration): PlainObject {
  return decl.default === null
    ? { type: typeToSource(decl.type) }
    : {
        type: typeToSource(decl.type),
        default: expressionToSource(decl.default),
      };
}

/**
 * One slot as its document value (ADR-044 D12): `{ shape: Name, max: 48 }`.
 * Written only for a slot `findRefusedForms` accepts — the writer refuses a
 * persona carrying another — so `max` is a whole number.
 */
export function slotToPlain(decl: AST.SlotDeclaration): PlainObject {
  return {
    shape: decl.shape.name,
    max: decl.max?.kind === 'NumberLiteral' ? decl.max.value : null,
  };
}

export function constantToSource(decl: AST.ConstDeclaration): string {
  const override = decl.modifiers.some(
    (modifier) => modifier.type === 'override'
  )
    ? 'override '
    : '';
  // `const X from "./x.md"` is written as it was declared, never as the
  // text the loader read (ADR-066 D1, ADR-006): a document names the file,
  // and reading it back resolves it from the document's own project.
  if (decl.source !== null) {
    const type = decl.type === null ? '' : `${typeToSource(decl.type)} `;
    return `${override}${type}from ${JSON.stringify(decl.source.specifier.value)}`;
  }
  const type = decl.type === null ? '' : `${typeToSource(decl.type)} = `;
  return `${override}${type}${expressionToSource(constantValue(decl))}`;
}

/** File or module constants as a `constants:` section, in declaration order. */
export function constantsToPlain(
  statements: readonly AST.Statement[]
): PlainObject {
  const out: PlainObject = {};
  for (const statement of statements) {
    if (statement.kind === 'ConstDeclaration') {
      out[statement.id.name] = constantToSource(statement);
    }
  }
  return out;
}

/**
 * True when `expression` reads a named value — a bare name, a path, a
 * template, an enum member (ADR-042): its plain document value would be the
 * name as text, which reads back as text.
 */
function readsName(expression: AST.Expression): boolean {
  switch (expression.kind) {
    case 'Identifier':
    case 'PathExpression':
    case 'TemplateLiteral':
    case 'MemberExpression':
      return true;
    case 'ArrayExpression':
      return expression.elements.some(
        (element) =>
          element !== null &&
          element.kind !== 'SpreadElement' &&
          readsName(element)
      );
    case 'ObjectExpression':
      return expression.properties.some(
        (property) =>
          property.kind === 'ObjectKeyValueProperty' &&
          readsName(property.value)
      );
    default:
      return false;
  }
}

/**
 * Keys whose plain value the reader turns back into a bare word — the
 * closed vocabularies and the host key `provider` — so an `Identifier`
 * written plain there comes back an `Identifier`.
 */
const WORD_KEYS: ReadonlySet<string> = new Set([
  'tone',
  'depth',
  'verbosity',
  'context',
  'output_format',
  'tier',
  'provider',
]);

/**
 * A text-valued member — a skill's instructions or description — as a
 * document spells it: the text, or `{ template: "…" }` for a template or a
 * constant (`${Name}`), so the reference travels (ADR-042 D8).
 */
export function textToPlain(expression: AST.Expression): PlainValue {
  switch (expression.kind) {
    case 'TemplateLiteral':
      return { template: templateBodyToSource(expression) };
    case 'Identifier':
    case 'PathExpression':
      return { template: `\${${expressionToSource(expression)}}` };
    default:
      return expressionToPlain(expression);
  }
}

/**
 * A property as the top-level key and plain value the reader reads back, or
 * null when it has none: an alias is written under its canonical key, `name`
 * under the display-name key, an ARAL section or discriminator as itself.
 */
function plainProperty(
  prop: AST.PropertyDeclaration
): { readonly key: string; readonly value: PlainValue } | null {
  if (
    prop.initializer === null ||
    prop.type !== null ||
    prop.optional ||
    prop.decorators.length > 0 ||
    prop.modifiers.length > 0
  ) {
    return null;
  }
  const name = prop.name.name;
  const canonical = canonicalPersonaProperty(name);
  const key =
    canonical === 'name'
      ? DISPLAY_NAME_KEY
      : PLAIN_PROPERTY_KEYS.includes(canonical) ||
          isAralSection(canonical) ||
          isAralDiscriminator(canonical)
        ? canonical
        : null;
  if (key === null) return null;
  // A bare word is plain only where the reader turns it back into one; any
  // other named value travels as source, or `description: Company` would
  // come back as the text "Company" (ADR-042 D8).
  const word = WORD_KEYS.has(key) && prop.initializer.kind === 'Identifier';
  if (!word && readsName(prop.initializer)) return null;
  try {
    return { key, value: expressionToPlain(prop.initializer) };
  } catch {
    return null;
  }
}

/** `Int = 3`, `Channel.Email` — the property after its colon, or null. */
function propertySource(prop: AST.PropertyDeclaration): string | null {
  if (
    prop.optional ||
    prop.decorators.length > 0 ||
    prop.modifiers.length > 0 ||
    (prop.type === null && prop.initializer === null)
  ) {
    return null;
  }
  try {
    const type = prop.type === null ? '' : typeToSource(prop.type);
    const value =
      prop.initializer === null ? '' : expressionToSource(prop.initializer);
    return type !== '' && value !== '' ? `${type} = ${value}` : type + value;
  } catch {
    return null;
  }
}

/** `previous` then each new name not already in it, in order; nulls skipped. */
function unionInOrder(
  previous: PlainValue | undefined,
  names: readonly (string | null)[]
): string[] {
  const out = Array.isArray(previous) ? [...(previous as string[])] : [];
  const seen = new Set(out);
  for (const name of names) {
    if (name !== null && !seen.has(name)) {
      seen.add(name);
      out.push(name);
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
  if (block.route) {
    // A pinned table is written as what it is, path and pin (ADR-067 D4) —
    // never its text, which the reader reads from the project again.
    out.route =
      block.route.value.kind === 'Identifier'
        ? block.route.value.name
        : { table: pinnedTableToPlain(block.route.value) };
  }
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
 * `access { }` as a plain object (ADR-015).
 *
 * The grammar, key for key: one mapping per kind (`resource` keyed by its
 * namespace), each with its settings as written and its rules as a **list** —
 * a rule is an `effect`, an optional `mode`, one key per predicate in the
 * order written, then `resolve_with` and `as`. A predicate appears once per
 * rule (the analyzer refuses a repeat), which is what makes a mapping lossless.
 */
/**
 * `approval { }` as a document writes it (ADR-031, ADR-038) — the inverse of
 * `buildApprovalDeclaration`. Durations as `"15m"`, a decider as `role: name`,
 * `agent: Persona` or `requester: true`, one mapping per entry keyed by what
 * it gates.
 */
export function approvalToPlain(
  decl: AST.PersonaApprovalDeclaration
): PlainObject {
  const duration = (literal: AST.DurationLiteral) =>
    `${literal.value}${literal.unit ?? ''}`;
  const decider = (node: AST.ApprovalDecider, into: PlainObject): void => {
    switch (node.kind) {
      case 'ApprovalRole':
        into.role = node.value.value;
        return;
      case 'ApprovalAgent':
        into.agent = node.persona.name;
        return;
      case 'ApprovalRequester':
        into.requester = true;
        return;
    }
  };
  const out: PlainObject = {};
  if (decl.defaultWithin !== null)
    out.default_within = duration(decl.defaultWithin);
  if (decl.decider !== null) decider(decl.decider, out);
  out.entries = decl.entries.map((entry) => {
    const plain: PlainObject = { [entry.target.name]: entry.name.name };
    if (entry.within !== null) plain.within = duration(entry.within);
    if (entry.decider !== null) decider(entry.decider, plain);
    return plain;
  });
  return out;
}

export function accessToPlain(decl: AST.PersonaAccessDeclaration): PlainObject {
  const out: PlainObject = {};
  const resources: PlainObject = {};

  for (const block of decl.blocks) {
    const body: PlainObject = {};
    for (const setting of block.settings) {
      body[setting.name.name] = Array.isArray(setting.value)
        ? (setting.value as readonly AST.StringLiteral[]).map(
            (item) => item.value
          )
        : (setting.value as AST.Identifier).name;
    }
    body.rules = block.rules.map(accessRuleToPlain);

    if (block.resource.name === 'resource' && block.namespace !== null) {
      // Placed where the first `resource K` block was written, so an export
      // diffs against its source.
      if (!('resource' in out)) out.resource = resources;
      resources[block.namespace.name] = body;
    } else {
      out[block.resource.name] = body;
    }
  }

  if (decl.subjects.length > 0) {
    out.subject = decl.subjects.map((subject) => ({
      verified_by: subject.verifier.value,
      stage: subject.stage.name,
    }));
  }
  if (decl.auditValues !== null) out.audit_values = decl.auditValues.value;
  return out;
}

function accessRuleToPlain(rule: AST.AccessRuleDeclaration): PlainObject {
  const out: PlainObject = { effect: rule.effect };
  if (rule.mode !== null) out.mode = rule.mode.name;
  for (const clause of rule.clauses) {
    out[clause.predicate.name] =
      clause.operand === null ? true : accessOperandToPlain(clause.operand);
  }
  if (rule.resolver !== null) out.resolve_with = rule.resolver.value;
  if (rule.name !== null) out.as = rule.name.name;
  return out;
}

/** A range as the grammar writes it, `"1024..65535"`: one spelling, two places. */
function accessOperandToPlain(operand: AST.AccessOperand): PlainValue {
  switch (operand.kind) {
    case 'StringLiteral':
    case 'NumberLiteral':
      return operand.value;
    case 'AccessRangeOperand':
      return `${operand.min.value}..${operand.max.value}`;
    case 'AccessListOperand':
      return operand.items.map((item) => accessOperandToPlain(item));
  }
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
  // `fn` promises a file in the project (ADR-026 D5). Without the spelling a
  // re-imported `fn` became a host `capability` and lost that check.
  if (decl.spelling === 'fn') out.spelling = 'fn';
  // A persona's own `fn` that replaces nothing keeps its bare key; who
  // declared it is still part of the declaration (ADR-040). An owned key
  // (`Searchable::search`, `Archivist::search`) carries its owner itself.
  if (decl.origin.kind === 'persona' && !decl.origin.redefines) {
    out.owner = decl.origin.name.name;
  }
  if (decl.description) out.description = decl.description.value;
  if (decl.input) out.input = shapeToPlain(decl.input);
  if (decl.output) out.output = shapeToPlain(decl.output);
  return out;
}

/** The same capability as a standalone document, its key as its name. */
export function capabilityToDocument(
  decl: AST.CapabilityDeclaration
): PlainObject {
  return { name: implementationKey(decl), ...capabilityToNative(decl) };
}

/**
 * One interface as a program document body (ADR-040): what it extends, the
 * properties and contracts it requires. Its `fn`s are not repeated here —
 * each is the `capabilities:` entry keyed `Interface::name`.
 *
 * A property's type is written as its PCL source and read back through the
 * parser, as a literal set is. A form with no document spelling — the index
 * signature, the bare method and `readonly` ADR-040 D5 refuses — is refused
 * here too, rather than written as something it is not.
 */
export function interfaceToNative(decl: AST.InterfaceDeclaration): PlainObject {
  assertNoRefusedForms(decl, 'Document export');
  const out: PlainObject = {};
  if ((decl.extends ?? []).length > 0) {
    out.extends = decl.extends.map(referenceToPlain);
  }
  const properties: PlainObject = {};
  const verify: string[] = [];
  for (const member of decl.members) {
    if (member.kind === 'PropertySignature') {
      const name =
        member.name.kind === 'Identifier'
          ? member.name.name
          : member.name.value;
      properties[name] =
        `${typeToSource(member.type)}${member.optional ? '?' : ''}`;
    } else if (member.kind === 'InterfaceContractDeclaration') {
      for (const contract of member.contracts) {
        if (!verify.includes(contract.name)) verify.push(contract.name);
      }
    } else if (member.kind === 'MethodDeclaration') {
      throw new Error(
        `Interface ${decl.id.name}: fn ${member.name.name} reached the writer undesugared — write the program loadProgramFile() or programAsLoaded() returns`
      );
    }
  }
  if (Object.keys(properties).length > 0) out.properties = properties;
  if (verify.length > 0) out.verify = verify;
  return out;
}

/**
 * A type as PCL source, read back by the document loader with the PCL parser.
 *
 * Exhaustive over `TypeNode`, and the only one: the JSON and YAML targets, the
 * Markdown target and this writer all spell a type through it. It used to
 * exist twice, and each copy lacked kinds the other had — a workflow declaring
 * `input: { text: String }` once exported `input: Unknown`. A member with no
 * document form throws rather than writing a placeholder.
 */
export function typeToSource(type: AST.TypeNode): string {
  switch (type.kind) {
    case 'TypeReference': {
      const name = type.typeName.parts.map((part) => part.name).join('::');
      const args = type.typeArguments ?? [];
      return args.length === 0
        ? name
        : `${name}<${args.map(typeToSource).join(', ')}>`;
    }
    case 'UnionType':
      return type.types.map(typeToSource).join(' | ');
    case 'IntersectionType':
      return type.types.map(typeToSource).join(' & ');
    case 'ArrayType':
      return `${typeToSource(type.elementType)}[]`;
    case 'TupleType':
      return `[${type.elements.map(typeToSource).join(', ')}]`;
    case 'ParenthesizedType':
      return `(${typeToSource(type.type)})`;
    case 'ObjectType':
      return `{ ${type.members.map(objectMemberToSource).join(', ')} }`;
    case 'LiteralType':
      return literalSetSource([type.literal.value]);
  }
}

function objectMemberToSource(member: AST.InterfaceMember): string {
  if (member.kind !== 'PropertySignature') {
    throw new Error(
      `A ${member.kind} has no document form: only properties are written for an object type`
    );
  }
  const name =
    member.name.kind === 'Identifier'
      ? member.name.name
      : JSON.stringify(member.name.value);
  return `${member.readonly ? 'readonly ' : ''}${name}${member.optional ? '?' : ''}: ${typeToSource(member.type)}`;
}

/**
 * A `type` alias as a program document's `types:` entry: its type as PCL
 * source, or `{ parameters, type }` when it is generic. Without it, a workflow
 * whose `input` named the alias re-imported as E_TYPE_002 (ADR-006 D6).
 */
export function typeAliasToNative(decl: AST.TypeDeclaration): PlainValue {
  assertNoRefusedForms(decl, 'Document export');
  const type = typeToSource(decl.type);
  if (decl.typeParameters.length === 0) return type;
  return {
    parameters: decl.typeParameters.map(typeParameterToSource),
    type,
  };
}

/** `T`, `T extends String`, `T = String` — one parameter as PCL source. */
export function typeParameterToSource(parameter: AST.TypeParameter): string {
  return (
    parameter.name.name +
    (parameter.constraint
      ? ` extends ${typeToSource(parameter.constraint)}`
      : '') +
    (parameter.default ? ` = ${typeToSource(parameter.default)}` : '')
  );
}

/**
 * An `enum` as a program document's `enums:` entry: each member by name, with
 * its literal value or `null` when it has none. An initializer that is not a
 * literal has no document form, and the analyzer refuses it (E_SEMANTIC_134).
 */
export function enumToNative(decl: AST.EnumDeclaration): PlainObject {
  assertNoRefusedForms(decl, 'Document export');
  const out: PlainObject = {};
  for (const member of decl.members) {
    if (member.initializer === null) {
      out[member.name.name] = null;
      continue;
    }
    const value = enumInitializerValue(member.initializer);
    if (value === null) {
      throw new Error(
        `Enum ${decl.id.name}: member ${member.name.name} has a value that is not a literal, and no document form`
      );
    }
    out[member.name.name] = value;
  }
  return out;
}

function shapeToPlain(shape: AST.CapabilityShape): PlainObject {
  const out: PlainObject = {};
  for (const field of shape.fields) {
    out[field.name.name] = capabilityTypeName(field);
  }
  return out;
}

/**
 * `String`, `Array<String>`, `Path<read>`, `Resource<ticket>`,
 * `{ name: String, color?: String }`, `Array<{ name: String }>`, and `?` when
 * the field is optional — the type as PCL source, through {@link typeToSource},
 * read back by the capability builder with the PCL parser. Every type argument
 * is written: a `Path<write>` exported as `Path` would re-import as a path the
 * capability may both read and write — a wider grant than the file made
 * (ADR-015 D1).
 */
export function capabilityTypeName(field: AST.CapabilityField): string {
  // A top-level literal set is written without its parentheses, as before:
  // `"a" | "b"?` is what earlier documents carry.
  const literals = literalValuesOf(field.type);
  const source =
    literals !== null ? literalSetSource(literals) : typeToSource(field.type);
  // A bound argument (ADR-043 D3) in the PCL spelling of its `fn`: no new
  // key, and the reader splits it back off. Never optional: always supplied.
  if (field.bound !== null) return `${source} = ${field.bound.name}`;
  return `${source}${field.optional ? '?' : ''}`;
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
    } else if (
      member.kind === 'HookDeclaration' &&
      (member as AST.HookDeclaration).capability === null
    ) {
      // A hook is written (`hooks:`); only the refused body form is not.
      lost.push(`a @${(member as AST.HookDeclaration).hookType} body`);
    } else if (
      member.kind === 'PropertyDeclaration' &&
      plainProperty(member as AST.PropertyDeclaration) === null &&
      propertySource(member as AST.PropertyDeclaration) === null
    ) {
      // A property with neither a plain value nor a PCL source form — an
      // optional marker, a value no source printer spells. Named here rather
      // than written as something else.
      lost.push(`property ${(member as AST.PropertyDeclaration).name.name}`);
    }
  }
  return lost;
}

/**
 * A workflow's properties — `name: "…"`, `version: "1.0.0"`, `metadata: { … }`
 * and the like — as the `properties` mapping of its document.
 *
 * The workflow writers used to skip them entirely, so `version` and
 * `description`, which the registry reads, disappeared from every export. A
 * property whose value is a literal (string, number, boolean, null, list,
 * mapping) is written; one with a type annotation, no value, or a value that
 * is an expression has no document spelling and is named by
 * {@link unwritableWorkflowMembers} instead.
 */
export function workflowPropertiesToPlain(
  decl: AST.WorkflowDeclaration
): PlainObject {
  const properties: PlainObject = {};
  for (const member of decl.body.members) {
    if (member.kind !== 'PropertyDeclaration') continue;
    const value = writableWorkflowProperty(member);
    if (value !== undefined) properties[member.name.name] = value;
  }
  return properties;
}

/** The property's document value, or undefined when it has none. */
function writableWorkflowProperty(
  property: AST.PropertyDeclaration
): PlainValue | undefined {
  if (
    property.type !== null ||
    property.initializer === null ||
    property.optional ||
    property.decorators.length > 0 ||
    property.modifiers.length > 0
  ) {
    return undefined;
  }
  try {
    return expressionToPlain(property.initializer);
  } catch {
    return undefined;
  }
}

/**
 * Workflow members that have no document spelling, by name — reported by
 * `pcl gen` on stderr for the JSON and YAML targets, exactly as
 * {@link unwritableMembers} is for a persona, rather than dropped quietly.
 */
export function unwritableWorkflowMembers(
  decl: AST.WorkflowDeclaration
): string[] {
  const lost: string[] = [];
  for (const member of decl.body.members) {
    if (member.kind === 'HookDeclaration' && member.capability === null) {
      lost.push(`a @${member.hookType} body`);
    } else if (
      member.kind === 'PropertyDeclaration' &&
      writableWorkflowProperty(member) === undefined
    ) {
      lost.push(`property ${member.name.name}`);
    }
  }
  return lost;
}

/**
 * An entity's hooks as a document mapping — `{ onActivate: "notify" }` — or
 * null when it declares none (ADR-027 D8). Persona, team and workflow writers
 * share it, and `./hook-builder` reads it back.
 */
export function hooksToPlain(
  members: readonly AST.ASTNode[]
): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const member of members) {
    if (member.kind !== 'HookDeclaration') continue;
    const hook = member as AST.HookDeclaration;
    if (hook.capability !== null) out[hook.hookType] = hook.capability.name;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * `risk: { level, written?, because? }` — the canonical level, the spelling as
 * written when it is a synonym (`minimal`), and the reason (ADR-030). Null when
 * the entity declares no level. `./risk-builder` reads it back.
 */
export function riskToPlain(
  members: readonly AST.ASTNode[]
): Record<string, string> | null {
  const declared = members.find(
    (member): member is AST.RiskDeclaration => member.kind === 'RiskDeclaration'
  );
  if (!declared) return null;
  const out: Record<string, string> = {
    level: declared.level ?? declared.written.name,
  };
  if (declared.level !== null && declared.written.name !== declared.level) {
    out.written = declared.written.name;
  }
  if (declared.because !== null) out.because = declared.because.value;
  return out;
}

/** True when nothing this persona declares would be lost by a document export. */
export function canRoundTrip(decl: AST.PersonaDeclaration): boolean {
  // `extends`, `implements` and `requires(...)` now have a document spelling and
  // are read back by `./persona-builder`, so composing or inheriting no longer
  // costs a round trip (ADR-010). What still has none: methods and hook bodies
  // — reported by `unwritableMembers`, never dropped in silence. A nested
  // persona is not among them: it no longer parses (E_SEMANTIC_126, ADR-039).
  return unwritableMembers(decl).length === 0;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              VALUES
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * A constraint as a document spells it, persona and skill alike: a sentence,
 * `{ text, contract }` when bound, `{ field, op, value }` for an expression,
 * and `{ template[, contract] }` for a template (ADR-042 D8) — its body as PCL
 * source, so a plain string stays text, `${` included.
 */
export function constraintToPlain(
  item: AST.ConstraintItem,
  folded: AST.ConstraintItem = item
): PlainValue {
  switch (item.kind) {
    case 'StringConstraint':
      return item.value;
    case 'BoundConstraint':
      return { text: item.value, contract: item.contract.name };
    case 'ExprConstraint': {
      // The bound is a value with no source spelling here: one that reads a
      // constant is written folded — equal in meaning — never as its name,
      // which would read back as text.
      const value =
        folded.kind === 'ExprConstraint' ? folded.value : item.value;
      if (readsName(value)) {
        throw new Error(
          `Constraint on ${item.field.name}: its bound was not folded — write the program programAsLoaded() folds as the counterpart`
        );
      }
      return {
        field: item.field.name,
        op: item.op,
        value: expressionToPlain(value),
      };
    }
    case 'TemplateConstraint':
      return item.contract === null
        ? { template: templateBodyToSource(item.template) }
        : {
            template: templateBodyToSource(item.template),
            contract: item.contract.name,
          };
  }
}

/** A skill's instructions as a document spells them: text, or `{ template }`. */
export function instructionsToPlain(
  instructions: AST.StringLiteral | AST.TemplateLiteral
): PlainValue {
  return instructions.kind === 'StringLiteral'
    ? instructions.value
    : { template: templateBodyToSource(instructions) };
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
