/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — A program's type surface, and its digest (ADR-073 D4 amended J, D5 amended)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The **type surface** of a loaded program is every type a host exchanges with
 * it as data: each `type` and `enum` it declares, each workflow's input and
 * output, each capability's arguments and result, each persona's `args` and
 * each template's slots — and the names of its teams, which a host addresses.
 *
 * It is read from the shapes the engine itself checks, never from a second
 * reading of the AST:
 *
 * - a workflow end and a declared type through `inputTypeReader` — the reader
 *   `Runtime.load` checks a run's input and output with (ADR-043 D7, F-U4: an
 *   enum is its member **names**);
 * - a capability field through `describeCapabilityType`, on the loaded
 *   program whose aliases the desugaring already followed (ADR-013 D2);
 * - `args` through `classifyParams` on the effective persona — the open
 *   parameters `validatePersonaArgs` admits, each a member name;
 * - slots through the effective persona (ADR-044 D1).
 *
 * The **digest** is a SHA-256 of the surface's canonical JSON (RFC 8785
 * ordering, `canonicalJsonBytes`): of the surface, never of a target's text,
 * so a generated module and the engine that loads the program can each
 * compute it and compare. Declarations are sorted by key, so the order in
 * which a file declares them does not change it; what a type *is* does.
 *
 * Placed in `compose/`, the layer the analyzer, the runtime, the targets and
 * the engine already share: the Python target writes the digest into the
 * module it generates, and the engine recomputes it at `program/load` to
 * refuse a module generated from another program (ADR-073 D4 amended J).
 *
 * @module pcl/compose/type-surface
 */

import type * as AST from '../ast';
import { enumMemberValue } from '../ast';
import { programDigest } from './analysed';
import {
  inputTypeReader,
  lookupsFromProgram,
  type InputTypeReading,
} from './capability-desugar';
import { capabilityRunKey } from './capability-identity';
import { describeCapabilityType, type CarriedType } from './capability-type';
import type { InputType } from './input-type';
import { programAsLoaded } from './loaded-program';
import { resolveEffectivePersona } from './persona-inheritance';
import { classifyParams } from './persona-params';
import { canonicalDeclarations, indexProgramScopes } from './scope';

/** A type on the surface: the engine's shapes, every named type by its key. */
export type SurfaceType =
  | { readonly kind: 'any' }
  | { readonly kind: 'never' }
  | {
      readonly kind: 'scalar';
      readonly name: 'String' | 'Int' | 'Float' | 'Bool' | 'null' | 'Void';
    }
  /** `Path<read>`, `Url`, `Port`…: carried as a string, `Port` as an integer. */
  | { readonly kind: 'resource'; readonly name: string }
  | {
      readonly kind: 'literals';
      readonly values: readonly AST.LiteralTypeValue[];
    }
  | { readonly kind: 'array'; readonly items: SurfaceType }
  | { readonly kind: 'set'; readonly items: SurfaceType }
  | { readonly kind: 'tuple'; readonly elements: readonly SurfaceType[] }
  | {
      readonly kind: 'object';
      readonly fields: readonly SurfaceField[];
      readonly index: SurfaceType | null;
    }
  | { readonly kind: 'union'; readonly members: readonly SurfaceType[] }
  | { readonly kind: 'intersection'; readonly members: readonly SurfaceType[] }
  | { readonly kind: 'option'; readonly inner: SurfaceType }
  | {
      readonly kind: 'map';
      readonly key: SurfaceType;
      readonly value: SurfaceType;
    }
  | {
      readonly kind: 'result';
      readonly value: SurfaceType;
      readonly error: SurfaceType;
    }
  /** A declared `type` or `enum`, by canonical key, with its arguments. */
  | {
      readonly kind: 'ref';
      readonly key: string;
      readonly arguments: readonly SurfaceType[];
    }
  /** A type parameter of the generic declaration being read. */
  | { readonly kind: 'parameter'; readonly name: string };

export interface SurfaceField {
  readonly name: string;
  readonly optional: boolean;
  readonly type: SurfaceType;
}

/** A workflow end, or a declared type's body: read, absent, or refused. */
export type SurfaceReading =
  | { readonly kind: 'declared'; readonly type: SurfaceType }
  | { readonly kind: 'undeclared' }
  | { readonly kind: 'refused'; readonly message: string };

export interface SurfaceTypeDeclaration {
  readonly kind: 'type';
  readonly key: string;
  readonly parameters: readonly {
    readonly name: string;
    readonly constraint: SurfaceType | null;
    readonly default: SurfaceType | null;
  }[];
  readonly body: SurfaceReading;
  readonly node: AST.TypeDeclaration;
}

export interface SurfaceEnumDeclaration {
  readonly kind: 'enum';
  readonly key: string;
  /** In declaration order; a member's value is text only, never on the wire. */
  readonly members: readonly {
    readonly name: string;
    readonly value: AST.LiteralTypeValue;
  }[];
  readonly node: AST.EnumDeclaration;
}

export interface SurfaceWorkflow {
  readonly key: string;
  readonly input: SurfaceReading;
  readonly output: SurfaceReading;
  readonly node: AST.WorkflowDeclaration;
}

export interface SurfaceCapability {
  readonly key: string;
  readonly spelling: 'capability' | 'fn';
  /** Null when a field's type is not carried (refused by E_SEMANTIC_043). */
  readonly input: readonly SurfaceField[] | null;
  readonly output: readonly SurfaceField[] | null;
  readonly node: AST.CapabilityDeclaration;
}

export interface SurfacePersona {
  readonly key: string;
  /** True for a template (ADR-044): its agents are created, never messaged. */
  readonly template: boolean;
  /** The open parameters `args` may bind, sorted by name. */
  readonly args: readonly {
    readonly name: string;
    /** The enum's canonical key. */
    readonly enum: string | null;
    /** The member **names** the runtime admits, in declaration order. */
    readonly members: readonly string[];
    /** True when the parameter has a default. */
    readonly optional: boolean;
  }[];
  /** A template's slots, in order; each takes a string. */
  readonly slots: readonly string[];
  readonly node: AST.PersonaDeclaration;
}

export interface SurfaceTeam {
  readonly key: string;
  readonly node: AST.TeamDeclaration;
}

/** Every list sorted by key, in code-unit order. */
export interface TypeSurface {
  readonly types: readonly (SurfaceTypeDeclaration | SurfaceEnumDeclaration)[];
  readonly workflows: readonly SurfaceWorkflow[];
  readonly capabilities: readonly SurfaceCapability[];
  readonly personas: readonly SurfacePersona[];
  readonly teams: readonly SurfaceTeam[];
}

/** Code-unit order: the same in every locale and every process. */
function byKey(
  a: { readonly key: string },
  b: { readonly key: string }
): number {
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/** An input type as a surface type: every named type by key, never expanded. */
function fromInput(
  type: InputType,
  keyOf: (declaration: object, fallback: string) => string,
  depth = 0
): SurfaceType {
  const recur = (inner: InputType): SurfaceType =>
    fromInput(inner, keyOf, depth + 1);
  switch (type.kind) {
    case 'any':
    case 'never':
      return { kind: type.kind };
    case 'scalar':
      return { kind: 'scalar', name: type.name };
    case 'literals':
      return { kind: 'literals', values: type.values };
    case 'array':
    case 'set':
      return { kind: type.kind, items: recur(type.items) };
    case 'tuple':
      return { kind: 'tuple', elements: type.elements.map(recur) };
    case 'object':
      return {
        kind: 'object',
        fields: type.fields.map((field) => ({
          name: field.name,
          optional: field.optional,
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
    case 'enum':
      return type.declaration === undefined
        ? { kind: 'literals', values: type.members }
        : {
            kind: 'ref',
            key: keyOf(type.declaration, type.name),
            arguments: [],
          };
    case 'alias': {
      const origin = type.origin;
      if (origin?.kind === 'parameter') {
        return { kind: 'parameter', name: origin.name };
      }
      if (origin?.kind === 'declaration') {
        return {
          kind: 'ref',
          key: keyOf(origin.declaration, origin.declaration.id.name),
          arguments: origin.arguments.map(recur),
        };
      }
      // Every alias the reader makes carries its origin; one built by hand
      // is followed, bounded as the reader bounds a chain of aliases.
      return depth >= 64 ? { kind: 'never' } : recur(type.target());
    }
  }
}

/** A carried capability type as a surface type. */
function fromCarried(type: CarriedType): SurfaceType {
  switch (type.kind) {
    case 'scalar':
      return {
        kind: 'scalar',
        name: type.name as 'String' | 'Int' | 'Float' | 'Bool',
      };
    case 'resource':
      return { kind: 'resource', name: type.name };
    case 'literals':
      return { kind: 'literals', values: type.values };
    case 'array':
      return { kind: 'array', items: fromCarried(type.items) };
    case 'object':
      return {
        kind: 'object',
        fields: type.fields.map((field) => ({
          name: field.name,
          optional: field.optional,
          type: fromCarried(field.type),
        })),
        index: null,
      };
    case 'set':
      return { kind: 'set', items: fromCarried(type.items) };
    case 'tuple':
      return { kind: 'tuple', elements: type.elements.map(fromCarried) };
    case 'option':
      return { kind: 'option', inner: fromCarried(type.inner) };
    case 'map':
      // An enum key arrives as its member names, already followed (ADR-043 A1 M4).
      return {
        kind: 'map',
        key:
          type.keys === null
            ? { kind: 'scalar', name: 'String' }
            : { kind: 'literals', values: type.keys },
        value: fromCarried(type.value),
      };
    case 'result':
      return {
        kind: 'result',
        value: fromCarried(type.value),
        error: fromCarried(type.error),
      };
  }
}

function shapeFields(
  shape: AST.CapabilityShape | null
): readonly SurfaceField[] | null {
  const fields: SurfaceField[] = [];
  for (const field of shape?.fields ?? []) {
    const carried = describeCapabilityType(field.type);
    if (carried === null) return null;
    fields.push({
      name: field.name.name,
      optional: field.optional,
      type: fromCarried(carried),
    });
  }
  return fields;
}

function readingOf(
  reading: InputTypeReading | null,
  keyOf: (declaration: object, fallback: string) => string
): SurfaceReading {
  if (reading === null) return { kind: 'undeclared' };
  return reading.ok
    ? { kind: 'declared', type: fromInput(reading.type, keyOf) }
    : { kind: 'refused', message: reading.message };
}

/**
 * The type surface of `program` — the parsed, declared or loaded form; it
 * is read as the runtime loads it (`programAsLoaded`, idempotent).
 */
export function readTypeSurface(program: AST.Program): TypeSurface {
  const loaded = programAsLoaded(program);
  const scopes = indexProgramScopes(loaded.statements);
  const reader = inputTypeReader(loaded.statements);
  const lookups = lookupsFromProgram(loaded);
  const keyOf = (declaration: object, fallback: string): string =>
    scopes.keyOf(declaration as AST.Statement) ?? fallback;

  const types: (SurfaceTypeDeclaration | SurfaceEnumDeclaration)[] = [];
  const workflows: SurfaceWorkflow[] = [];
  const capabilities: SurfaceCapability[] = [];
  const personas: SurfacePersona[] = [];
  const teams: SurfaceTeam[] = [];

  for (const { key, declaration } of canonicalDeclarations(scopes)) {
    switch (declaration.kind) {
      case 'EnumDeclaration': {
        const node = declaration as AST.EnumDeclaration;
        types.push({
          kind: 'enum',
          key,
          members: node.members.map((member) => ({
            name: member.name.name,
            // A member with no literal value was refused (E_SEMANTIC_134);
            // its name stands for it here, as an unvalued member's does.
            value: enumMemberValue(member) ?? member.name.name,
          })),
          node,
        });
        break;
      }
      case 'TypeDeclaration': {
        const node = declaration as AST.TypeDeclaration;
        const read = reader.declaration(node);
        types.push({
          kind: 'type',
          key,
          parameters: read.ok
            ? read.parameters.map((parameter) => ({
                name: parameter.name,
                constraint:
                  parameter.constraint === null
                    ? null
                    : fromInput(parameter.constraint, keyOf),
                default:
                  parameter.default === null
                    ? null
                    : fromInput(parameter.default, keyOf),
              }))
            : node.typeParameters.map((parameter) => ({
                name: parameter.name.name,
                constraint: null,
                default: null,
              })),
          body: read.ok
            ? { kind: 'declared', type: fromInput(read.type, keyOf) }
            : { kind: 'refused', message: read.message },
          node,
        });
        break;
      }
      case 'WorkflowDeclaration': {
        const node = declaration as AST.WorkflowDeclaration;
        workflows.push({
          key,
          input: readingOf(reader.workflow(node, 'input'), keyOf),
          output: readingOf(reader.workflow(node, 'output'), keyOf),
          node,
        });
        break;
      }
      case 'CapabilityDeclaration': {
        const node = declaration as AST.CapabilityDeclaration;
        capabilities.push({
          key: capabilityRunKey(node, lookups),
          spelling: node.spelling,
          input: shapeFields(node.input),
          output: shapeFields(node.output),
          node,
        });
        break;
      }
      case 'PersonaDeclaration': {
        const node = declaration as AST.PersonaDeclaration;
        const effective = resolveEffectivePersona(node, lookups);
        personas.push({
          key,
          template: effective.slots.length > 0,
          args: classifyParams(effective).open.map((entry) => ({
            name: entry.param.name,
            enum: entry.param.enumKey,
            members: entry.param.members.map((member) => member.name),
            optional: entry.param.default !== null,
          })),
          slots: effective.slots.map((slot) => slot.name),
          node,
        });
        break;
      }
      case 'TeamDeclaration':
        teams.push({ key, node: declaration as AST.TeamDeclaration });
        break;
    }
  }

  return {
    types: types.sort(byKey),
    workflows: workflows.sort(byKey),
    capabilities: capabilities.sort(byKey),
    personas: personas.sort(byKey),
    teams: teams.sort(byKey),
  };
}

/**
 * A reading as the digest sees it: a refusal's wording is a message, not a
 * type, and rewording one must not make a module stale.
 */
function canonicalReading(reading: SurfaceReading): object {
  return reading.kind === 'refused' ? { kind: 'refused' } : reading;
}

/** The surface as plain JSON: every AST node and message left out. */
function canonicalSurface(surface: TypeSurface): object {
  return {
    version: 1,
    types: surface.types.map((type) =>
      type.kind === 'enum'
        ? { kind: 'enum', key: type.key, members: type.members }
        : {
            kind: 'type',
            key: type.key,
            parameters: type.parameters,
            body: canonicalReading(type.body),
          }
    ),
    workflows: surface.workflows.map(({ key, input, output }) => ({
      key,
      input: canonicalReading(input),
      output: canonicalReading(output),
    })),
    capabilities: surface.capabilities.map(
      ({ key, spelling, input, output }) => ({ key, spelling, input, output })
    ),
    personas: surface.personas.map(({ key, template, args, slots }) => ({
      key,
      template,
      args,
      slots,
    })),
    teams: surface.teams.map(({ key }) => ({ key })),
  };
}

/**
 * `sha256:<hex>` of the canonical JSON of `surface`. What a module generated
 * by `pcl gen -t python` carries as `PROGRAM.surface`, and what the engine
 * recomputes from the program it loads (ADR-073 D4 amended J).
 */
export function typeSurfaceDigest(surface: TypeSurface): string {
  return `sha256:${programDigest(canonicalSurface(surface))}`;
}
