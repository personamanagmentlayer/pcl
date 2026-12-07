/**
 * A scannerless Earley recogniser over a {@link GrammarModel}.
 *
 * It answers one question the model alone cannot: **does `grammar.js` accept
 * this text?** The real tree-sitter generator is unreachable from this host, so
 * this stands in for the part of it that matters most for a newcomer — that the
 * grammar covers the files the language really contains.
 *
 * What it is and is not:
 *
 *   - It is a recogniser for the context-free language the rules describe. It
 *     ignores `prec`, `conflicts` and the lexer's longest-match rule, so it
 *     accepts a superset of what a generated LR parser would. A text rejected
 *     here is rejected by tree-sitter too; a text accepted here may still hit a
 *     conflict resolution that tree-sitter resolves the other way.
 *   - Keywords are matched on word boundaries; patterns match greedily.
 *   - Extras (whitespace and comments) are skipped before every terminal.
 */

import type { GrammarModel, Rule } from './grammar-model';

type Symbol_ =
  | { readonly kind: 'T'; readonly id: number; readonly field?: string }
  | { readonly kind: 'N'; readonly name: string; readonly field?: string };

interface Production {
  readonly id: number;
  readonly lhs: string;
  readonly rhs: readonly Symbol_[];
}

interface Terminal {
  readonly source: string;
  readonly regex: RegExp;
  readonly wordLike: boolean;
  /** The text of a keyword terminal. */
  readonly literal?: string;
  /** The grammar's `word` token: a keyword valid here wins over it. */
  readonly isWord: boolean;
}

const WORD = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const WORD_CHAR = /[A-Za-z0-9_$]/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

/** The regular expression a `token()` body denotes. */
function toRegexSource(rule: Rule): string {
  switch (rule.type) {
    case 'STRING':
      return escapeRegExp(rule.value);
    case 'PATTERN':
      return `(?:${rule.value})`;
    case 'BLANK':
      return '';
    case 'SEQ':
      return rule.members.map(toRegexSource).join('');
    case 'CHOICE':
      return `(?:${rule.members.map(toRegexSource).join('|')})`;
    case 'REPEAT':
      return `(?:${toRegexSource(rule.content)})*`;
    case 'REPEAT1':
      return `(?:${toRegexSource(rule.content)})+`;
    case 'TOKEN':
    case 'IMMEDIATE_TOKEN':
    case 'PREC':
    case 'PREC_LEFT':
    case 'PREC_RIGHT':
    case 'PREC_DYNAMIC':
    case 'FIELD':
    case 'ALIAS':
      return toRegexSource(rule.content);
    case 'SYMBOL':
      throw new Error(`token() body refers to rule ${rule.name}`);
  }
}

export interface RecogniseResult {
  readonly ok: boolean;
  /**
   * The first derivation found, as tree-sitter would print it, when `ok`.
   * Ambiguities that tree-sitter settles with `prec` are settled arbitrarily
   * here, so only trust it for text with no operator-precedence choice.
   */
  readonly tree?: string;
  /** Offset of the furthest position any item reached. */
  readonly furthest: number;
  /** What the grammar could have accepted at `furthest`. */
  readonly expected: readonly string[];
}

export class EarleyRecogniser {
  private readonly productions = new Map<string, Production[]>();
  private readonly terminals: Terminal[] = [];
  private readonly terminalIndex = new Map<string, number>();
  private readonly extras: RegExp[];
  private readonly nullable = new Set<string>();
  private fresh = 0;
  private count = 0;

  private readonly wordSource: string | null;

  constructor(
    private readonly model: GrammarModel,
    start = 'source_file'
  ) {
    const wordRule = model.word ? model.rules.get(model.word) : undefined;
    this.wordSource = wordRule?.type === 'PATTERN' ? wordRule.value : null;
    for (const [name, rule] of model.rules) {
      this.add(name, this.sequence(rule, name));
    }
    this.extras = [
      /\s+/y,
      ...model.extras
        .filter((extra) => extra.type === 'SYMBOL')
        .map((extra) => {
          const target = model.rules.get((extra as { name: string }).name);
          if (!target) throw new Error('extras names an undefined rule');
          return new RegExp(toRegexSource(target), 'y');
        }),
    ];
    this.start = start;
    this.computeNullable();
  }

  private readonly start: string;

  private add(lhs: string, rhs: readonly Symbol_[]): void {
    const list = this.productions.get(lhs) ?? [];
    this.count += 1;
    list.push({ id: this.count, lhs, rhs });
    this.productions.set(lhs, list);
  }

  private newName(base: string): string {
    this.fresh += 1;
    return `${base}#${this.fresh}`;
  }

  private terminal(
    regexSource: string,
    wordLike: boolean,
    literal?: string
  ): Symbol_ {
    const key = `${wordLike ? 'w' : 'p'}:${regexSource}`;
    let id = this.terminalIndex.get(key);
    if (id === undefined) {
      id = this.terminals.length;
      this.terminals.push({
        source: regexSource,
        regex: new RegExp(regexSource, 'y'),
        wordLike,
        literal,
        isWord: !wordLike && regexSource === this.wordSource,
      });
      this.terminalIndex.set(key, id);
    }
    return { kind: 'T', id };
  }

  /** Compile `rule` to a sequence of symbols, adding helper productions. */
  private sequence(rule: Rule, owner: string): Symbol_[] {
    switch (rule.type) {
      case 'BLANK':
        return [];
      case 'STRING':
        return [
          this.terminal(
            escapeRegExp(rule.value),
            WORD.test(rule.value),
            rule.value
          ),
        ];
      case 'PATTERN':
        return [this.terminal(rule.value, false)];
      case 'TOKEN':
      case 'IMMEDIATE_TOKEN':
        return [this.terminal(toRegexSource(rule.content), false)];
      case 'SYMBOL':
        return [{ kind: 'N', name: rule.name }];
      case 'SEQ':
        return rule.members.flatMap((member) => this.sequence(member, owner));
      case 'CHOICE': {
        const name = this.newName(owner);
        for (const member of rule.members) {
          this.add(name, this.sequence(member, owner));
        }
        return [{ kind: 'N', name }];
      }
      case 'REPEAT': {
        const name = this.newName(owner);
        this.add(name, []);
        this.add(name, [
          { kind: 'N', name },
          ...this.sequence(rule.content, owner),
        ]);
        return [{ kind: 'N', name }];
      }
      case 'REPEAT1': {
        const name = this.newName(owner);
        const body = this.sequence(rule.content, owner);
        this.add(name, body);
        this.add(name, [{ kind: 'N', name }, ...body]);
        return [{ kind: 'N', name }];
      }
      case 'FIELD':
        return this.sequence(rule.content, owner).map((symbol) => ({
          ...symbol,
          field: rule.name,
        }));
      case 'PREC':
      case 'PREC_LEFT':
      case 'PREC_RIGHT':
      case 'PREC_DYNAMIC':
      case 'ALIAS':
        return this.sequence(rule.content, owner);
    }
  }

  private computeNullable(): void {
    let changed = true;
    while (changed) {
      changed = false;
      for (const [lhs, list] of this.productions) {
        if (this.nullable.has(lhs)) continue;
        const empty = list.some((production) =>
          production.rhs.every(
            (symbol) => symbol.kind === 'N' && this.nullable.has(symbol.name)
          )
        );
        if (empty) {
          this.nullable.add(lhs);
          changed = true;
        }
      }
    }
  }

  private skip(text: string, from: number): number {
    let position = from;
    for (;;) {
      let moved = false;
      for (const extra of this.extras) {
        extra.lastIndex = position;
        const match = extra.exec(text);
        if (match && match[0].length > 0) {
          position += match[0].length;
          moved = true;
          break;
        }
      }
      if (!moved) return position;
    }
  }

  private match(terminal: Terminal, text: string, at: number): number {
    terminal.regex.lastIndex = at;
    const m = terminal.regex.exec(text);
    if (!m || m[0].length === 0) return -1;
    const end = at + m[0].length;
    if (terminal.wordLike && end < text.length && WORD_CHAR.test(text[end])) {
      return -1;
    }
    return end;
  }

  recognise(text: string): RecogniseResult {
    // A derivation step: how an item got its last dot advance.
    type Child =
      | { readonly kind: 'T' }
      | { readonly kind: 'N'; readonly item: Item }
      | { readonly kind: 'E' };
    interface Item {
      readonly production: Production;
      readonly dot: number;
      readonly origin: number;
      readonly prev?: Item;
      readonly child?: Child;
    }

    // chart[position] = Map<itemKey, item>, keyed by the post-extras offset.
    const chart = new Map<number, Map<string, Item>>();
    const queues = new Map<number, Item[]>();
    const itemKey = (item: Item) =>
      `${item.production.id}|${item.dot}|${item.origin}`;

    const push = (position: number, item: Item): void => {
      let set = chart.get(position);
      if (!set) {
        set = new Map();
        chart.set(position, set);
      }
      const key = itemKey(item);
      if (set.has(key)) return;
      set.set(key, item);
      let queue = queues.get(position);
      if (!queue) {
        queue = [];
        queues.set(position, queue);
      }
      queue.push(item);
    };

    const startOffset = this.skip(text, 0);
    const endOffset = this.skip(text, text.length);
    for (const production of this.productions.get(this.start) ?? []) {
      push(startOffset, { production, dot: 0, origin: startOffset });
    }

    const positions = new Set<number>([startOffset]);
    const pending = [startOffset];
    let furthest = startOffset;
    let accepted: Item | undefined;
    const expectedAtFurthest = new Set<string>();

    while (pending.length > 0) {
      pending.sort((a, b) => a - b);
      const position = pending.shift()!;
      const queue = queues.get(position) ?? [];
      const scans: { item: Item; id: number }[] = [];

      for (let index = 0; index < queue.length; index += 1) {
        const item = queue[index];
        const symbol = item.production.rhs[item.dot];

        if (symbol === undefined) {
          // Completion.
          if (
            item.production.lhs === this.start &&
            item.origin === startOffset &&
            position === endOffset &&
            accepted === undefined
          ) {
            accepted = item;
          }
          const originSet = chart.get(item.origin);
          if (!originSet) continue;
          for (const waiting of [...originSet.values()]) {
            const next = waiting.production.rhs[waiting.dot];
            if (next?.kind === 'N' && next.name === item.production.lhs) {
              push(position, {
                production: waiting.production,
                dot: waiting.dot + 1,
                origin: waiting.origin,
                prev: waiting,
                child: { kind: 'N', item },
              });
            }
          }
        } else if (symbol.kind === 'N') {
          // Prediction (with the nullable shortcut).
          for (const production of this.productions.get(symbol.name) ?? []) {
            push(position, { production, dot: 0, origin: position });
          }
          if (this.nullable.has(symbol.name)) {
            push(position, {
              production: item.production,
              dot: item.dot + 1,
              origin: item.origin,
              prev: item,
              child: { kind: 'E' },
            });
          }
        } else {
          scans.push({ item, id: symbol.id });
        }
      }

      // Scans come after the closure: a keyword valid anywhere at this
      // position wins over the word token, as in tree-sitter's lexer.
      const keywords = new Set<string>();
      for (const { id } of scans) {
        const literal = this.terminals[id].literal;
        if (literal !== undefined) keywords.add(literal);
      }

      // The lexer takes the longest token valid in the state (`5s` is one
      // duration, never a number followed by a name).
      const ends = scans.map(({ id }) => {
        const terminal = this.terminals[id];
        const end = this.match(terminal, text, position);
        if (end < 0) return -1;
        if (terminal.isWord && keywords.has(text.slice(position, end))) {
          return -1;
        }
        return end;
      });
      const longest = Math.max(-1, ...ends);

      for (const [index, { item, id }] of scans.entries()) {
        const terminal = this.terminals[id];
        if (position >= furthest) {
          if (position > furthest) expectedAtFurthest.clear();
          furthest = position;
          expectedAtFurthest.add(terminal.literal ?? terminal.source);
        }
        const end = ends[index];
        if (end < 0 || end !== longest) continue;
        const after = this.skip(text, end);
        push(after, {
          production: item.production,
          dot: item.dot + 1,
          origin: item.origin,
          prev: item,
          child: { kind: 'T' },
        });
        if (!positions.has(after)) {
          positions.add(after);
          pending.push(after);
        }
      }
    }

    if (accepted === undefined) {
      return {
        ok: false,
        furthest,
        expected: [...expectedAtFurthest].slice(0, 12),
      };
    }

    // --- Tree extraction -------------------------------------------------

    const stepsOf = (item: Item): { child: Child; symbol: Symbol_ }[] => {
      const steps: { child: Child; symbol: Symbol_ }[] = [];
      let cursor: Item | undefined = item;
      while (cursor && cursor.dot > 0) {
        steps.push({
          child: cursor.child!,
          symbol: cursor.production.rhs[cursor.dot - 1],
        });
        cursor = cursor.prev;
      }
      return steps.reverse();
    };

    const isNamed = (name: string): boolean =>
      !name.startsWith('_') && !name.includes('#');

    /** Rendered children of a completed item: `[field, item]` pairs. */
    const childrenOf = (
      item: Item,
      inherited?: string
    ): { field?: string; item: Item }[] => {
      const out: { field?: string; item: Item }[] = [];
      for (const { child, symbol } of stepsOf(item)) {
        if (child.kind !== 'N' || symbol.kind !== 'N') continue;
        const field = symbol.field ?? inherited;
        if (isNamed(symbol.name)) {
          out.push({ field, item: child.item });
        } else {
          out.push(...childrenOf(child.item, field));
        }
      }
      return out;
    };

    /** One node, printed the way `tree-sitter test` prints it. */
    const print = (item: Item, depth: number, field?: string): string => {
      const indent = '  '.repeat(depth);
      const prefix = field ? `${field}: ` : '';
      const children = childrenOf(item);
      if (children.length === 0) {
        return `${indent}${prefix}(${item.production.lhs})`;
      }
      const lines = children.map((c) => print(c.item, depth + 1, c.field));
      const body = lines.join('\n');
      return `${indent}${prefix}(${item.production.lhs}\n${body})`;
    };

    return {
      ok: true,
      furthest: endOffset,
      expected: [],
      tree: print(accepted, 0),
    };
  }
}

/** 1-based line and column of an offset, for error messages. */
export function locate(text: string, offset: number): string {
  const before = text.slice(0, offset);
  const line = before.split('\n').length;
  const column = offset - before.lastIndexOf('\n');
  const excerpt = text.slice(offset, offset + 40).split('\n')[0];
  return `${line}:${column} near ${JSON.stringify(excerpt)}`;
}
