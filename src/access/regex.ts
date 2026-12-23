/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `matches`: the one predicate whose cost an attacker chooses, fenced
 * twice (ADR-015 D4)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `matches` is provided because the full spectrum was the decision. It is never
 * handed to the platform's backtracking `RegExp`: a pattern from a file and a
 * value from a model meeting in a backtracking engine is how a single tool call
 * pins a CPU. Instead:
 *
 *   1. **At analysis** a pattern is parsed by this module's own grammar, and
 *      refused if it carries a backreference, a lookaround, a quantifier nested
 *      inside a quantifier, or is not anchored at both ends — the diagnostic
 *      names the construct and offers the `glob` that replaces it.
 *   2. **At run time** the accepted pattern is compiled to a Thompson NFA and
 *      simulated: time is linear in the value times the pattern, with no
 *      backtracking at all, and the simulation runs under a **step budget that
 *      fails closed** — exhausted means refused, never allowed.
 *
 * No `eval`, no `new RegExp` on file content, no dependency.
 *
 * @module @pcl/access/regex
 */

/** Steps one match may take before it is refused (budget exhausted → deny). */
export const REGEX_STEP_BUDGET = 1_000_000;

/** Largest NFA a pattern may compile to; a bigger one is refused at analysis. */
export const MAX_REGEX_STATES = 4_096;

/** Largest counted repetition `{n,m}` accepted. */
export const MAX_REGEX_REPEAT = 256;

// ═══════════════════════════════════════════════════════════════════════════════
//                                 SYNTAX TREE
// ═══════════════════════════════════════════════════════════════════════════════

/** A set of code points, as sorted inclusive ranges, possibly negated. */
interface CharSet {
  readonly ranges: readonly (readonly [number, number])[];
  readonly negated: boolean;
}

type Node =
  | { readonly type: 'set'; readonly set: CharSet }
  | { readonly type: 'concat'; readonly items: readonly Node[] }
  | { readonly type: 'alt'; readonly options: readonly Node[] }
  | {
      readonly type: 'repeat';
      readonly item: Node;
      readonly min: number;
      readonly max: number | null;
    }
  | { readonly type: 'empty' };

export type RegexRefusal = {
  /** The construct refused, as the diagnostic names it. */
  readonly construct: string;
  readonly reason: string;
};

export type RegexCompilation =
  | { readonly ok: true; readonly regex: LinearRegex }
  | { readonly ok: false; readonly refusal: RegexRefusal };

const DIGIT: CharSet = { ranges: [[0x30, 0x39]], negated: false };
const WORD: CharSet = {
  ranges: [
    [0x30, 0x39],
    [0x41, 0x5a],
    [0x5f, 0x5f],
    [0x61, 0x7a],
  ],
  negated: false,
};
const SPACE: CharSet = {
  ranges: [
    [0x09, 0x0d],
    [0x20, 0x20],
  ],
  negated: false,
};
/** `.` — any character but a line break. */
const ANY: CharSet = {
  ranges: [
    [0x0a, 0x0a],
    [0x0d, 0x0d],
  ],
  negated: true,
};

class Refused extends Error {
  constructor(readonly refusal: RegexRefusal) {
    super(refusal.reason);
  }
}

/** Characters that must be escaped to be literal outside a class. */
const META = new Set([...'\\^$.|?*+()[]{}']);

class Parser {
  private position = 0;
  private readonly chars: readonly string[];

  constructor(pattern: string) {
    this.chars = [...pattern];
  }

  parse(): Node {
    if (this.chars[0] !== '^') {
      throw new Refused({
        construct: 'unanchored pattern',
        reason:
          'a pattern must start with ^ and end with $ — an unanchored pattern matches inside a value, which is rarely what a permission means',
      });
    }
    const last = this.chars.length - 1;
    if (last < 1 || this.chars[last] !== '$' || this.chars[last - 1] === '\\') {
      throw new Refused({
        construct: 'unanchored pattern',
        reason: 'a pattern must end with $',
      });
    }
    this.position = 1;
    const end = last;
    const node = this.alternation(end);
    if (this.position !== end) {
      throw this.unexpected();
    }
    return node;
  }

  private unexpected(): Refused {
    const char = this.chars[this.position] ?? 'end of pattern';
    return new Refused({
      construct: `"${char}"`,
      reason: `unexpected "${char}" at position ${this.position}`,
    });
  }

  private alternation(end: number): Node {
    const options: Node[] = [this.sequence(end)];
    while (this.position < end && this.chars[this.position] === '|') {
      this.position++;
      options.push(this.sequence(end));
    }
    return options.length === 1 ? options[0]! : { type: 'alt', options };
  }

  private sequence(end: number): Node {
    const items: Node[] = [];
    while (this.position < end) {
      const char = this.chars[this.position]!;
      if (char === '|' || char === ')') break;
      items.push(this.quantified(end));
    }
    if (items.length === 0) return { type: 'empty' };
    return items.length === 1 ? items[0]! : { type: 'concat', items };
  }

  private quantified(end: number): Node {
    const atom = this.atom(end);
    const quantifier = this.quantifier(end);
    if (quantifier === null) return atom;

    if (containsRepeat(atom)) {
      throw new Refused({
        construct: 'nested quantifier',
        reason:
          'a quantifier applied to something already quantified — the shape of catastrophic backtracking, refused whatever engine runs it',
      });
    }
    if (this.position < end && /[*+?{]/.test(this.chars[this.position]!)) {
      throw new Refused({
        construct: 'stacked quantifier',
        reason:
          'a quantifier directly after another one (a lazy or doubled quantifier) is outside the subset',
      });
    }
    return { type: 'repeat', item: atom, ...quantifier };
  }

  private quantifier(
    end: number
  ): { readonly min: number; readonly max: number | null } | null {
    if (this.position >= end) return null;
    const char = this.chars[this.position]!;
    if (char === '*') {
      this.position++;
      return { min: 0, max: null };
    }
    if (char === '+') {
      this.position++;
      return { min: 1, max: null };
    }
    if (char === '?') {
      this.position++;
      return { min: 0, max: 1 };
    }
    if (char !== '{') return null;

    const close = this.chars.indexOf('}', this.position);
    if (close < 0 || close >= end) throw this.unexpected();
    const body = this.chars.slice(this.position + 1, close).join('');
    const counted = /^(\d+)(?:(,)(\d*))?$/.exec(body);
    if (!counted) {
      throw new Refused({
        construct: `{${body}}`,
        reason: 'a counted repetition is {n}, {n,} or {n,m}',
      });
    }
    const min = Number(counted[1]);
    const max =
      counted[2] === undefined
        ? min
        : counted[3] === ''
          ? null
          : Number(counted[3]);
    if (min > MAX_REGEX_REPEAT || (max !== null && max > MAX_REGEX_REPEAT)) {
      throw new Refused({
        construct: `{${body}}`,
        reason: `a counted repetition is at most ${MAX_REGEX_REPEAT}`,
      });
    }
    if (max !== null && max < min) {
      throw new Refused({
        construct: `{${body}}`,
        reason: 'a counted repetition {n,m} needs n <= m',
      });
    }
    this.position = close + 1;
    return { min, max };
  }

  private atom(end: number): Node {
    const char = this.chars[this.position]!;
    switch (char) {
      case '(':
        return this.group(end);
      case '[':
        return { type: 'set', set: this.charClass(end) };
      case '.':
        this.position++;
        return { type: 'set', set: ANY };
      case '\\':
        return { type: 'set', set: this.escape(false) };
      case '^':
      case '$':
        throw new Refused({
          construct: `"${char}" inside the pattern`,
          reason: `"${char}" anchors only at the ends of the pattern`,
        });
      case '*':
      case '+':
      case '?':
      case '{':
        throw new Refused({
          construct: `"${char}"`,
          reason: `"${char}" quantifies nothing at position ${this.position}`,
        });
      default:
        this.position++;
        return { type: 'set', set: literal(char) };
    }
  }

  private group(end: number): Node {
    this.position++; // (
    if (this.chars[this.position] === '?') {
      const next = this.chars[this.position + 1];
      if (next === ':') {
        this.position += 2;
      } else if (next === '=' || next === '!') {
        throw new Refused({
          construct: 'lookahead',
          reason: 'a lookaround makes a match depend on more than one pass',
        });
      } else if (next === '<') {
        const after = this.chars[this.position + 2];
        throw new Refused(
          after === '=' || after === '!'
            ? {
                construct: 'lookbehind',
                reason:
                  'a lookaround makes a match depend on more than one pass',
              }
            : {
                construct: 'named group',
                reason:
                  'a named group exists for backreferences, which are refused; use (?: )',
              }
        );
      } else {
        throw new Refused({
          construct: `(?${next ?? ''}`,
          reason: 'only non-capturing (?: ) groups are in the subset',
        });
      }
    }
    const inner = this.alternation(end);
    if (this.chars[this.position] !== ')') throw this.unexpected();
    this.position++;
    return inner;
  }

  private escape(inClass: boolean): CharSet {
    this.position++; // backslash
    const char = this.chars[this.position];
    if (char === undefined) throw this.unexpected();
    this.position++;
    if (/[1-9]/.test(char) || char === 'k') {
      throw new Refused({
        construct: 'backreference',
        reason:
          'a backreference cannot be matched without backtracking, so its cost is the attacker’s to choose',
      });
    }
    switch (char) {
      case 'd':
        return DIGIT;
      case 'D':
        return { ...DIGIT, negated: true };
      case 'w':
        return WORD;
      case 'W':
        return { ...WORD, negated: true };
      case 's':
        return SPACE;
      case 'S':
        return { ...SPACE, negated: true };
      case 'n':
        return literal('\n');
      case 't':
        return literal('\t');
      case 'b':
      case 'B':
        if (inClass) return literal('\b');
        throw new Refused({
          construct: `\\${char}`,
          reason: 'a word boundary is an assertion, outside the subset',
        });
      case 'p':
      case 'P':
      case 'u':
      case 'x':
      case 'c':
        throw new Refused({
          construct: `\\${char}`,
          reason: `\\${char} is outside the subset; write the character itself`,
        });
      default:
        if (/[A-Za-z0-9]/.test(char)) {
          throw new Refused({
            construct: `\\${char}`,
            reason: `\\${char} is not an escape the subset knows`,
          });
        }
        return literal(char);
    }
  }

  private charClass(end: number): CharSet {
    this.position++; // [
    let negated = false;
    if (this.chars[this.position] === '^') {
      negated = true;
      this.position++;
    }
    const ranges: [number, number][] = [];
    let first = true;
    while (this.position < end) {
      const char = this.chars[this.position]!;
      if (char === ']' && !first) {
        this.position++;
        return { ranges: normalise(ranges), negated };
      }
      first = false;
      if (char === '[') {
        throw new Refused({
          construct: 'nested class',
          reason: 'a class inside a class is outside the subset',
        });
      }
      let low: CharSet;
      if (char === '\\') {
        low = this.escape(true);
      } else {
        this.position++;
        low = literal(char);
      }
      const single =
        !low.negated &&
        low.ranges.length === 1 &&
        low.ranges[0]![0] === low.ranges[0]![1];
      if (
        single &&
        this.chars[this.position] === '-' &&
        this.chars[this.position + 1] !== ']' &&
        this.position + 1 < end
      ) {
        this.position++; // -
        const next = this.chars[this.position]!;
        let high: CharSet;
        if (next === '\\') {
          high = this.escape(true);
        } else {
          this.position++;
          high = literal(next);
        }
        const from = low.ranges[0]![0];
        const to = high.ranges[0]![0];
        if (high.negated || high.ranges.length !== 1 || to < from) {
          throw new Refused({
            construct: 'class range',
            reason: 'a class range runs from a lower to a higher character',
          });
        }
        ranges.push([from, to]);
        continue;
      }
      if (low.negated) {
        throw new Refused({
          construct: 'negated escape in a class',
          reason: '\\D, \\W and \\S inside a class are outside the subset',
        });
      }
      ranges.push(...(low.ranges as [number, number][]));
    }
    throw this.unexpected();
  }
}

function literal(char: string): CharSet {
  const code = char.codePointAt(0)!;
  return { ranges: [[code, code]], negated: false };
}

function normalise(ranges: [number, number][]): [number, number][] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const range of sorted) {
    const last = out[out.length - 1];
    if (last && range[0] <= last[1] + 1) {
      last[1] = Math.max(last[1], range[1]);
    } else {
      out.push([range[0], range[1]]);
    }
  }
  return out;
}

function containsRepeat(node: Node): boolean {
  switch (node.type) {
    case 'repeat':
      return true;
    case 'concat':
      return node.items.some(containsRepeat);
    case 'alt':
      return node.options.some(containsRepeat);
    default:
      return false;
  }
}

function inSet(set: CharSet, code: number): boolean {
  let inside = false;
  for (const [low, high] of set.ranges) {
    if (code >= low && code <= high) {
      inside = true;
      break;
    }
  }
  return inside !== set.negated;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                                 THOMPSON NFA
// ═══════════════════════════════════════════════════════════════════════════════

/** One state: consumes a character in `set`, or is an ε-split, or accepts. */
interface State {
  set: CharSet | null;
  out: number[];
}

class Builder {
  readonly states: State[] = [];

  add(set: CharSet | null): number {
    if (this.states.length >= MAX_REGEX_STATES) {
      throw new Refused({
        construct: 'pattern size',
        reason: `the pattern compiles to more than ${MAX_REGEX_STATES} states`,
      });
    }
    this.states.push({ set, out: [] });
    return this.states.length - 1;
  }

  /** Builds `node` between a fresh entry and exit; returns both. */
  build(node: Node): { start: number; end: number } {
    switch (node.type) {
      case 'empty': {
        const state = this.add(null);
        return { start: state, end: state };
      }
      case 'set': {
        const start = this.add(node.set);
        const end = this.add(null);
        this.states[start]!.out.push(end);
        return { start, end };
      }
      case 'concat': {
        let first: { start: number; end: number } | null = null;
        let previous: { start: number; end: number } | null = null;
        for (const item of node.items) {
          const piece = this.build(item);
          if (previous) this.states[previous.end]!.out.push(piece.start);
          else first = piece;
          previous = piece;
        }
        return { start: first!.start, end: previous!.end };
      }
      case 'alt': {
        const start = this.add(null);
        const end = this.add(null);
        for (const option of node.options) {
          const piece = this.build(option);
          this.states[start]!.out.push(piece.start);
          this.states[piece.end]!.out.push(end);
        }
        return { start, end };
      }
      case 'repeat': {
        const start = this.add(null);
        let cursor = start;
        for (let i = 0; i < node.min; i++) {
          const piece = this.build(node.item);
          this.states[cursor]!.out.push(piece.start);
          cursor = piece.end;
        }
        const end = this.add(null);
        if (node.max === null) {
          const loop = this.build(node.item);
          this.states[cursor]!.out.push(loop.start, end);
          this.states[loop.end]!.out.push(loop.start, end);
        } else {
          this.states[cursor]!.out.push(end);
          for (let i = node.min; i < node.max; i++) {
            const piece = this.build(node.item);
            this.states[cursor]!.out.push(piece.start);
            this.states[piece.end]!.out.push(end);
            cursor = piece.end;
          }
        }
        return { start, end };
      }
    }
  }
}

/** The outcome of one match: matched, not matched, or budget exhausted. */
export type RegexOutcome = 'match' | 'no-match' | 'budget-exhausted';

/** A pattern inside the linear subset, compiled to an NFA. */
export class LinearRegex {
  private constructor(
    /** The pattern as written, for containment by textual identity (D8). */
    readonly source: string,
    private readonly states: readonly State[],
    private readonly start: number,
    private readonly accept: number
  ) {}

  /** Compiles `pattern`, or says which construct puts it outside the subset. */
  static compile(pattern: string): RegexCompilation {
    try {
      const tree = new Parser(pattern).parse();
      const builder = new Builder();
      const { start, end } = builder.build(tree);
      return {
        ok: true,
        regex: new LinearRegex(pattern, builder.states, start, end),
      };
    } catch (error) {
      if (error instanceof Refused)
        return { ok: false, refusal: error.refusal };
      throw error;
    }
  }

  /**
   * Whether the whole value matches, simulated state-set by state-set.
   *
   * Every state visit spends one step; past `budget` the answer is
   * `budget-exhausted`, which every caller treats as a refusal.
   */
  test(value: string, budget: number = REGEX_STEP_BUDGET): RegexOutcome {
    let steps = 0;
    const size = this.states.length;
    let list: number[] = [];

    const addState = (
      into: Uint8Array,
      target: number[],
      state: number
    ): boolean => {
      const stack = [state];
      while (stack.length > 0) {
        const next = stack.pop()!;
        if (into[next]) continue;
        into[next] = 1;
        if (++steps > budget) return false;
        const node = this.states[next]!;
        if (node.set === null) {
          for (const out of node.out) stack.push(out);
        } else {
          target.push(next);
        }
      }
      return true;
    };

    const closure = new Uint8Array(size);
    if (!addState(closure, list, this.start)) return 'budget-exhausted';
    let accepting = closure[this.accept] === 1;

    for (const char of value) {
      const code = char.codePointAt(0)!;
      const nextSet = new Uint8Array(size);
      const nextList: number[] = [];
      for (const state of list) {
        if (++steps > budget) return 'budget-exhausted';
        const node = this.states[state]!;
        if (node.set !== null && inSet(node.set, code)) {
          for (const out of node.out) {
            if (!addState(nextSet, nextList, out)) return 'budget-exhausted';
          }
        }
      }
      list = nextList;
      accepting = nextSet[this.accept] === 1;
      if (list.length === 0 && !accepting) return 'no-match';
    }

    return accepting ? 'match' : 'no-match';
  }
}

/**
 * The `glob` a refused pattern is usually trying to be, for the diagnostic.
 * Best effort and never applied: the author decides.
 */
export function suggestGlob(pattern: string): string {
  return (
    pattern
      .replace(/^\^/, '')
      .replace(/\$$/, '')
      .replace(/\.\*/g, '**')
      .replace(/\[\^\/\]\*/g, '*')
      .replace(/\\(.)/g, '$1')
      .replace(/[()+?|{}]/g, '') || '**'
  );
}
