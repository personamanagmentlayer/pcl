/**
 * A model of `extensions/tree-sitter-pcl/grammar.js`, built without
 * tree-sitter.
 *
 * `tree-sitter generate` needs only Node, but its CLI is an npm package and
 * this host has no route to the registry (EACCES on registry.npmjs.org,
 * measured 2026-10-17), so the real generator cannot run here. This module
 * executes `grammar.js` against a small stand-in for tree-sitter's DSL and
 * hands back the rule tree, which is enough to check what does not need LR
 * table construction: every referenced rule exists, every rule is reachable,
 * no rule matches the empty string, every keyword is a word token, and every
 * node a query or a corpus test names exists.
 *
 * What it does NOT prove: that the grammar is free of LR conflicts. Only
 * `npx tree-sitter generate` proves that.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

export const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../..'
);
export const GRAMMAR_DIR = resolve(REPO_ROOT, 'extensions/tree-sitter-pcl');

export type Rule =
  | { type: 'SEQ' | 'CHOICE'; members: Rule[] }
  | { type: 'REPEAT' | 'REPEAT1' | 'TOKEN' | 'IMMEDIATE_TOKEN'; content: Rule }
  | {
      type: 'PREC' | 'PREC_LEFT' | 'PREC_RIGHT' | 'PREC_DYNAMIC';
      value: number;
      content: Rule;
    }
  | { type: 'FIELD'; name: string; content: Rule }
  | { type: 'ALIAS'; content: Rule; named: boolean; value: string }
  | { type: 'STRING'; value: string }
  | { type: 'PATTERN'; value: string }
  | { type: 'SYMBOL'; name: string }
  | { type: 'BLANK' };

export interface GrammarModel {
  readonly name: string;
  readonly word: string | null;
  readonly rules: ReadonlyMap<string, Rule>;
  readonly extras: readonly Rule[];
  readonly conflicts: readonly (readonly string[])[];
}

type RuleFn = ($: Record<string, Rule>) => Rule;

interface GrammarInput {
  name: string;
  word?: RuleFn;
  extras?: ($: Record<string, Rule>) => Rule[];
  conflicts?: ($: Record<string, Rule>) => Rule[][];
  rules: Record<string, RuleFn>;
}

function normalize(value: unknown): Rule {
  if (typeof value === 'string') return { type: 'STRING', value };
  if (Object.prototype.toString.call(value) === '[object RegExp]')
    return { type: 'PATTERN', value: (value as RegExp).source };
  if (value && typeof value === 'object' && 'type' in value) {
    return value as Rule;
  }
  throw new Error(`grammar.js produced a non-rule value: ${String(value)}`);
}

/** Stand-ins for the globals tree-sitter injects into `grammar.js`. */
function dsl() {
  const prec =
    (type: 'PREC' | 'PREC_LEFT' | 'PREC_RIGHT' | 'PREC_DYNAMIC') =>
    (value: number, content: unknown): Rule => ({
      type,
      value,
      content: normalize(content),
    });

  const precFn = Object.assign(prec('PREC'), {
    left: (a: unknown, b?: unknown): Rule =>
      b === undefined
        ? { type: 'PREC_LEFT', value: 0, content: normalize(a) }
        : prec('PREC_LEFT')(a as number, b),
    right: (a: unknown, b?: unknown): Rule =>
      b === undefined
        ? { type: 'PREC_RIGHT', value: 0, content: normalize(a) }
        : prec('PREC_RIGHT')(a as number, b),
    dynamic: prec('PREC_DYNAMIC'),
  });

  const token = Object.assign(
    (content: unknown): Rule => ({
      type: 'TOKEN',
      content: normalize(content),
    }),
    {
      immediate: (content: unknown): Rule => ({
        type: 'IMMEDIATE_TOKEN',
        content: normalize(content),
      }),
    }
  );

  return {
    seq: (...members: unknown[]): Rule => ({
      type: 'SEQ',
      members: members.map(normalize),
    }),
    choice: (...members: unknown[]): Rule => ({
      type: 'CHOICE',
      members: members.map(normalize),
    }),
    repeat: (content: unknown): Rule => ({
      type: 'REPEAT',
      content: normalize(content),
    }),
    repeat1: (content: unknown): Rule => ({
      type: 'REPEAT1',
      content: normalize(content),
    }),
    optional: (content: unknown): Rule => ({
      type: 'CHOICE',
      members: [normalize(content), { type: 'BLANK' }],
    }),
    prec: precFn,
    token,
    field: (name: string, content: unknown): Rule => ({
      type: 'FIELD',
      name,
      content: normalize(content),
    }),
    alias: (content: unknown, target: unknown): Rule => {
      const t = normalize(target);
      return t.type === 'SYMBOL'
        ? {
            type: 'ALIAS',
            content: normalize(content),
            named: true,
            value: t.name,
          }
        : {
            type: 'ALIAS',
            content: normalize(content),
            named: false,
            value: (t as { value: string }).value,
          };
    },
    blank: (): Rule => ({ type: 'BLANK' }),
  };
}

export function loadGrammar(
  path = resolve(GRAMMAR_DIR, 'grammar.js')
): GrammarModel {
  const source = readFileSync(path, 'utf8');
  const holder: { exports?: GrammarInput } = {};

  const $ = new Proxy({} as Record<string, Rule>, {
    get: (_target, prop: string): Rule => ({ type: 'SYMBOL', name: prop }),
  });

  runInNewContext(source, {
    module: holder,
    ...dsl(),
    grammar: (input: GrammarInput) => input,
  });

  const input = holder.exports;
  if (!input) throw new Error('grammar.js did not assign module.exports');

  const rules = new Map<string, Rule>();
  for (const [name, fn] of Object.entries(input.rules)) {
    rules.set(name, normalize(fn($)));
  }

  const word = input.word
    ? ((normalize(input.word($)) as { name?: string }).name ?? null)
    : null;
  const extras = input.extras ? input.extras($).map(normalize) : [];
  const conflicts = input.conflicts
    ? input
        .conflicts($)
        .map((group) =>
          group.map((symbol) => (symbol as { name: string }).name)
        )
    : [];

  return { name: input.name, word, rules, extras, conflicts };
}

/** Visit every node of a rule tree. */
export function walk(rule: Rule, visit: (node: Rule) => void): void {
  visit(rule);
  switch (rule.type) {
    case 'SEQ':
    case 'CHOICE':
      for (const member of rule.members) walk(member, visit);
      break;
    case 'REPEAT':
    case 'REPEAT1':
    case 'TOKEN':
    case 'IMMEDIATE_TOKEN':
    case 'PREC':
    case 'PREC_LEFT':
    case 'PREC_RIGHT':
    case 'PREC_DYNAMIC':
    case 'FIELD':
    case 'ALIAS':
      walk(rule.content, visit);
      break;
    default:
      break;
  }
}

/** Names of the rules `rule` refers to. */
export function references(rule: Rule): Set<string> {
  const names = new Set<string>();
  walk(rule, (node) => {
    if (node.type === 'SYMBOL') names.add(node.name);
  });
  return names;
}

/** Every string literal the grammar can match, outside of `token()` bodies too. */
export function stringLiterals(model: GrammarModel): Set<string> {
  const literals = new Set<string>();
  for (const rule of model.rules.values()) {
    walk(rule, (node) => {
      if (node.type === 'STRING') literals.add(node.value);
    });
  }
  return literals;
}

/** Names of the visible (non-underscore) rules. */
export function namedRules(model: GrammarModel): Set<string> {
  return new Set(
    [...model.rules.keys()].filter((name) => !name.startsWith('_'))
  );
}

/**
 * Rules that can match the empty string. A rule that can is a hazard for the
 * generator (and for `repeat`), so the model reports them.
 */
export function nullableRules(model: GrammarModel): Set<string> {
  const nullable = new Set<string>();

  const matchesEmpty = (rule: Rule): boolean => {
    switch (rule.type) {
      case 'BLANK':
        return true;
      case 'STRING':
        return rule.value === '';
      case 'PATTERN':
        return new RegExp(`^(?:${rule.value})$`).test('');
      case 'SYMBOL':
        return nullable.has(rule.name);
      case 'SEQ':
        return rule.members.every(matchesEmpty);
      case 'CHOICE':
        return rule.members.some(matchesEmpty);
      case 'REPEAT':
        return true;
      case 'REPEAT1':
      case 'TOKEN':
      case 'IMMEDIATE_TOKEN':
      case 'PREC':
      case 'PREC_LEFT':
      case 'PREC_RIGHT':
      case 'PREC_DYNAMIC':
      case 'FIELD':
      case 'ALIAS':
        return matchesEmpty(rule.content);
    }
  };

  let changed = true;
  while (changed) {
    changed = false;
    for (const [name, rule] of model.rules) {
      if (!nullable.has(name) && matchesEmpty(rule)) {
        nullable.add(name);
        changed = true;
      }
    }
  }
  return nullable;
}
