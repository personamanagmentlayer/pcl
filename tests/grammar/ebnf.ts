/**
 * An ISO/IEC 14977 EBNF reader, and an all-paths recognizer over any alphabet.
 *
 * `src/grammar/*.ebnf` describe hand-written parsers; the conformance tests
 * read them with this and run them next to the parser they describe. The
 * recognizer is memoized per rule and position and explores every
 * alternative, so it accepts whatever some derivation accepts.
 */

export type Node =
  | { readonly t: 'alt'; readonly items: readonly Node[] }
  | { readonly t: 'seq'; readonly items: readonly Node[] }
  | { readonly t: 'opt'; readonly e: Node }
  | { readonly t: 'rep'; readonly e: Node }
  | { readonly t: 'ref'; readonly name: string }
  | { readonly t: 'term'; readonly value: string }
  | { readonly t: 'special'; readonly text: string }
  | { readonly t: 'except'; readonly a: Node; readonly b: Node }
  | { readonly t: 'empty' };

interface Lexeme {
  readonly kind: 'meta' | 'term' | 'special' | 'sym';
  readonly text: string;
  readonly offset: number;
}

function lexEbnf(source: string): Lexeme[] {
  const out: Lexeme[] = [];
  let i = 0;
  while (i < source.length) {
    const c = source[i]!;
    if (/\s/.test(c)) {
      i++;
    } else if (source.startsWith('(*', i)) {
      let depth = 1;
      i += 2;
      while (i < source.length && depth > 0) {
        if (source.startsWith('(*', i)) {
          depth++;
          i += 2;
        } else if (source.startsWith('*)', i)) {
          depth--;
          i += 2;
        } else i++;
      }
      if (depth > 0) throw new Error('unterminated comment');
    } else if (c === '"' || c === "'") {
      const end = source.indexOf(c, i + 1);
      if (end < 0) throw new Error(`unterminated terminal at ${i}`);
      out.push({ kind: 'term', text: source.slice(i + 1, end), offset: i });
      i = end + 1;
    } else if (c === '?') {
      const end = source.indexOf('?', i + 1);
      if (end < 0) throw new Error(`unterminated special sequence at ${i}`);
      out.push({
        kind: 'special',
        text: source
          .slice(i + 1, end)
          .replace(/\s+/g, ' ')
          .trim(),
        offset: i,
      });
      i = end + 1;
    } else if (/[A-Za-z]/.test(c)) {
      let j = i;
      while (j < source.length && /[A-Za-z0-9_]/.test(source[j]!)) j++;
      out.push({ kind: 'meta', text: source.slice(i, j), offset: i });
      i = j;
    } else if ('=,|[]{}();-'.includes(c)) {
      out.push({ kind: 'sym', text: c, offset: i });
      i++;
    } else {
      throw new Error(`unexpected character ${JSON.stringify(c)} at ${i}`);
    }
  }
  return out;
}

/** The rules of a grammar, by name, in the order they are defined. */
export function readEbnf(source: string): Map<string, Node> {
  const lexemes = lexEbnf(source);
  let p = 0;
  const peek = () => lexemes[p];
  const isSym = (s: string) => peek()?.kind === 'sym' && peek()!.text === s;
  const expectSym = (s: string) => {
    if (!isSym(s)) {
      throw new Error(`expected '${s}' at offset ${peek()?.offset ?? 'end'}`);
    }
    p++;
  };

  const definitions = (): Node => {
    const items = [sequence()];
    while (isSym('|')) {
      p++;
      items.push(sequence());
    }
    return items.length === 1 ? items[0]! : { t: 'alt', items };
  };
  const sequence = (): Node => {
    const items = [term()];
    while (isSym(',')) {
      p++;
      items.push(term());
    }
    return items.length === 1 ? items[0]! : { t: 'seq', items };
  };
  const term = (): Node => {
    const a = primary();
    if (isSym('-')) {
      p++;
      return { t: 'except', a, b: primary() };
    }
    return a;
  };
  const primary = (): Node => {
    const lexeme = peek();
    if (!lexeme) throw new Error('unexpected end of grammar');
    if (lexeme.kind === 'meta') {
      p++;
      return { t: 'ref', name: lexeme.text };
    }
    if (lexeme.kind === 'term') {
      p++;
      return { t: 'term', value: lexeme.text };
    }
    if (lexeme.kind === 'special') {
      p++;
      return { t: 'special', text: lexeme.text };
    }
    const close: Record<string, string> = { '[': ']', '{': '}', '(': ')' };
    if (lexeme.text in close) {
      p++;
      const inner = definitions();
      expectSym(close[lexeme.text]!);
      if (lexeme.text === '[') return { t: 'opt', e: inner };
      if (lexeme.text === '{') return { t: 'rep', e: inner };
      return inner;
    }
    return { t: 'empty' };
  };

  const rules = new Map<string, Node>();
  while (p < lexemes.length) {
    const head = peek()!;
    if (head.kind !== 'meta') {
      throw new Error(`expected a rule name at ${head.offset}`);
    }
    p++;
    expectSym('=');
    const body = definitions();
    expectSym(';');
    if (rules.has(head.text)) {
      throw new Error(`rule '${head.text}' is defined twice`);
    }
    rules.set(head.text, body);
  }
  return rules;
}

export function refsOf(node: Node, into: Set<string> = new Set()): Set<string> {
  switch (node.t) {
    case 'ref':
      into.add(node.name);
      break;
    case 'alt':
    case 'seq':
      node.items.forEach((item) => refsOf(item, into));
      break;
    case 'opt':
    case 'rep':
      refsOf(node.e, into);
      break;
    case 'except':
      refsOf(node.a, into);
      refsOf(node.b, into);
      break;
  }
  return into;
}

/** The quoted terminals a node names directly, without following references. */
export function terminalsOf(node: Node): string[] {
  switch (node.t) {
    case 'term':
      return [node.value];
    case 'alt':
    case 'seq':
      return node.items.flatMap(terminalsOf);
    case 'opt':
    case 'rep':
      return terminalsOf(node.e);
    case 'except':
      return terminalsOf(node.a);
    default:
      return [];
  }
}

/** Every rule reachable from the roots; a leaf rule's body is not followed. */
export function reachableFrom(
  grammar: ReadonlyMap<string, Node>,
  roots: readonly string[],
  leaves: ReadonlySet<string> = new Set()
): Set<string> {
  const reached = new Set<string>();
  const stack = [...roots];
  while (stack.length > 0) {
    const name = stack.pop()!;
    if (reached.has(name)) continue;
    reached.add(name);
    const body = grammar.get(name);
    if (body && !leaves.has(name)) stack.push(...refsOf(body));
  }
  return reached;
}

/** How a recognizer reads its input, symbol by symbol. */
export interface Alphabet {
  readonly length: number;
  /** The end position when the terminal matches at `at`, else null. */
  terminal(value: string, at: number): number | null;
  /** A class rule bound to the input: the end position, or null; undefined when `name` is not a class. */
  cls(name: string, at: number): number | null | undefined;
}

/** Does `start` derive the whole input? */
export function recognizes(
  grammar: ReadonlyMap<string, Node>,
  start: string,
  input: Alphabet
): boolean {
  const memo = new Map<string, ReadonlySet<number>>();
  const active = new Set<string>();

  const run = (node: Node, at: number): ReadonlySet<number> => {
    switch (node.t) {
      case 'empty':
        return new Set([at]);
      case 'term': {
        const end = input.terminal(node.value, at);
        return end === null ? new Set() : new Set([end]);
      }
      case 'special':
        return new Set();
      case 'except': {
        // ISO 14977: what `a` matches, unless `b` matches the same span.
        const excluded = run(node.b, at);
        return new Set(
          [...run(node.a, at)].filter((end) => !excluded.has(end))
        );
      }
      case 'ref':
        return rule(node.name, at);
      case 'seq': {
        let current: ReadonlySet<number> = new Set([at]);
        for (const item of node.items) {
          const next = new Set<number>();
          for (const position of current) {
            for (const end of run(item, position)) next.add(end);
          }
          current = next;
          if (current.size === 0) break;
        }
        return current;
      }
      case 'alt': {
        const out = new Set<number>();
        for (const item of node.items) {
          for (const end of run(item, at)) out.add(end);
        }
        return out;
      }
      case 'opt':
        return new Set([at, ...run(node.e, at)]);
      case 'rep': {
        const seen = new Set<number>([at]);
        let frontier = [at];
        while (frontier.length > 0) {
          const next: number[] = [];
          for (const position of frontier) {
            for (const end of run(node.e, position)) {
              if (!seen.has(end)) {
                seen.add(end);
                next.push(end);
              }
            }
          }
          frontier = next;
        }
        return seen;
      }
    }
  };

  const rule = (name: string, at: number): ReadonlySet<number> => {
    const bound = input.cls(name, at);
    if (bound !== undefined)
      return bound === null ? new Set() : new Set([bound]);
    const key = `${name}@${at}`;
    const cached = memo.get(key);
    if (cached) return cached;
    if (active.has(key)) throw new Error(`left recursion through '${name}'`);
    const body = grammar.get(name);
    if (!body) throw new Error(`undefined rule '${name}'`);
    active.add(key);
    const result = run(body, at);
    active.delete(key);
    memo.set(key, result);
    return result;
  };

  return rule(start, 0).has(input.length);
}
