/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — reading a `skill` declaration from a document (ADR-006 D6, ADR-009 D3)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The inverse of `skillToNative`. It exists for the reason the capability
 * reader exists, and the consequence of its absence was worse.
 *
 * The JSON and YAML targets emit a top-level `skills` map. Nothing read it
 * back, so a two-line program
 *
 *     skill Careful { instructions: "x" }
 *     persona Auditor requires(Careful) { intent: "y" }
 *
 * exported to JSON and re-read gave `E_SEMANTIC_027 Unknown skill: Careful`,
 * telling the author to declare a skill the document in front of them already
 * contained. The persona's `requires` survived the trip and the fragment it
 * names did not — and a fragment carries `verify { }` bindings, so what
 * disappeared was not prose but a **contract**: a governed persona came back
 * ungoverned, which is the exact failure ADR-006 D6 was written to prevent and
 * the third time this class of loss has been found here.
 *
 * `constraints` and `verify` are read by the persona builder's own readers via
 * `readSharedBlocks`: a skill is a contract fragment carrying the same two
 * blocks, built from the same AST nodes, and a second copy of that code would
 * be a second thing to forget.
 *
 * @module @pcl/loader/skill-builder
 */

import type * as AST from '../ast';
import type { ErrorCodeType, PCLError, Span } from '../types';
import { ErrorCode } from '../types';
import { field, type DocMap, type DocValue } from './document';
import { readSharedBlocks, toIdentifier } from './persona-builder';
import { readTemplate } from './named-value-builder';
import {
  expressionOfPlain,
  readFrontmatter,
  type FrontmatterValue,
} from '../compose/skill-frontmatter';

/**
 * Keys a skill document carries — the same table `skillToNative` writes, so a
 * member added to one and forgotten in the other fails the round-trip test
 * rather than vanishing from somebody's export.
 */
export const SKILL_KEYS: readonly string[] = [
  'name',
  'id',
  'description',
  'instructions',
  'items',
  'category',
  'tools',
  'dependencies',
  'examples',
  'constraints',
  'verify',
  // The SKILL.md fields a skill carries and never applies.
  'frontmatter',
  // `skill X … on_demand` (ADR-053 A3): served by load_skill, not composed.
  'on_demand',
  // `skill X from "…"` (ADR-053 D5): the reference, alone.
  'from',
];

/** A document value as plain data, every key kept as written. */
function plainOfDoc(value: DocValue): FrontmatterValue {
  if (value.kind === 'scalar') return value.value;
  if (value.kind === 'seq') return value.items.map(plainOfDoc);
  return Object.fromEntries(
    value.entries.map((entry) => [entry.key, plainOfDoc(entry.value)])
  );
}

/** Keys whose value is a list of plain strings. */
const STRING_LIST_KEYS = new Map<
  string,
  | 'SkillItemsDeclaration'
  | 'SkillToolsDeclaration'
  | 'SkillDependenciesDeclaration'
>([
  ['items', 'SkillItemsDeclaration'],
  ['tools', 'SkillToolsDeclaration'],
  ['dependencies', 'SkillDependenciesDeclaration'],
]);

export interface BuiltSkill {
  readonly skill: AST.SkillDeclaration | null;
  readonly errors: readonly PCLError[];
}

/**
 * Builds one skill from a document mapping.
 *
 * `name` comes from the caller: a program document carries it as the key, which
 * is the fragment's identity — it is what a persona's `requires(...)` resolves
 * against, so nothing inside the mapping may override it.
 */
export function buildSkill(
  name: string,
  root: DocMap,
  nameSpan: Span
): BuiltSkill {
  const errors: PCLError[] = [];
  const error = (
    code: ErrorCodeType,
    message: string,
    span: Span,
    suggestion?: string
  ): void => {
    errors.push({
      code,
      message: suggestion ? `${message}\n\nSuggestion: ${suggestion}` : message,
      span,
    });
  };

  const identifier = toIdentifier(name);
  if (identifier === null) {
    error(
      ErrorCode.PARSE_INVALID_FIELD_TYPE,
      `"${name}" cannot name a skill`,
      nameSpan,
      'A name starts with a letter or "_" and continues with letters, digits or "_"'
    );
    return { skill: null, errors };
  }

  for (const item of root.entries) {
    if (SKILL_KEYS.includes(item.key)) continue;
    error(
      ErrorCode.PARSE_UNKNOWN_FIELD,
      `Unknown field "${item.key}" in a skill document`,
      item.keySpan,
      `Known fields: ${SKILL_KEYS.join(', ')}`
    );
  }

  // `{ from: "code-review" }` — a skill whose text is a SKILL.md of the
  // project (ADR-053). The loader resolves it as it resolves the file's own
  // `skill X from "…"`; a second text beside it would be a second body.
  // `on_demand: true` (ADR-053 A3): a boolean, nothing coerced.
  const onDemandValue = field(root, 'on_demand');
  let onDemand = false;
  if (onDemandValue !== undefined) {
    if (
      onDemandValue.kind === 'scalar' &&
      typeof onDemandValue.value === 'boolean'
    ) {
      onDemand = onDemandValue.value;
    } else {
      error(
        ErrorCode.PARSE_INVALID_FIELD_TYPE,
        '"on_demand" must be true or false',
        onDemandValue.span,
        'on_demand: true'
      );
    }
  }

  const from = field(root, 'from');
  if (from !== undefined) {
    for (const item of root.entries) {
      if (
        item.key === 'from' ||
        item.key === 'id' ||
        item.key === 'name' ||
        item.key === 'on_demand'
      ) {
        continue;
      }
      if (!SKILL_KEYS.includes(item.key)) continue; // reported above
      error(
        ErrorCode.PARSE_CONFLICTING_FIELD,
        `"${item.key}" beside "from": the SKILL.md is the skill's body`,
        item.keySpan,
        'Keep from alone. To add checks, declare a second skill with verify and require both (ADR-053 D1)'
      );
    }
    if (from.kind !== 'scalar' || typeof from.value !== 'string') {
      error(
        ErrorCode.PARSE_INVALID_FIELD_TYPE,
        '"from" must be a string',
        from.span,
        'from: "code-review" (an installed skill) or from: "./skills/review/SKILL.md"'
      );
    }
    if (errors.length > 0) return { skill: null, errors };
    const specifier = (from as { value: string }).value;
    const sourceSpan = from.span;
    return {
      skill: {
        kind: 'SkillDeclaration',
        decorators: [],
        modifiers: [],
        id: { kind: 'Identifier', name: identifier, span: nameSpan },
        typeParameters: [],
        body: { kind: 'SkillBody', members: [], span: sourceSpan },
        source: {
          kind: 'SkillSource',
          specifier: {
            kind: 'StringLiteral',
            value: specifier,
            raw: JSON.stringify(specifier),
            span: sourceSpan,
          },
          file: null,
          span: sourceSpan,
        },
        ...(onDemand ? { onDemand: true } : {}),
        span: root.span,
      },
      errors,
    };
  }

  const members: AST.SkillMember[] = [];

  const stringOf = (value: DocValue, label: string): string | null => {
    if (value.kind === 'scalar' && typeof value.value === 'string') {
      return value.value;
    }
    error(
      ErrorCode.PARSE_INVALID_FIELD_TYPE,
      `"${label}" must be a string`,
      value.span
    );
    return null;
  };

  const literal = (value: string, span: Span): AST.StringLiteral => ({
    kind: 'StringLiteral',
    value,
    raw: JSON.stringify(value),
    span,
  });

  // Text, or `{ template: "…" }` reading file and module constants
  // (ADR-042 D8) — what `textToPlain` writes for instructions and
  // description.
  const textOf = (
    value: DocValue,
    label: string
  ): AST.StringLiteral | AST.TemplateLiteral | null => {
    if (value.kind === 'map' && field(value, 'template') !== undefined) {
      return readTemplate(value, label, errors);
    }
    const text = stringOf(value, label);
    return text === null ? null : literal(text, value.span);
  };

  // The two blocks a fragment shares with a persona, read by the persona's own
  // readers and keyed so they can be re-inserted in document order below.
  const shared = readSharedBlocks(root);
  errors.push(...shared.errors);
  const blocks = new Map<string, AST.SkillMember>();
  for (const member of shared.members) {
    if (member.kind === 'ConstraintBlock') blocks.set('constraints', member);
    if (member.kind === 'PersonaVerifyDeclaration') {
      blocks.set('verify', member);
    }
  }

  // In **document order**, as the persona builder reads its own members: the
  // writer emits a skill in declaration order, so reading it back in a fixed
  // order of our own would make the declaration differ from its source by the
  // arrangement of its members alone.
  for (const item of root.entries) {
    const value = item.value;

    const block = blocks.get(item.key);
    if (block) {
      members.push(block);
      continue;
    }

    const listKind = STRING_LIST_KEYS.get(item.key);
    if (listKind) {
      if (value.kind !== 'seq') {
        error(
          ErrorCode.PARSE_INVALID_FIELD_TYPE,
          `"${item.key}" must be a list of strings`,
          value.span,
          `${item.key}: ["one", "two"]`
        );
        continue;
      }

      const entries: AST.StringLiteral[] = [];
      for (const element of value.items) {
        const text = stringOf(element, `${item.key}[]`);
        if (text !== null) entries.push(literal(text, element.span));
      }

      if (listKind === 'SkillItemsDeclaration') {
        members.push({ kind: listKind, items: entries, span: value.span });
      } else if (listKind === 'SkillToolsDeclaration') {
        members.push({ kind: listKind, tools: entries, span: value.span });
      } else {
        members.push({
          kind: listKind,
          dependencies: entries,
          span: value.span,
        });
      }
      continue;
    }

    switch (item.key) {
      case 'name':
      case 'id':
        // The identity is the key the caller passed; a repeated `id` inside is
        // not a second name.
        continue;

      case 'instructions': {
        const instructions = textOf(value, 'instructions');
        if (instructions !== null) {
          members.push({
            kind: 'SkillInstructionsDeclaration',
            instructions,
            span: value.span,
          });
        }
        continue;
      }

      case 'category': {
        const text = stringOf(value, 'category');
        if (text !== null) {
          members.push({
            kind: 'SkillCategoryDeclaration',
            category: literal(text, value.span),
            span: value.span,
          });
        }
        continue;
      }

      case 'description': {
        // No dedicated node: it is the property a `.pcl` skill writes, and
        // `skillToNative` reads it back off the same property.
        const description = textOf(value, 'description');
        if (description !== null) {
          members.push({
            kind: 'PropertyDeclaration',
            decorators: [],
            modifiers: [],
            name: {
              kind: 'Identifier',
              name: 'description',
              span: item.keySpan,
            },
            optional: false,
            type: null,
            initializer: description,
            span: value.span,
          });
        }
        continue;
      }

      case 'frontmatter': {
        // The analyzer's own reading, so a document is refused for what the
        // `.pcl` spelling is refused for.
        const plain = plainOfDoc(value);
        const reading = readFrontmatter(plain, value.span);
        if (!reading.ok) {
          for (const problem of reading.problems) {
            error(
              problem.kind === 'unknown-key'
                ? ErrorCode.PARSE_UNKNOWN_FIELD
                : ErrorCode.PARSE_INVALID_FIELD_TYPE,
              problem.message,
              problem.span ?? value.span,
              problem.suggestion
            );
          }
          continue;
        }
        members.push({
          kind: 'PropertyDeclaration',
          decorators: [],
          modifiers: [],
          name: { kind: 'Identifier', name: 'frontmatter', span: item.keySpan },
          optional: false,
          type: null,
          initializer: expressionOfPlain(plain, value.span),
          span: value.span,
        });
        continue;
      }

      case 'examples': {
        if (value.kind !== 'seq') {
          error(
            ErrorCode.PARSE_INVALID_FIELD_TYPE,
            '"examples" must be a list of { description, code } mappings',
            value.span
          );
          continue;
        }
        const built: AST.SkillExample[] = [];
        for (const element of value.items) {
          if (element.kind !== 'map') {
            error(
              ErrorCode.PARSE_INVALID_FIELD_TYPE,
              '"examples[]" must be a mapping',
              element.span,
              'examples: [{ description: "…", code: "…" }]'
            );
            continue;
          }
          const describedBy = field(element, 'description');
          const code = field(element, 'code');
          if (describedBy === undefined || code === undefined) {
            error(
              ErrorCode.PARSE_MISSING_FIELD,
              'An example needs "description" and "code"',
              element.span
            );
            continue;
          }
          const text = stringOf(describedBy, 'examples[].description');
          const source = stringOf(code, 'examples[].code');
          if (text === null || source === null) continue;

          built.push({
            kind: 'SkillExample',
            description: literal(text, describedBy.span),
            code: literal(source, code.span),
            span: element.span,
          });
        }
        members.push({
          kind: 'SkillExamplesDeclaration',
          examples: built,
          span: value.span,
        });
        continue;
      }

      default:
        // Already reported by the unknown-key pass above.
        continue;
    }
  }

  if (errors.length > 0) return { skill: null, errors };

  const skill: AST.SkillDeclaration = {
    kind: 'SkillDeclaration',
    decorators: [],
    modifiers: [],
    id: { kind: 'Identifier', name: identifier, span: nameSpan },
    typeParameters: [],
    body: { kind: 'SkillBody', members, span: root.span },
    source: null,
    ...(onDemand ? { onDemand: true } : {}),
    span: root.span,
  };

  return { skill, errors };
}
