#!/usr/bin/env node
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the Python SDK's protocol vocabulary, generated (ADR-073 D4 amended H, I)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * One source for the vocabulary of the Python SDK, never written twice by hand:
 *
 * - `sdk/python/src/pcl_sdk/_generated_protocol.py` — the protocol models, from
 *   `src/engine/protocol/pcl.engine.v1.schema.json`: one `dataclass(frozen=True,
 *   slots=True, kw_only=True)` per object `$def` (nested objects hoisted and
 *   named after their parent), one `Literal` alias per closed vocabulary, one
 *   union per `oneOf`, one event class per `RuntimeEventType`, with the decoder
 *   (`from_wire`) and encoder (`to_wire`) of each. A field the schema marks
 *   `x-pcl-secret` is a `Secret` and never appears in a `repr`; `caller` never
 *   appears in a `repr` either.
 * - `sdk/python/src/pcl_sdk/_generated_errors.py` — the `PclError` subclasses of
 *   the `WorkflowErrorCode` taxonomy (`src/runtime/workflow/errors.ts`: one
 *   class per TypeScript class that fixes a `code`, the same name) and the
 *   closed code vocabularies (the schema's, and the remote route's
 *   `EXECUTE_ERRORS`, `src/http/routes/execute.ts`).
 *
 * Why `scripts/` and not `sdk/python/tools/`: the generator reads three files
 * of the TypeScript tree (the schema, the error taxonomy, the remote route's
 * error table) that an sdist does not carry, so it belongs to the repository
 * and not to the package, beside `build-engine-sea.mjs`; the generated files
 * are checked in, so building the Python package needs neither Node nor this
 * script.
 *
 * Staleness: the header of each generated file records the SHA-256 of every
 * source it was generated from (line endings normalised). `--check` regenerates
 * in memory and fails when a file differs; `sdk/python/tests/test_generated_
 * vocabulary.py` runs it, and also recomputes the hashes in pure Python.
 *
 * Usage: node scripts/generate-python-protocol.mjs [--check]
 *
 * @module scripts/generate-python-protocol
 */

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMA = 'src/engine/protocol/pcl.engine.v1.schema.json';
const ERRORS_TS = 'src/runtime/workflow/errors.ts';
const EXECUTE_TS = 'src/http/routes/execute.ts';
const OUT_PROTOCOL = 'sdk/python/src/pcl_sdk/_generated_protocol.py';
const OUT_ERRORS = 'sdk/python/src/pcl_sdk/_generated_errors.py';

const read = (path) =>
  readFileSync(join(ROOT, path), 'utf8').replace(/\r\n/g, '\n');
const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

const schemaText = read(SCHEMA);
const schema = JSON.parse(schemaText);
const defs = schema.$defs;

// ─────────────────────────────────────────────────────────────────────────────
// Names
// ─────────────────────────────────────────────────────────────────────────────

const PY_KEYWORDS = new Set([
  'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break',
  'class', 'continue', 'def', 'del', 'elif', 'else', 'except', 'finally',
  'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'nonlocal',
  'not', 'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield',
]);

/** `personaId` → `persona_id`, `baseURL` → `base_url`, `ml-dsa-65` → `ml_dsa_65`. */
function snake(name) {
  let out = name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .toLowerCase()
    .replace(/^_+|_+$/g, '');
  if (/^[0-9]/.test(out)) out = `_${out}`;
  return PY_KEYWORDS.has(out) ? `${out}_` : out;
}

/** `persona:args-refused` → `PersonaArgsRefused`. */
function pascal(name) {
  return name
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join('');
}

const upperFirst = (s) => s[0].toUpperCase() + s.slice(1);

/** The generated name of a `$def`, where the SDK's vocabulary names it differently. */
const RENAMED = {
  ResponseConfidence: 'Confidence',
  EngineError: 'EngineErrorFrame',
  CallbackError: 'CallbackErrorFrame',
};
const defName = (name) => RENAMED[name] ?? name;

/** Framing: built by the channel by hand, not part of the data vocabulary. */
const FRAMING = new Set([
  'JsonRpcVersion', 'RequestId', 'JsonValue', 'JsonObject', 'HostRequest',
  'EngineRequest', 'HostNotification', 'EngineNotification', 'HostResponse',
  'EngineResponse', 'HostFrame', 'EngineFrame', 'CallbackOrigin',
  'CallbackWithin',
]);

/** Replaced by one class per event type (`RuntimeEventType`). */
const EVENT_PARAMS = 'EventParams';

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

/** Everything emitted, in order. */
const literals = new Map(); // alias name → {values, doc}
const classes = new Map(); // class name → spec
const unions = new Map(); // union name → spec
const aliases = new Map(); // simple alias name → {py, decode}
const anyOfs = new Map(); // name → member types

function fail(message) {
  throw new Error(`generate-python-protocol: ${message}`);
}

const prim = (py, decode) => ({ k: 'prim', py, decode });
const T_STR = prim('str', 'string');
const T_INT = prim('int', 'integer');
const T_FLOAT = prim('float', 'number');
const T_BOOL = prim('bool', 'boolean');

function refName(ref) {
  return ref.replace('#/$defs/', '');
}

/** The type a `$def` stands for, by reference. */
function defType(name) {
  const node = defs[name];
  if (node === undefined) fail(`unknown $def ${name}`);
  if (name === 'JsonValue') return { k: 'json' };
  if (name === 'JsonObject') return { k: 'jsonobj' };
  if (name === 'RequestId') return { k: 'alias', name: 'RequestId', py: 'int' };
  const target = defName(name);
  const kind = defKind(node);
  if (kind === 'class') return { k: 'class', name: target };
  if (kind === 'union') return { k: 'union', name: target };
  if (kind === 'literal') return { k: 'lit', name: target };
  if (kind === 'alias') return { k: 'alias', name: target };
  fail(`$def ${name} has no Python form`);
}

function defKind(node) {
  if (node.enum !== undefined || node.const !== undefined) return 'literal';
  if (node.anyOf !== undefined) {
    return node.anyOf.every((x) => x.$ref && defKind(defs[refName(x.$ref)]) === 'literal')
      ? 'literal'
      : 'alias';
  }
  if (node.oneOf !== undefined) return 'union';
  if (node.type === 'object' && node.properties !== undefined) return 'class';
  if (node.type === 'object') return 'alias';
  return 'alias';
}

const nullType = (t) => t.k === 'none';

function isNullable(node) {
  if (node.anyOf?.some((x) => x.type === 'null')) return true;
  if (Array.isArray(node.type) && node.type.includes('null')) return true;
  if (node.enum?.includes(null)) return true;
  return false;
}

/** A union of anonymous members: a named alias with a decoder that tries each. */
function hoistAnyOf(name, members) {
  anyOfs.set(name, members);
  return { k: 'anon', name };
}

/** Registers (or reuses) a literal alias; returns its type. */
function hoistLiteral(name, values, doc) {
  const key = JSON.stringify(values);
  const existing = literals.get(name);
  if (existing !== undefined && JSON.stringify(existing.values) !== key) {
    fail(`literal alias ${name} declared twice with different values`);
  }
  literals.set(name, { values, doc });
  return { k: 'lit', name };
}

/** Converts a schema node into a type. `hint` names anything hoisted from it. */
function convert(node, hint) {
  if (node.$ref !== undefined) return defType(refName(node.$ref));
  if (node.const !== undefined) {
    return hoistLiteral(hint, [node.const]);
  }
  if (node.enum !== undefined) {
    const values = node.enum.filter((v) => v !== null);
    const lit = hoistLiteral(hint, values);
    return node.enum.includes(null) ? { k: 'opt', inner: lit } : lit;
  }
  if (node.oneOf !== undefined) return convertUnion(node, hint);
  if (node.anyOf !== undefined) {
    const members = node.anyOf.filter((x) => x.type !== 'null');
    const nullable = node.anyOf.some((x) => x.type === 'null');
    let inner;
    if (members.length === 1) {
      inner = convert(members[0], hint);
    } else {
      inner = hoistAnyOf(hint, members.map((m, i) => convert(m, `${hint}${i}`)));
    }
    return nullable ? { k: 'opt', inner } : inner;
  }
  if (Array.isArray(node.type)) {
    const members = node.type.filter((t) => t !== 'null');
    const nullable = node.type.includes('null');
    // JSON arrays of primitive type names: `["string","number"]`.
    const make = (t) =>
      t === 'string' ? T_STR : t === 'integer' ? T_INT : t === 'number' ? T_FLOAT : t === 'boolean' ? T_BOOL : fail(`type ${t} in ${hint}`);
    const inner = members.length === 1 ? make(members[0]) : hoistAnyOf(hint, members.map(make));
    return nullable ? { k: 'opt', inner } : inner;
  }
  switch (node.type) {
    case 'string':
      return T_STR;
    case 'integer':
      return T_INT;
    case 'number':
      return T_FLOAT;
    case 'boolean':
      return T_BOOL;
    case 'null':
      return { k: 'none' };
    case 'array':
      return { k: 'list', item: convert(node.items, `${hint}Item`) };
    case 'object': {
      if (node.properties !== undefined) {
        hoistClass(hint, node);
        return { k: 'class', name: hint };
      }
      if (node.additionalProperties && typeof node.additionalProperties === 'object') {
        const value = convert(node.additionalProperties, `${hint}Value`);
        const keys = node.propertyNames ? convert(node.propertyNames, `${hint}Key`) : null;
        return { k: 'map', value, keys };
      }
      return { k: 'jsonobj' };
    }
    default:
      fail(`cannot convert ${JSON.stringify(node).slice(0, 80)} (${hint})`);
  }
}

/**
 * Names the variant of a `oneOf` object: after the constants that tell it from
 * its siblings, else after the first required key no sibling requires.
 */
function variantSuffix(variant, siblings) {
  const objects = siblings.filter((v) => v.properties !== undefined);
  const constsOf = (v) =>
    Object.entries(v.properties ?? {})
      .filter(([, p]) => p.const !== undefined)
      .map(([k, p]) => [k, p.const]);
  const varying = constsOf(variant).filter(([k, value]) =>
    objects.some(
      (other) => other !== variant && other.properties?.[k]?.const !== value
    )
  );
  if (varying.length > 0) {
    return varying.map(([, value]) => pascal(String(value))).join('');
  }
  const unique = [...(variant.required ?? [])].reverse().find((key) =>
    objects.every(
      (other) => other === variant || !(other.required ?? []).includes(key)
    )
  );
  return unique === undefined ? '' : pascal(unique);
}

function convertUnion(node, hint) {
  const variants = [];
  const used = new Set();
  node.oneOf.forEach((variant, index) => {
    if (variant.$ref !== undefined) {
      variants.push({ type: defType(refName(variant.$ref)), spec: null });
    } else if (variant.const !== undefined) {
      variants.push({ type: { k: 'literal-value', value: variant.const }, spec: null });
    } else if (variant.type === 'object' && variant.properties !== undefined) {
      let suffix = variantSuffix(variant, node.oneOf) || `Variant${index + 1}`;
      let name = `${hint}${suffix}`;
      if (used.has(name)) name = `${name}${index + 1}`;
      used.add(name);
      hoistClass(name, variant);
      variants.push({ type: { k: 'class', name }, spec: variant });
    } else {
      fail(`oneOf variant of ${hint} has no Python form`);
    }
  });
  unions.set(hint, { name: hint, variants, doc: node.description });
  return { k: 'union', name: hint };
}

function hoistClass(name, node) {
  const fingerprint = JSON.stringify(node);
  const known = classes.get(name);
  if (known !== undefined) {
    if (known.fingerprint !== fingerprint) {
      fail(`class ${name} hoisted twice from different schemas`);
    }
    return;
  }
  // Reserve first: a recursive reference must find it.
  const spec = {
    name,
    fingerprint,
    doc: node.description,
    source: node['x-pcl-source'],
    fields: [],
  };
  classes.set(name, spec);
  const required = new Set(node.required ?? []);
  const seen = new Map();
  for (const [wire, property] of Object.entries(node.properties)) {
    const py = snake(wire);
    if (seen.has(py)) fail(`${name}: ${wire} and ${seen.get(py)} are both ${py}`);
    seen.set(py, wire);
    const type = convert(property, `${name}${pascal(wire)}`);
    const isConst = property.const !== undefined;
    const nullable = isNullable(property);
    if (nullable && !required.has(wire)) {
      fail(`${name}.${wire} is nullable and optional: absent and null would be indistinguishable`);
    }
    spec.fields.push({
      py,
      wire,
      type,
      required: required.has(wire),
      nullable,
      secret: property['x-pcl-secret'] === true,
      hidden: wire === 'caller',
      constValue: isConst ? property.const : undefined,
      doc: property.description,
    });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Walk the schema from its roots
// ─────────────────────────────────────────────────────────────────────────────

const methods = schema['x-pcl-methods'];
const notifications = schema['x-pcl-notifications'];
const roots = new Set();
for (const entry of [...Object.values(methods), ...Object.values(notifications)]) {
  roots.add(entry.params);
  if (entry.result !== undefined) roots.add(entry.result);
}

/** Every `$def` the schema names that is not framing; every one must be reachable. */
const reachable = new Set();
function reach(name) {
  if (reachable.has(name)) return;
  reachable.add(name);
  const visit = (node) => {
    if (node === null || typeof node !== 'object') return;
    if (typeof node.$ref === 'string') reach(refName(node.$ref));
    for (const [key, value] of Object.entries(node)) {
      if (key === 'x-pcl-source' || key === 'description') continue;
      visit(value);
    }
  };
  visit(defs[name]);
}
// The error objects of the framing responses are data the SDK reads and writes
// (the engine's `{code, message}`, the host's `{code, type}`), so they are roots.
roots.add('CallbackError');
roots.add('EngineError');
for (const root of roots) reach(root);

const unreachable = Object.keys(defs).filter(
  (name) =>
    !FRAMING.has(name) && !reachable.has(name) && name !== EVENT_PARAMS
);
if (unreachable.length > 0) {
  fail(`$defs unreachable from any method or notification (declared-inert vocabulary): ${unreachable.join(', ')}`);
}

for (const name of Object.keys(defs)) {
  if (FRAMING.has(name) || name === EVENT_PARAMS) continue;
  if (!reachable.has(name)) continue;
  const node = defs[name];
  const kind = defKind(node);
  const target = defName(name);
  if (kind === 'class') {
    hoistClass(target, node);
  } else if (kind === 'union') {
    convertUnion(node, target);
  } else if (kind === 'literal') {
    if (node.anyOf !== undefined) {
      // A union of literal aliases (ErrorCode): one alias of all the values.
      const values = node.anyOf.flatMap((x) => defs[refName(x.$ref)].enum);
      hoistLiteral(target, values, node.description);
    } else {
      hoistLiteral(target, node.enum ?? [node.const], node.description);
    }
  } else {
    const type = convert(node, target);
    aliases.set(target, { type, doc: node.description });
  }
}

// Each event variant's `data`, typed from its closed shape: converted here, so
// the classes it hoists are emitted with every other class.
const eventData = new Map(); // event type → type of its data
for (const branch of defs[EVENT_PARAMS].oneOf ?? []) {
  const type = branch?.properties?.type?.const;
  const data = branch?.properties?.data;
  if (typeof type !== 'string' || data === undefined) {
    fail('an EventParams variant has no const type or no data');
  }
  if (eventData.has(type)) fail(`event ${type} is declared twice`);
  eventData.set(type, convert(data, `${pascal(type)}EventData`));
}

// ─────────────────────────────────────────────────────────────────────────────
// Emission
// ─────────────────────────────────────────────────────────────────────────────

const pyString = (s) => JSON.stringify(s);
const pyLiteralValue = (v) =>
  typeof v === 'string' ? pyString(v) : v === true ? 'True' : v === false ? 'False' : String(v);

/** The Python annotation of a type. */
function ann(t) {
  switch (t.k) {
    case 'prim':
      return t.py;
    case 'json':
      return 'JsonValue';
    case 'jsonobj':
      return 'Mapping[str, JsonValue]';
    case 'lit':
    case 'class':
    case 'union':
      return t.name;
    case 'alias':
      return t.name;
    case 'opt':
      return `${ann(t.inner)} | None`;
    case 'list':
      return `Sequence[${ann(t.item)}]`;
    case 'map':
      return `Mapping[${t.keys ? ann(t.keys) : 'str'}, ${ann(t.value)}]`;
    case 'anon':
      return t.name;
    case 'literal-value':
      return `Literal[${pyLiteralValue(t.value)}]`;
    case 'none':
      return 'None';
    default:
      fail(`ann ${t.k}`);
  }
}

/** A Python expression that decodes a JSON value into the type: `f(value)`. */
function dec(t) {
  switch (t.k) {
    case 'prim':
      return t.decode;
    case 'json':
      return 'json_value';
    case 'jsonobj':
      return 'json_object';
    case 'lit':
      return `_d_${t.name}`;
    case 'class':
      return `${t.name}.from_wire_value`;
    case 'union':
      return `decode_${t.name}`;
    case 'alias':
      return aliasDecode(t.name);
    case 'opt':
      return `opt_of(${dec(t.inner)})`;
    case 'list':
      return `array_of(${dec(t.item)})`;
    case 'map':
      return t.keys ? `map_of(${dec(t.value)}, ${dec(t.keys)})` : `map_of(${dec(t.value)})`;
    case 'anon':
      return `_d_${t.name}`;
    case 'literal-value':
      return `const_of(${pyLiteralValue(t.value)})`;
    case 'none':
      return 'null_only';
    default:
      fail(`dec ${t.k}`);
  }
}

function aliasDecode(name) {
  if (name === 'RequestId') return 'integer';
  const alias = aliases.get(name);
  if (alias === undefined) fail(`alias ${name} missing`);
  return dec(alias.type);
}

const out = [];
const emit = (line = '') => out.push(line);

const docOf = (text, indent = '    ') => {
  if (text === undefined) return null;
  const clean = text
    .replace(/\\/g, '\\\\')
    .replace(/"""/g, '\\"\\"\\"')
    .split('\n')
    .map((line) => line.trimEnd());
  return [`${indent}"""${clean[0]}`, ...clean.slice(1).map((l) => (l === '' ? '' : `${indent}${l}`)), `${indent}"""`].join('\n');
};

const protocolHash = sha(schemaText);

emit('# GENERATED by scripts/generate-python-protocol.mjs — DO NOT EDIT.');
emit(`# Regenerate: node scripts/generate-python-protocol.mjs`);
emit(`# source: ${SCHEMA} sha256:${protocolHash}`);
emit('"""The `pcl.engine.v1` vocabulary, generated from the protocol schema (ADR-073 D4 amended I).');
emit('');
emit('Frozen, slotted, keyword-only dataclasses with snake_case attributes; each has');
emit('`from_wire` (decode what the engine sent) and `to_wire` (encode what the host');
emit('sends). Decoding narrows types and refuses a frame that is not the schema\'s;');
emit('it never validates program data, which the engine judges (ADR-073 D4).');
emit('"""')
emit('');
emit('from __future__ import annotations');
emit('');
emit('from collections.abc import Mapping, Sequence');
emit('from dataclasses import dataclass, field');
emit('from typing import Final, Literal, Self, TypeAlias, cast');
emit('');
emit('from pcl_sdk._program import JsonValue');
emit('from pcl_sdk._secret import Secret');
emit('from pcl_sdk._wire import (');
const wireImports = [
  'WireError', 'Wire', 'null_only', 'array_of', 'boolean', 'closed', 'const_of', 'encode', 'integer',
  'json_object', 'json_value', 'lit', 'map_of', 'need', 'number', 'obj', 'opt_of',
  'secret', 'string',
];
for (const name of wireImports) emit(`    ${name},`);
emit(')');
emit('');

// Literal aliases.
emit('# ── closed vocabularies ' + '─'.repeat(54));
emit('');
for (const [name, { values, doc }] of literals) {
  emit(`${name}: TypeAlias = Literal[${values.map(pyLiteralValue).join(', ')}]`);
  if (doc !== undefined) {
    emit(docOf(doc, '').replace(/^"""/, '"""').trim());
  }
  emit('');
}
for (const [name] of literals) {
  emit(`def _d_${name}(v: JsonValue) -> ${name}:`);
  emit(`    return cast("${name}", lit(v, ${name}))`);
  emit('');
}

// Classes.
emit('# ── data ' + '─'.repeat(69));
emit('');
const classNames = [...classes.keys()];
for (const spec of classes.values()) {
  emit('@dataclass(frozen=True, slots=True, kw_only=True)');
  emit(`class ${spec.name}(Wire):`);
  const doc = docOf(spec.doc ?? `The \`${spec.name}\` of \`pcl.engine.v1\`.`);
  emit(doc);
  if (spec.source !== undefined) emit(`    # mirrors: ${spec.source.join('; ')}`);
  emit('');
  for (const f of spec.fields) {
    let annotation = f.secret
      ? f.nullable ? 'Secret | None' : 'Secret'
      : ann(f.nullable && f.type.k !== 'opt' ? { k: 'opt', inner: f.type } : f.type);
    if (!f.required && !annotation.endsWith('| None')) annotation = `${annotation} | None`;
    const args = [];
    if (f.constValue !== undefined) args.push(`default=${pyLiteralValue(f.constValue)}`);
    else if (!f.required) args.push('default=None');
    if (f.secret || f.hidden) args.push('repr=False');
    const needsField = args.length > 0;
    const value = needsField ? ` = field(${args.join(', ')})` : '';
    emit(`    ${f.py}: ${annotation}${value}`);
  }
  if (spec.fields.length === 0) emit('    pass');
  emit('');
  // from_wire
  emit('    @classmethod');
  emit('    def from_wire(cls, w: Mapping[str, JsonValue]) -> Self:');
  emit('        """Decodes the object the engine sent."""');
  emit(`        closed(w, (${spec.fields.map((f) => pyString(f.wire)).join(', ')}${spec.fields.length === 1 ? ',' : ''}))`);
  if (spec.fields.length === 0) {
    emit('        return cls()');
  } else {
    // A field that is always null is checked as a statement: a function that
    // returns None cannot be an argument.
    for (const f of spec.fields.filter((x) => x.type.k === 'none' && x.required)) {
      emit(`        null_only(need(w, ${pyString(f.wire)}))`);
    }
    emit('        return cls(');
    for (const f of spec.fields) {
      if (f.type.k === 'none' && f.required) {
        emit(`            ${f.py}=None,`);
        continue;
      }
      const decoder = f.secret ? (f.nullable ? 'opt_of(secret)' : 'secret') : dec(f.nullable && f.type.k !== 'opt' ? { k: 'opt', inner: f.type } : f.type);
      if (f.required) {
        emit(`            ${f.py}=${decoder}(need(w, ${pyString(f.wire)})),`);
      } else {
        emit(`            ${f.py}=${decoder}(w[${pyString(f.wire)}]) if ${pyString(f.wire)} in w else None,`);
      }
    }
    emit('        )');
  }
  emit('');
  emit('    @classmethod');
  emit('    def from_wire_value(cls, v: JsonValue) -> Self:');
  emit('        return cls.from_wire(obj(v))');
  emit('');
  emit('    def to_wire(self) -> dict[str, JsonValue]:');
  emit('        """Encodes the object for the engine; an absent optional field is left out."""');
  const requiredFields = spec.fields.filter((f) => f.required);
  const optionalFields = spec.fields.filter((f) => !f.required);
  emit('        out: dict[str, JsonValue] = {');
  for (const f of requiredFields) emit(`            ${pyString(f.wire)}: encode(self.${f.py}),`);
  emit('        }');
  for (const f of optionalFields) {
    emit(`        if self.${f.py} is not None:`);
    emit(`            out[${pyString(f.wire)}] = encode(self.${f.py})`);
  }
  emit('        return out');
  emit('');
}

// Simple aliases.
emit('# ── aliases ' + '─'.repeat(66));
emit('');
for (const [name, { type, doc }] of aliases) {
  emit(`${name}: TypeAlias = ${ann(type)}`);
  if (doc !== undefined) emit(docOf(doc, '').trim());
  emit('');
}
emit('RequestId: TypeAlias = int');
emit('');

// Anonymous unions.
emit('# ── anonymous unions ' + '─'.repeat(54));
emit('');
for (const [name, members] of anyOfs) {
  emit(`${name}: TypeAlias = ${members.map(ann).join(' | ')}`);
  emit('');
}
for (const [name, members] of anyOfs) {
  emit(`def _d_${name}(v: JsonValue) -> ${name}:`);
  members.slice(0, -1).forEach((member) => {
    emit('    try:');
    emit(`        return ${dec(member)}(v)`);
    emit('    except WireError:');
    emit('        pass');
  });
  emit(`    return ${dec(members[members.length - 1])}(v)`);
  emit('');
}

// Unions.
emit('# ── variants ' + '─'.repeat(65));
emit('');
for (const u of unions.values()) {
  emit(`${u.name}: TypeAlias = ${u.variants.map((v) => ann(v.type)).join(' | ')}`);
  if (u.doc !== undefined) emit(docOf(u.doc, '').trim());
  emit('');
}
for (const u of unions.values()) {
  emit(`def decode_${u.name}(v: JsonValue) -> ${u.name}:`);
  emit(`    """Decodes a ${u.name} by its discriminating members."""`);
  const literalsOnly = u.variants.filter((x) => x.type.k === 'literal-value');
  for (const lv of literalsOnly) {
    emit(`    if v == ${pyLiteralValue(lv.type.value)}:`);
    emit(`        return ${pyLiteralValue(lv.type.value)}`);
  }
  emit('    w = obj(v)');
  for (const variant of u.variants) {
    if (variant.type.k !== 'class') continue;
    const spec = variant.spec ?? defs[variant.type.name];
    const conditions = [];
    const props = spec.properties ?? {};
    for (const [wire, p] of Object.entries(props)) {
      if (p.const !== undefined) conditions.push(`w.get(${pyString(wire)}) == ${pyLiteralValue(p.const)}`);
      else if (p.enum !== undefined && (spec.required ?? []).includes(wire)) {
        conditions.push(`w.get(${pyString(wire)}) in (${p.enum.map(pyLiteralValue).join(', ')},)`);
      }
    }
    for (const wire of spec.required ?? []) {
      conditions.push(`${pyString(wire)} in w`);
    }
    emit(`    if ${conditions.join(' and ') || 'True'}:`);
    emit(`        return ${variant.type.name}.from_wire(w)`);
  }
  emit(`    raise_unmatched(${pyString(u.name)})`);
  emit('');
}

// The shipped providers a host may name, from the `ProviderDeclaration` variants.
const builtinVendors = (defs.ProviderDeclaration?.oneOf ?? [])
  .filter((v) => v.properties?.kind?.const === 'builtin')
  .map((v) => v.properties.vendor.const);
if (builtinVendors.length === 0) fail('ProviderDeclaration lists no builtin vendor');
emit('# ── shipped providers ' + '─'.repeat(54));
emit('');
emit(`BuiltinVendor: TypeAlias = Literal[${builtinVendors.map(pyString).join(', ')}]`);
emit('"""The providers the engine ships and calls itself (a host names one, never implements it)."""');
emit('');

// Events.
const eventTypes = defs.RuntimeEventType.enum;
const eventNames = new Map();
emit('# ── events ' + '─'.repeat(67));
emit('');
emit('# One class per `RuntimeEventType`, the `type` discriminant verbatim (ADR-073 D4');
emit('# amended I). `data` is the content-free summary, typed by the variant\'s own');
emit('# closed shape; `content` is the raw event, present only when the host');
emit('# subscribed with `events="content"`.');
emit('');
if (eventData.size !== eventTypes.length || eventTypes.some((type) => !eventData.has(type))) {
  fail('EventParams variants and RuntimeEventType disagree');
}
for (const type of eventTypes) {
  const name = `${pascal(type)}Event`;
  if (eventNames.has(name) || classes.has(name)) fail(`event class name ${name} collides`);
  eventNames.set(name, type);
  const data = eventData.get(type);
  emit('@dataclass(frozen=True, slots=True, kw_only=True)');
  emit(`class ${name}(Wire):`);
  emit(`    """The \`${type}\` event."""`);
  emit('');
  emit(`    type: Literal[${pyString(type)}] = ${pyString(type)}`);
  emit('    level: EventLevel');
  emit('    message: str');
  emit(`    data: ${ann(data)}`);
  emit('    content: Mapping[str, JsonValue] | None = field(default=None, repr=False)');
  emit('');
  emit('    @classmethod');
  emit('    def from_params(cls, params: Mapping[str, JsonValue]) -> Self:');
  emit('        """Decodes the `params` of its `event` notification."""');
  emit('        content = params.get("content")');
  emit('        return cls(');
  emit('            level=_d_EventLevel(need(params, "level")),');
  emit('            message=string(need(params, "message")),');
  emit(`            data=${dec(data)}(need(params, "data")),`);
  emit('            content=None if content is None else json_object(content),');
  emit('        )');
  emit('');
  emit('    def to_wire(self) -> dict[str, JsonValue]:');
  emit('        return encode_event(self)');
  emit('');
}
emit(`Event: TypeAlias = (`);
[...eventNames.keys()].forEach((name, i, all) => emit(`    ${name}${i === all.length - 1 ? '' : ' |'}`));
emit(')');
emit('"""A runtime event, one class per type."""');
emit('');
emit('EVENT_CLASSES: Final[Mapping[str, type[Event]]] = {');
for (const [name, type] of eventNames) emit(`    ${pyString(type)}: ${name},`);
emit('}');
emit('');
emit('def decode_event(params: Mapping[str, JsonValue]) -> Event:');
emit('    """Decodes the `params` of an `event` notification into its class."""');
emit('    closed(params, ("type", "level", "message", "data", "content"))');
emit('    kind = string(need(params, "type"))');
emit('    cls = EVENT_CLASSES.get(kind)');
emit('    if cls is None:');
emit('        raise_unmatched("Event")');
emit('    return cls.from_params(params)');
emit('');
emit('def encode_event(event: Event) -> dict[str, JsonValue]:');
emit('    """The `params` of an `event` notification (for tests and replays)."""');
emit('    out: dict[str, JsonValue] = {');
emit('        "type": event.type,');
emit('        "level": event.level,');
emit('        "message": event.message,');
emit('        "data": encode(event.data),');
emit('    }');
emit('    if event.content is not None:');
emit('        out["content"] = dict(event.content)');
emit('    return out');
emit('');

// Tables.
const hostMethods = Object.entries(methods).filter(([, m]) => m.direction === 'host->engine').map(([n]) => n);
const callbackMethods = Object.entries(methods).filter(([, m]) => m.direction === 'engine->host').map(([n]) => n);
const engineNotifications = Object.entries(notifications).filter(([, m]) => m.direction === 'engine->host').map(([n]) => n);
const hostNotifications = Object.entries(notifications).filter(([, m]) => m.direction === 'host->engine').map(([n]) => n);

emit('# ── methods ' + '─'.repeat(66));
emit('');
const lit1 = (names) => `Literal[${names.map(pyString).join(', ')}]`;
emit(`HostMethod: TypeAlias = ${lit1(hostMethods)}`);
emit('"""A request the host sends the engine."""');
emit('');
emit(`CallbackMethod: TypeAlias = ${lit1(callbackMethods)}`);
emit('"""A request the engine sends the host (an extension point)."""');
emit('');
emit(`EngineNotificationMethod: TypeAlias = ${lit1(engineNotifications)}`);
emit('"""A notification the engine sends the host."""');
emit('');
emit(`HostNotificationMethod: TypeAlias = ${lit1(hostNotifications)}`);
emit('"""A notification the host sends the engine."""');
emit('');
emit('HOST_METHODS: Final[frozenset[str]] = frozenset((');
for (const n of hostMethods) emit(`    ${pyString(n)},`);
emit('))');
emit('CALLBACK_METHODS: Final[frozenset[str]] = frozenset((');
for (const n of callbackMethods) emit(`    ${pyString(n)},`);
emit('))');
emit('ENGINE_NOTIFICATIONS: Final[frozenset[str]] = frozenset((');
for (const n of engineNotifications) emit(`    ${pyString(n)},`);
emit('))');
emit('');
emit('METHOD_PARAMS: Final[Mapping[str, str]] = {');
for (const [n, m] of Object.entries(methods)) emit(`    ${pyString(n)}: ${pyString(defName(m.params))},`);
emit('}');
emit('"""The `$def` each method\'s params are, by name (documentation and replays)."""');
emit('');
emit('METHOD_RESULT: Final[Mapping[str, str]] = {');
for (const [n, m] of Object.entries(methods)) emit(`    ${pyString(n)}: ${pyString(defName(m.result))},`);
emit('}');
emit('"""The `$def` each method\'s result is, by name."""');
emit('');
emit('PROTOCOL: Final = "pcl.engine.v1"');
if (
  !schema.description.replace(/[\s  ]/g, '').includes('4194304')
) {
  fail('the schema description no longer states the 4 MiB frame bound');
}
emit('MAX_FRAME_BYTES: Final = 4194304');
emit('');
emit('def raise_unmatched(what: str) -> Never:');
emit('    from pcl_sdk._wire import WireError');
emit('');
emit('    raise WireError(f"{what}: no variant matches this value")');
emit('');
emit('');
emit('__all__ = [');
const exported = [
  ...literals.keys(), ...aliases.keys(), ...classes.keys(), ...unions.keys(),
  ...[...unions.keys()].map((name) => `decode_${name}`),
  ...eventNames.keys(), 'Event', 'EVENT_CLASSES', 'decode_event', 'encode_event',
  'HostMethod', 'CallbackMethod', 'EngineNotificationMethod', 'HostNotificationMethod',
  'HOST_METHODS', 'CALLBACK_METHODS', 'ENGINE_NOTIFICATIONS', 'METHOD_PARAMS', 'METHOD_RESULT',
  'PROTOCOL', 'MAX_FRAME_BYTES', 'RequestId', 'BuiltinVendor',
];
for (const name of [...new Set(exported)].sort()) emit(`    ${pyString(name)},`);
emit(']');

let protocolSource = out.join('\n') + '\n';
// `Never` is needed by raise_unmatched.
protocolSource = protocolSource.replace(
  'from typing import Final, Literal, Self, TypeAlias, cast',
  'from typing import Final, Literal, Never, Self, TypeAlias, cast'
);
// The `_wire` helpers are listed before the body exists: keep the ones it uses.
{
  const block = `from pcl_sdk._wire import (\n${wireImports.map((name) => `    ${name},\n`).join('')})\n`;
  const [head, body] = protocolSource.split(block);
  if (body === undefined) fail('the _wire import block was not emitted as expected');
  const used = wireImports.filter((name) => new RegExp(`\\b${name}\\b`).test(body));
  protocolSource = `${head}from pcl_sdk._wire import (\n${used.map((name) => `    ${name},\n`).join('')})\n${body}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Errors
// ─────────────────────────────────────────────────────────────────────────────

const errorsText = read(ERRORS_TS);
const executeText = read(EXECUTE_TS);
const codeList = defs.WorkflowErrorCode.enum;
const bridgeCodes = defs.BridgeErrorCode.enum;

const errorClasses = [];
const classPattern = /export class (\w+) extends WorkflowError \{\s*readonly code = '(\w+)' as const;/g;
for (const match of errorsText.matchAll(classPattern)) errorClasses.push({ name: match[1], code: match[2] });
const byCode = new Map(errorClasses.map((c) => [c.code, c]));
for (const code of codeList) {
  if (!byCode.has(code)) fail(`no TypeScript class fixes the code ${code} in ${ERRORS_TS}`);
}
for (const c of errorClasses) {
  if (!codeList.includes(c.code)) fail(`${c.name} fixes ${c.code}, which the schema's WorkflowErrorCode does not list`);
}
const duplicate = codeList.find((code) => errorClasses.filter((c) => c.code === code).length > 1);
if (duplicate) fail(`two classes fix the code ${duplicate}`);

const executeBlock = executeText.match(/export const EXECUTE_ERRORS = \{([\s\S]*?)\n\} as const;/);
if (executeBlock === null) fail(`EXECUTE_ERRORS not found in ${EXECUTE_TS}`);
const remoteCodes = [...executeBlock[1].matchAll(/^  ([A-Z_]+): \{/gm)].map((m) => m[1]);
if (remoteCodes.length === 0) fail('no remote error code found');

const errorOut = [];
const e = (line = '') => errorOut.push(line);
e('# GENERATED by scripts/generate-python-protocol.mjs — DO NOT EDIT.');
e('# Regenerate: node scripts/generate-python-protocol.mjs');
e(`# source: ${SCHEMA} sha256:${protocolHash}`);
e(`# source: ${ERRORS_TS} sha256:${sha(errorsText)}`);
e(`# source: ${EXECUTE_TS} sha256:${sha(executeText)}`);
e('"""The error taxonomy of the engine, as Python exceptions (ADR-073 D4 amended H).');
e('');
e('One `PclError` subclass per class of `WorkflowErrorCode` (`src/runtime/workflow/');
e('errors.ts`), of the same name, with its `code` typed as the one literal it fixes.');
e('The wire carries `{code, message}` only: the structured attributes a TypeScript');
e('class has (`persona`, `provider`, `team`…) do not cross the protocol, so these');
e('classes carry none; the three subclasses of `WorkflowConfigurationError` share');
e('its code on the wire and cannot be told apart from it.');
e('"""');
e('');
e('from __future__ import annotations');
e('');
e('from collections.abc import Mapping');
e('from typing import ClassVar, Final, Literal, TypeAlias');
e('');
e('from pcl_sdk._errors import PclError');
e('');
e(`WorkflowErrorCode: TypeAlias = Literal[${codeList.map(pyString).join(', ')}]`);
e('"""The closed taxonomy of failures the engine classifies."""');
e('');
e(`BridgeErrorCode: TypeAlias = Literal[${bridgeCodes.map(pyString).join(', ')}]`);
e('"""The codes of the bridge itself, outside the taxonomy."""');
e('');
e(`RemoteErrorCode: TypeAlias = Literal[${remoteCodes.map(pyString).join(', ')}]`);
e('"""The closed codes of the remote execution route (`EXECUTE_ERRORS`)."""');
e('');
for (const code of codeList) {
  const c = byCode.get(code);
  const bases = c.name === 'WorkflowTimeoutError' ? 'PclError, TimeoutError' : 'PclError';
  e('');
  e(`class ${c.name}(${bases}):`);
  e(`    """The engine classified a failure as \`${code}\`."""`);
  e('');
  e(`    CODE: ClassVar[str] = ${pyString(code)}`);
  e(`    code: Literal[${pyString(code)}]`);
  e('');
}
e('');
e('ERROR_CLASSES: Final[Mapping[str, type[PclError]]] = {');
for (const code of codeList) e(`    ${pyString(code)}: ${byCode.get(code).name},`);
e('}');
e('"""The class an engine reply\'s `code` raises."""');
e('');
e('BRIDGE_CODES: Final[frozenset[str]] = frozenset((');
for (const code of bridgeCodes) e(`    ${pyString(code)},`);
e('))');
e('REMOTE_CODES: Final[frozenset[str]] = frozenset((');
for (const code of remoteCodes) e(`    ${pyString(code)},`);
e('))');
e('');
e('__all__ = [');
for (const name of [
  'BRIDGE_CODES', 'BridgeErrorCode', 'ERROR_CLASSES', 'REMOTE_CODES', 'RemoteErrorCode', 'WorkflowErrorCode',
  ...codeList.map((code) => byCode.get(code).name),
].sort()) e(`    ${pyString(name)},`);
e(']');
const errorsSource = errorOut.join('\n') + '\n';

// ─────────────────────────────────────────────────────────────────────────────
// Write or check
// ─────────────────────────────────────────────────────────────────────────────

const outputs = [
  [OUT_PROTOCOL, protocolSource],
  [OUT_ERRORS, errorsSource],
];
const check = process.argv.includes('--check');
let stale = false;
for (const [path, text] of outputs) {
  const full = join(ROOT, path);
  if (check) {
    let current = null;
    try {
      current = readFileSync(full, 'utf8').replace(/\r\n/g, '\n');
    } catch {
      current = null;
    }
    if (current !== text) {
      stale = true;
      console.error(`stale: ${relative(ROOT, full)} is not what the sources generate`);
    }
  } else {
    writeFileSync(full, text, 'utf8');
    console.log(`wrote ${path}`);
  }
}
if (stale) {
  console.error('Regenerate with: node scripts/generate-python-protocol.mjs');
  process.exit(1);
}
