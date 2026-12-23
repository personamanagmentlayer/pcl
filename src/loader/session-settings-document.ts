/**
 * ===============================================================================
 * PCL -- `memory { }`, `share { }` and `cache:` in a document, both ways
 * ===============================================================================
 *
 * ADR-020, ADR-006 D6: what the writers emit, the reader reads back to the
 * node the grammar produces, so a document is held to exactly the rules a
 * `.pcl` is (the analyzer reads both through `readSessionSettings`).
 *
 * The spelling is the settings' own, as JSON can carry it:
 *
 *   word / duration      -> "session", "30d"
 *   number               -> 0.9
 *   list of words        -> ["incidents", "runbooks"]
 *   call, named args     -> { "summary": { "at": 0.8, "keep": 10 } }
 *   call, positional     -> { "similar": 0.9 }, { "keywords": ["security"] }
 *   positional word flag -> { "disk": { "retain": "30d", "plaintext": true } }
 *
 * A string is a word unless it reads as a duration; strings inside a call's
 * positional list are strings (`keywords("…")`), and so are the values of
 * the named arguments `STRING_ARGUMENTS` lists (`equivalent(ignore: […])`).
 *
 * @module @pcl/loader/session-settings-document
 */

import type * as AST from '../ast';
import type { Span } from '../types';
import type { DocValue } from './document';
import type { PlainValue } from './writer';

const DURATION = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/;

/**
 * Named arguments whose values are strings, word for word: read as anything
 * else, `ignore: ["5m"]` would come back a duration and `["sum up"]` a word
 * the `.pcl` could not have written (ADR-067 D8, ADR-006 parity).
 */
const STRING_ARGUMENTS: Readonly<Record<string, readonly string[]>> = {
  equivalent: ['ignore', 'synonyms'],
};

// ── writing ───────────────────────────────────────────────────────────────────

export function settingEntriesToPlain(entries: readonly AST.SettingEntry[]): {
  [key: string]: PlainValue;
} {
  const out: { [key: string]: PlainValue } = {};
  for (const entry of entries)
    out[entry.key.name] = settingValueToPlain(entry.value);
  return out;
}

export function settingValueToPlain(value: AST.SettingValue): PlainValue {
  switch (value.kind) {
    case 'SettingWord':
      return value.name;
    case 'SettingString':
      return value.value;
    case 'SettingNumber':
      return value.value;
    case 'SettingDuration':
      return `${value.duration.value}${value.duration.unit}`;
    case 'SettingList':
      return value.items.map(settingValueToPlain);
    case 'SettingCall': {
      const named = value.arguments.filter((a) => a.name !== null);
      const positional = value.arguments.filter((a) => a.name === null);
      // A lone string is written as a list: the reader takes positional
      // strings from a list only, so `keywords("x")` comes back a string.
      if (
        named.length === 0 &&
        positional.length === 1 &&
        positional[0]!.value.kind !== 'SettingString'
      ) {
        return { [value.name]: settingValueToPlain(positional[0]!.value) };
      }
      if (named.length === 0) {
        return {
          [value.name]: positional.map((a) => settingValueToPlain(a.value)),
        };
      }
      const args: { [key: string]: PlainValue } = {};
      for (const arg of value.arguments) {
        if (arg.name !== null) args[arg.name] = settingValueToPlain(arg.value);
        else if (arg.value.kind === 'SettingWord') args[arg.value.name] = true;
      }
      return { [value.name]: args };
    }
  }
}

// ── reading ───────────────────────────────────────────────────────────────────

type Report = (message: string, span: Span) => void;

export function settingEntriesFromDocument(
  value: DocValue,
  report: Report
): AST.SettingEntry[] | null {
  if (value.kind !== 'map') {
    report('must be a mapping of settings', value.span);
    return null;
  }
  const entries: AST.SettingEntry[] = [];
  for (const item of value.entries) {
    const setting = settingValueFromDocument(item.value, report, false);
    if (setting === null) return null;
    entries.push({
      kind: 'SettingEntry',
      key: { kind: 'Identifier', name: item.key, span: item.keySpan },
      value: setting,
      span: item.value.span,
    });
  }
  return entries;
}

export function settingValueFromDocument(
  value: DocValue,
  report: Report,
  stringsAreStrings: boolean
): AST.SettingValue | null {
  const span = value.span;
  if (value.kind === 'scalar') {
    if (typeof value.value === 'number') {
      return { kind: 'SettingNumber', value: value.value, span };
    }
    if (typeof value.value === 'string') {
      if (stringsAreStrings)
        return { kind: 'SettingString', value: value.value, span };
      const duration = DURATION.exec(value.value);
      if (duration) {
        return {
          kind: 'SettingDuration',
          duration: {
            kind: 'DurationLiteral',
            value: Number(duration[1]),
            unit: duration[2] as AST.DurationLiteral['unit'],
            span,
          },
          span,
        };
      }
      return { kind: 'SettingWord', name: value.value, span };
    }
    report('must be a word, a number, a duration, a list or a call', span);
    return null;
  }
  if (value.kind === 'seq') {
    const items: AST.SettingValue[] = [];
    for (const item of value.items) {
      const read = settingValueFromDocument(item, report, stringsAreStrings);
      if (read === null) return null;
      items.push(read);
    }
    return { kind: 'SettingList', items, span };
  }
  // A call: exactly one key, its name.
  if (value.entries.length !== 1) {
    report('a call is written { name: arguments }, with one key', span);
    return null;
  }
  const call = value.entries[0]!;
  const args: AST.SettingArgument[] = [];
  const inner = call.value;
  if (inner.kind === 'map') {
    for (const arg of inner.entries) {
      if (arg.value.kind === 'scalar' && arg.value.value === true) {
        args.push({
          kind: 'SettingArgument',
          name: null,
          value: { kind: 'SettingWord', name: arg.key, span: arg.keySpan },
          span: arg.keySpan,
        });
        continue;
      }
      const read = settingValueFromDocument(
        arg.value,
        report,
        STRING_ARGUMENTS[call.key]?.includes(arg.key) ?? false
      );
      if (read === null) return null;
      args.push({
        kind: 'SettingArgument',
        name: arg.key,
        value: read,
        span: arg.value.span,
      });
    }
  } else if (inner.kind === 'seq') {
    for (const item of inner.items) {
      const read = settingValueFromDocument(item, report, true);
      if (read === null) return null;
      args.push({
        kind: 'SettingArgument',
        name: null,
        value: read,
        span: item.span,
      });
    }
  } else {
    const read = settingValueFromDocument(inner, report, false);
    if (read === null) return null;
    args.push({
      kind: 'SettingArgument',
      name: null,
      value: read,
      span: inner.span,
    });
  }
  return { kind: 'SettingCall', name: call.key, arguments: args, span };
}
