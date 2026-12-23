/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the predicates, and containment between them (ADR-015 D4, D8)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Three things, each with one implementation:
 *
 *   - `compileClause` turns a clause as written into its canonical operand,
 *     through the **same** canonicalisers a model's argument goes through — or
 *     says why it cannot (the analyzer's refusal, and the runtime's fail-closed
 *     load check, read the same reason);
 *   - `evaluateClause` decides one clause against one canonical value;
 *   - `clauseContains` / `ruleContains` decide whether one rule's region lies
 *     inside another's. Inheritance narrowing (D8) and the unreachable-allow
 *     check (`E_SEMANTIC_067`) both consume it, and ADR-016's rights delta will.
 *     It answers `true`, `false`, or `'undecided'` — the last only where a
 *     `matches` pattern would have to be compared with something other than
 *     itself: regex containment is refused rather than approximated.
 *
 * Every predicate is linear in its input. `under` is segment-aware: `/srv/proj`
 * does not contain `/srv/project`, which is the single likeliest silent bug in
 * the whole feature and has its own mutation probe.
 *
 * @module @pcl/access/predicate
 */

import {
  canonicalEndpoint,
  canonicalHost,
  canonicalPath,
  canonicalProtocol,
  canonicalResource,
  canonicalUrl,
  parseIpv6,
  type CanonicalEndpoint,
  type CanonicalHost,
  type CanonicalPath,
  type CanonicalUrl,
  type IpAddress,
} from './canonical';
import type { AccessClause, AccessKindPolicy, AccessRule } from './policy';
import { LinearRegex, REGEX_STEP_BUDGET, suggestGlob } from './regex';
import type { PathMode } from './vocabulary';
import { PREDICATES_BY_KIND } from './vocabulary';

// ═══════════════════════════════════════════════════════════════════════════════
//                              CANONICAL VALUES
// ═══════════════════════════════════════════════════════════════════════════════

/** A value after canonicalisation, as every predicate receives it. */
export type CanonicalValue =
  | CanonicalPath
  | CanonicalUrl
  | CanonicalHost
  | CanonicalEndpoint
  | { readonly kind: 'port'; readonly value: number }
  | { readonly kind: 'protocol'; readonly value: string }
  | { readonly kind: 'resource'; readonly value: string }
  | { readonly kind: 'topic'; readonly value: string };

/** Outcome of one predicate on one value. */
export type ClauseOutcome = 'match' | 'no-match' | 'budget-exhausted';

// ═══════════════════════════════════════════════════════════════════════════════
//                                 IP RANGES
// ═══════════════════════════════════════════════════════════════════════════════

export interface Cidr {
  readonly version: 4 | 6;
  readonly bytes: readonly number[];
  readonly prefix: number;
}

/** `10.0.0.0/8`, `fc00::/7`. Host bits must be zero: a CIDR names a network. */
export function parseCidr(text: string): Cidr | null {
  const match = /^([^/]+)\/(\d{1,3})$/.exec(text.trim());
  if (!match) return null;
  const prefix = Number(match[2]);
  const address = match[1]!;
  let ip: IpAddress | null = null;
  if (address.includes(':')) {
    ip = parseIpv6(address);
  } else {
    const parts = address.split('.');
    if (
      parts.length === 4 &&
      parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
    ) {
      ip = { version: 4, bytes: parts.map(Number) };
    }
  }
  if (!ip) return null;
  const bits = ip.version === 4 ? 32 : 128;
  if (prefix > bits) return null;
  for (let bit = prefix; bit < bits; bit++) {
    if ((ip.bytes[bit >> 3]! >> (7 - (bit & 7))) & 1) return null;
  }
  return { version: ip.version, bytes: ip.bytes, prefix };
}

export function inCidr(ip: IpAddress, cidr: Cidr): boolean {
  if (ip.version !== cidr.version) return false;
  for (let bit = 0; bit < cidr.prefix; bit++) {
    const mask = 1 << (7 - (bit & 7));
    if ((ip.bytes[bit >> 3]! & mask) !== (cidr.bytes[bit >> 3]! & mask)) {
      return false;
    }
  }
  return true;
}

/** Whether `inner` lies wholly inside `outer`. */
function cidrWithin(inner: Cidr, outer: Cidr): boolean {
  return (
    inner.version === outer.version &&
    inner.prefix >= outer.prefix &&
    inCidr({ version: inner.version, bytes: inner.bytes }, outer)
  );
}

/**
 * What `private_networks` classifies (ADR-015 D3): loopback, link-local, the
 * unspecified address and "this network", RFC 1918, CGNAT, and IPv6 ULA.
 *
 * `::ffff:a.b.c.d` never reaches this list as IPv6: the canonicaliser maps it
 * to IPv4 first, so one address has one classification.
 */
export const PRIVATE_NETWORKS: readonly Cidr[] = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '::/128',
  '::1/128',
  'fc00::/7',
  'fe80::/10',
].map((text) => parseCidr(text)!);

/** RFC 6761: `localhost` and its subdomains resolve to loopback by definition. */
function isLocalhostName(name: string): boolean {
  return name === 'localhost' || name.endsWith('.localhost');
}

function isPrivateHost(host: CanonicalHost): boolean {
  if (host.ip === null) return isLocalhostName(host.value);
  return PRIVATE_NETWORKS.some((cidr) => inCidr(host.ip!, cidr));
}

// ═══════════════════════════════════════════════════════════════════════════════
//                                    GLOB
// ═══════════════════════════════════════════════════════════════════════════════

type GlobToken =
  | { readonly type: 'literal'; readonly char: string }
  | { readonly type: 'star' }
  | { readonly type: 'globstar' }
  | { readonly type: 'one' };

export interface Glob {
  readonly source: string;
  readonly tokens: readonly GlobToken[];
  readonly separator: string;
}

/**
 * One glob syntax (D4): `*` does not cross a separator, `**` does, `?` is one
 * character that is not a separator, `[` is literal. No brace expansion, no
 * extglob — a glob that expanded would be a second pattern language.
 */
export function compileGlob(source: string, separator: string): Glob {
  const tokens: GlobToken[] = [];
  const chars = [...source];
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i]!;
    if (char === '*') {
      if (chars[i + 1] === '*') {
        tokens.push({ type: 'globstar' });
        while (chars[i + 1] === '*') i++;
      } else {
        tokens.push({ type: 'star' });
      }
    } else if (char === '?') {
      tokens.push({ type: 'one' });
    } else {
      tokens.push({ type: 'literal', char });
    }
  }
  return { source, tokens, separator };
}

/** Whole-value glob match by dynamic programming, under a step budget. */
export function globMatch(
  glob: Glob,
  value: string,
  budget: number = REGEX_STEP_BUDGET
): ClauseOutcome {
  const text = [...value];
  const tokens = glob.tokens;
  let steps = 0;
  // reachable[j] — the first j tokens can match the text consumed so far.
  let reachable = new Uint8Array(tokens.length + 1);
  reachable[0] = 1;
  const close = (row: Uint8Array): void => {
    for (let j = 0; j < tokens.length; j++) {
      const token = tokens[j]!;
      if (row[j] && (token.type === 'star' || token.type === 'globstar')) {
        row[j + 1] = 1;
      }
    }
  };
  close(reachable);

  for (const char of text) {
    const next = new Uint8Array(tokens.length + 1);
    for (let j = 0; j < tokens.length; j++) {
      if (++steps > budget) return 'budget-exhausted';
      if (!reachable[j]) continue;
      const token = tokens[j]!;
      switch (token.type) {
        case 'literal':
          if (token.char === char) next[j + 1] = 1;
          break;
        case 'one':
          if (char !== glob.separator) next[j + 1] = 1;
          break;
        case 'star':
          if (char !== glob.separator) next[j] = 1;
          break;
        case 'globstar':
          next[j] = 1;
          break;
      }
    }
    close(next);
    reachable = next;
  }
  return reachable[tokens.length] ? 'match' : 'no-match';
}

/** The leading segments of a glob that carry no wildcard. */
function globLiteralSegments(glob: Glob): readonly string[] {
  const segments = glob.source.split(glob.separator);
  const literal: string[] = [];
  for (const segment of segments) {
    if (/[*?]/.test(segment)) break;
    literal.push(segment);
  }
  return literal;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              COMPILED CLAUSES
// ═══════════════════════════════════════════════════════════════════════════════

/** A host pattern: `"acme.com"` that label exactly, `".acme.com"` and below. */
export interface HostPattern {
  readonly base: string;
  readonly subdomains: boolean;
}

export type CompiledClause =
  | { readonly op: 'under'; readonly path: CanonicalPath }
  | { readonly op: 'url-under'; readonly segments: readonly string[] }
  | { readonly op: 'exact'; readonly values: readonly CanonicalValue[] }
  | { readonly op: 'prefix'; readonly value: string }
  | { readonly op: 'suffix'; readonly value: string }
  | { readonly op: 'glob'; readonly glob: Glob }
  | { readonly op: 'matches'; readonly regex: LinearRegex }
  | { readonly op: 'host'; readonly pattern: HostPattern }
  | { readonly op: 'scheme'; readonly values: readonly string[] }
  | {
      readonly op: 'port';
      readonly ranges: readonly (readonly [number, number])[];
    }
  | { readonly op: 'cidr'; readonly cidr: Cidr }
  | { readonly op: 'private_networks' };

/** Why a clause as written cannot be compiled. */
export interface ClauseRefusal {
  /** `regex` → `E_SEMANTIC_069`; `malformed` → `E_SEMANTIC_100`. */
  readonly code: 'malformed' | 'regex';
  readonly message: string;
  readonly suggestion?: string;
}

export type ClauseCompilation =
  | { readonly ok: true; readonly clause: CompiledClause }
  | { readonly ok: false; readonly refusal: ClauseRefusal };

const malformed = (
  message: string,
  suggestion?: string
): ClauseCompilation => ({
  ok: false,
  refusal: {
    code: 'malformed',
    message,
    ...(suggestion ? { suggestion } : {}),
  },
});

/**
 * Canonicalises one literal of a kind, exactly as an argument of that kind is
 * canonicalised at the boundary.
 */
export function canonicalLiteral(
  block: AccessKindPolicy,
  raw: unknown
): { ok: true; value: CanonicalValue } | { ok: false; reason: string } {
  switch (block.kind) {
    case 'path': {
      if (block.platform === null) {
        return { ok: false, reason: 'the path block declares no platform' };
      }
      const result = canonicalPath(raw, {
        platform: block.platform,
        pathCase: block.pathCase,
      });
      return result.ok ? result : { ok: false, reason: result.reason };
    }
    case 'url':
      return canonicalUrl(raw);
    case 'host':
      return canonicalHost(raw);
    case 'endpoint':
      return canonicalEndpoint(raw);
    case 'protocol':
      return canonicalProtocol(raw);
    case 'port':
      return typeof raw === 'number' &&
        Number.isInteger(raw) &&
        raw >= 1 &&
        raw <= 65_535
        ? { ok: true, value: { kind: 'port', value: raw } }
        : { ok: false, reason: 'a port is an integer between 1 and 65535' };
    case 'resource':
      return canonicalResource(raw);
    case 'topic': {
      if (typeof raw !== 'string') {
        return { ok: false, reason: 'a topic is a string' };
      }
      const label = raw.normalize('NFC');
      if (block.vocabulary !== null && !block.vocabulary.includes(label)) {
        return {
          ok: false,
          reason: `"${label}" is not in the declared vocabulary`,
        };
      }
      return { ok: true, value: { kind: 'topic', value: label } };
    }
  }
}

/** A path rule operand in the comparison case of its block. */
function pathComparisonText(path: CanonicalPath): string {
  return path.platform === 'posix'
    ? `/${path.keys.join('/')}`
    : `${path.root}\\${path.keys.join('\\')}`;
}

/** The text `matches` and `glob` read for a value of each kind. */
export function matchText(value: CanonicalValue): string {
  switch (value.kind) {
    case 'path':
      return pathComparisonText(value);
    case 'port':
      return String(value.value);
    default:
      return value.value;
  }
}

/** The URL path a url `under` / `glob` reads: decoded, joined with `/`. */
function urlPathText(value: CanonicalUrl): string {
  return `/${value.segments.join('/')}`;
}

/**
 * A rule operand compiled through the canonicaliser of its kind.
 *
 * Refused with a reason when the predicate does not apply to the kind, the
 * operand has the wrong shape, it does not canonicalise, or — for `matches` —
 * the pattern is outside the linear subset.
 */
export function compileClause(
  block: AccessKindPolicy,
  clause: AccessClause
): ClauseCompilation {
  const kind = block.kind;
  if (!PREDICATES_BY_KIND[kind].includes(clause.op)) {
    return malformed(
      `"${clause.op}" does not apply to a ${kind} rule`,
      `A ${kind} rule takes: ${PREDICATES_BY_KIND[kind].join(', ')}`
    );
  }

  switch (clause.op) {
    case 'exact':
    case 'one_of': {
      const raws: readonly (string | number)[] =
        clause.op === 'exact'
          ? [(clause as { readonly value: string }).value]
          : (clause as { readonly values: readonly (string | number)[] })
              .values;
      if (raws.length === 0) {
        return malformed('one_of lists nothing — a rule over nothing');
      }
      const values: CanonicalValue[] = [];
      for (const raw of raws) {
        const canonical = canonicalLiteral(block, raw);
        if (!canonical.ok) {
          return malformed(
            `${JSON.stringify(raw)} is not a canonical ${kind}: ${canonical.reason}`
          );
        }
        values.push(canonical.value);
      }
      return { ok: true, clause: { op: 'exact', values } };
    }

    case 'under': {
      if (kind === 'path') {
        const canonical = canonicalLiteral(block, clause.value);
        if (!canonical.ok) {
          return malformed(
            `under ${JSON.stringify(clause.value)} is not a canonical path: ${canonical.reason}`
          );
        }
        return {
          ok: true,
          clause: { op: 'under', path: canonical.value as CanonicalPath },
        };
      }
      // A url `under` is over the URL path, written as one: "/v1/reports".
      const parsed = canonicalUrl(`http://under.invalid${clause.value}`);
      if (!clause.value.startsWith('/') || !parsed.ok) {
        return malformed(
          `under ${JSON.stringify(clause.value)} is not a URL path`,
          'Write the path part of the URL, starting with "/": under "/v1/reports"'
        );
      }
      return {
        ok: true,
        clause: {
          op: 'url-under',
          segments: parsed.value.segments.filter(
            (segment, index, all) => segment !== '' || index < all.length - 1
          ),
        },
      };
    }

    case 'prefix':
      return {
        ok: true,
        clause: { op: 'prefix', value: clause.value.normalize('NFC') },
      };

    case 'suffix': {
      if (/[\\/]/.test(clause.value) || clause.value === '') {
        return malformed(
          `suffix ${JSON.stringify(clause.value)} must end a file name — it carries no separator`
        );
      }
      const value = clause.value.normalize('NFC');
      return {
        ok: true,
        clause: {
          op: 'suffix',
          value: block.pathCase === 'insensitive' ? value.toLowerCase() : value,
        },
      };
    }

    case 'glob': {
      let source = clause.value.normalize('NFC');
      if (kind === 'path') {
        if (block.platform === 'windows') {
          source = source.replace(/\//g, '\\');
          source = source.replace(
            /^([a-z]):/,
            (_, d: string) => `${d.toUpperCase()}:`
          );
        }
        const separator = block.platform === 'windows' ? '\\' : '/';
        const rooted =
          block.platform === 'windows'
            ? /^[A-Z]:\\/.test(source)
            : source.startsWith('/');
        const segments = source.split(separator).slice(1);
        if (
          !rooted ||
          segments.some((s) => s === '' || s === '.' || s === '..')
        ) {
          return malformed(
            `glob ${JSON.stringify(clause.value)} is not an absolute, normalised path pattern`,
            'Write it from the root, with no ".", ".." or doubled separator'
          );
        }
        if (block.pathCase === 'insensitive') {
          // The drive stays uppercase: it is the root, compared as the
          // canonical path writes it, never folded.
          source = source
            .toLowerCase()
            .replace(/^([a-z]):/, (_, d: string) => `${d.toUpperCase()}:`);
        }
        return {
          ok: true,
          clause: { op: 'glob', glob: compileGlob(source, separator) },
        };
      }
      if (!source.startsWith('/')) {
        return malformed(
          `glob ${JSON.stringify(clause.value)} on a url is over its path, starting with "/"`
        );
      }
      return {
        ok: true,
        clause: { op: 'glob', glob: compileGlob(source, '/') },
      };
    }

    case 'matches': {
      const compiled = LinearRegex.compile(clause.value);
      if (!compiled.ok) {
        return {
          ok: false,
          refusal: {
            code: 'regex',
            message: `matches ${JSON.stringify(clause.value)} is outside the linear subset: ${compiled.refusal.construct} — ${compiled.refusal.reason}`,
            suggestion: `A glob usually says the same thing without the risk: glob ${JSON.stringify(suggestGlob(clause.value))}`,
          },
        };
      }
      return { ok: true, clause: { op: 'matches', regex: compiled.regex } };
    }

    case 'host': {
      const subdomains = clause.value.startsWith('.');
      const base = canonicalHost(
        subdomains ? clause.value.slice(1) : clause.value
      );
      if (!base.ok) {
        return malformed(
          `host ${JSON.stringify(clause.value)} is not a host: ${base.reason}`
        );
      }
      if (subdomains && base.value.ip !== null) {
        return malformed(
          `host ${JSON.stringify(clause.value)} — an IP address has no subdomains`,
          'Use cidr "10.0.0.0/8" for a range of addresses'
        );
      }
      return {
        ok: true,
        clause: { op: 'host', pattern: { base: base.value.value, subdomains } },
      };
    }

    case 'scheme': {
      const values: string[] = [];
      for (const raw of clause.values) {
        const protocol = canonicalProtocol(raw);
        if (!protocol.ok) {
          return malformed(`scheme ${JSON.stringify(raw)}: ${protocol.reason}`);
        }
        values.push(protocol.value.value);
      }
      if (values.length === 0) return malformed('scheme lists nothing');
      return { ok: true, clause: { op: 'scheme', values } };
    }

    case 'port':
    case 'range': {
      const items =
        clause.op === 'range'
          ? [{ min: clause.min, max: clause.max }]
          : clause.values;
      if (items.length === 0) return malformed('port lists nothing');
      const ranges: [number, number][] = [];
      for (const item of items) {
        const [min, max] =
          typeof item === 'number' ? [item, item] : [item.min, item.max];
        const valid = (n: number) =>
          Number.isInteger(n) && n >= 1 && n <= 65_535;
        if (!valid(min) || !valid(max) || min > max) {
          return malformed(
            `port ${typeof item === 'number' ? item : `${min}..${max}`} — a port is an integer 1..65535, and a range runs low..high`
          );
        }
        ranges.push([min, max]);
      }
      return { ok: true, clause: { op: 'port', ranges } };
    }

    case 'cidr': {
      const cidr = parseCidr(clause.value);
      if (!cidr) {
        return malformed(
          `cidr ${JSON.stringify(clause.value)} is not a network`,
          'Write address/prefix with the host bits zero: "10.0.0.0/8", "fc00::/7"'
        );
      }
      return { ok: true, clause: { op: 'cidr', cidr } };
    }

    case 'private_networks':
      return { ok: true, clause: { op: 'private_networks' } };
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                                 EVALUATION
// ═══════════════════════════════════════════════════════════════════════════════

function hostOf(value: CanonicalValue): CanonicalHost | null {
  switch (value.kind) {
    case 'host':
      return value;
    case 'url':
    case 'endpoint':
      return value.host;
    default:
      return null;
  }
}

function hostMatches(pattern: HostPattern, host: CanonicalHost): boolean {
  if (host.value === pattern.base) return true;
  return pattern.subdomains && host.ip === null
    ? host.value.endsWith(`.${pattern.base}`)
    : false;
}

/** Segment-aware: equal, or a strict descendant. Never a string prefix. */
function segmentsUnder(
  base: readonly string[],
  value: readonly string[]
): boolean {
  if (value.length < base.length) return false;
  for (let i = 0; i < base.length; i++) {
    if (value[i] !== base[i]) return false;
  }
  return true;
}

function sameValue(a: CanonicalValue, b: CanonicalValue): boolean {
  if (a.kind === 'path' && b.kind === 'path') {
    return (
      a.root === b.root &&
      segmentsUnder(a.keys, b.keys) &&
      a.keys.length === b.keys.length
    );
  }
  return a.kind === b.kind && a.value === b.value;
}

/** One clause, one canonical value. Linear, and bounded where it could not be. */
export function evaluateClause(
  clause: CompiledClause,
  value: CanonicalValue,
  budget: number = REGEX_STEP_BUDGET
): ClauseOutcome {
  const yes = (condition: boolean): ClauseOutcome =>
    condition ? 'match' : 'no-match';

  switch (clause.op) {
    case 'under':
      return yes(
        value.kind === 'path' &&
          value.root === clause.path.root &&
          segmentsUnder(clause.path.keys, value.keys)
      );
    case 'url-under':
      return yes(
        value.kind === 'url' && segmentsUnder(clause.segments, value.segments)
      );
    case 'exact':
      return yes(
        clause.values.some((candidate) => sameValue(candidate, value))
      );
    case 'prefix':
      return yes(
        (value.kind === 'resource' || value.kind === 'topic') &&
          value.value.startsWith(clause.value)
      );
    case 'suffix': {
      if (value.kind !== 'path') return 'no-match';
      const last = value.keys[value.keys.length - 1];
      return yes(last !== undefined && last.endsWith(clause.value));
    }
    case 'glob':
      return globMatch(
        clause.glob,
        value.kind === 'url' ? urlPathText(value) : matchText(value),
        budget
      );
    case 'matches':
      return clause.regex.test(matchText(value), budget);
    case 'host': {
      const host = hostOf(value);
      return yes(host !== null && hostMatches(clause.pattern, host));
    }
    case 'scheme':
      return yes(
        (value.kind === 'url' && clause.values.includes(value.scheme)) ||
          (value.kind === 'endpoint' &&
            value.scheme !== null &&
            clause.values.includes(value.scheme))
      );
    case 'port': {
      const port =
        value.kind === 'port'
          ? value.value
          : value.kind === 'url' || value.kind === 'endpoint'
            ? value.port
            : null;
      return yes(
        port !== null &&
          clause.ranges.some(([min, max]) => port >= min && port <= max)
      );
    }
    case 'cidr': {
      const host = hostOf(value);
      return yes(host?.ip != null && inCidr(host.ip, clause.cidr));
    }
    case 'private_networks': {
      const host = hostOf(value);
      return yes(host !== null && isPrivateHost(host));
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//                                 CONTAINMENT
// ═══════════════════════════════════════════════════════════════════════════════

export type Containment = true | false | 'undecided';

function rangesWithin(
  inner: readonly (readonly [number, number])[],
  outer: readonly (readonly [number, number])[]
): boolean {
  const merged = [...outer]
    .map(([a, b]) => [a, b] as [number, number])
    .sort((x, y) => x[0] - y[0]);
  const union: [number, number][] = [];
  for (const range of merged) {
    const last = union[union.length - 1];
    if (last && range[0] <= last[1] + 1) last[1] = Math.max(last[1], range[1]);
    else union.push(range);
  }
  return inner.every(([min, max]) =>
    union.some(([low, high]) => min >= low && max <= high)
  );
}

/**
 * Whether every value `child` admits is admitted by `parent` — both clauses of
 * one kind.
 *
 * An enumerated child (`exact`, `one_of`) is decided by evaluating the parent
 * on each value, which is exact for every predicate, `matches` included. For
 * the rest, the pairs below are decided structurally; anything else is `false`
 * except a `matches` compared with anything but itself, which is `'undecided'`.
 */
export function clauseContains(
  parent: CompiledClause,
  child: CompiledClause
): Containment {
  if (child.op === 'exact') {
    let undecided = false;
    for (const value of child.values) {
      const outcome = evaluateClause(parent, value);
      if (outcome === 'no-match') return false;
      if (outcome === 'budget-exhausted') undecided = true;
    }
    return undecided ? 'undecided' : true;
  }

  switch (parent.op) {
    case 'under':
      if (child.op === 'under') {
        return (
          child.path.root === parent.path.root &&
          segmentsUnder(parent.path.keys, child.path.keys)
        );
      }
      if (child.op === 'glob') {
        const literal = globLiteralSegments(child.glob);
        const root = literal[0] ?? '';
        const expected =
          parent.path.platform === 'posix' ? '' : parent.path.root;
        return (
          root === expected &&
          segmentsUnder(parent.path.keys, literal.slice(1)) &&
          literal.length - 1 >= parent.path.keys.length
        );
      }
      break;
    case 'url-under':
      if (child.op === 'url-under') {
        return segmentsUnder(parent.segments, child.segments);
      }
      break;
    case 'prefix':
      if (child.op === 'prefix') return child.value.startsWith(parent.value);
      break;
    case 'suffix':
      if (child.op === 'suffix') return child.value.endsWith(parent.value);
      break;
    case 'glob':
      if (child.op === 'glob') {
        return child.glob.source === parent.glob.source ? true : false;
      }
      break;
    case 'matches':
      if (child.op === 'matches') {
        // Regex containment is refused, not approximated (D8): identical
        // text is the only containment decided.
        return child.regex.source === parent.regex.source ? true : 'undecided';
      }
      return 'undecided';
    case 'host':
      if (child.op === 'host') {
        if (child.pattern.base === parent.pattern.base) {
          return parent.pattern.subdomains || !child.pattern.subdomains;
        }
        return (
          parent.pattern.subdomains &&
          child.pattern.base.endsWith(`.${parent.pattern.base}`)
        );
      }
      break;
    case 'scheme':
      if (child.op === 'scheme') {
        return child.values.every((value) => parent.values.includes(value));
      }
      break;
    case 'port':
      if (child.op === 'port') return rangesWithin(child.ranges, parent.ranges);
      break;
    case 'cidr':
      if (child.op === 'cidr') return cidrWithin(child.cidr, parent.cidr);
      break;
    case 'private_networks':
      if (child.op === 'private_networks') return true;
      if (child.op === 'cidr') {
        return PRIVATE_NETWORKS.some((network) =>
          cidrWithin(child.cidr, network)
        );
      }
      break;
    case 'exact':
      break;
  }

  return child.op === 'matches' ? 'undecided' : false;
}

/** A rule with its clauses compiled. */
export interface CompiledRule {
  readonly rule: AccessRule;
  readonly clauses: readonly CompiledClause[];
}

/** Whether a rule applies to a use of the resource in `mode`. */
export function ruleApplies(rule: AccessRule, mode: PathMode | null): boolean {
  return rule.mode === null || mode === null || rule.mode === mode;
}

/** Whether `parent`'s modes cover every mode `child` applies to. */
function modeCovers(parent: PathMode | null, child: PathMode | null): boolean {
  return parent === null || parent === child;
}

/**
 * Whether `child`'s region lies inside `parent`'s (D8, `E_SEMANTIC_067`).
 *
 * Both are conjunctions of clauses. For every parent clause, some child clause
 * must lie inside it; that is sound for a conjunction, and exact for the
 * one-clause rules almost every file writes.
 */
export function ruleContains(
  parent: CompiledRule,
  child: CompiledRule
): Containment {
  if (!modeCovers(parent.rule.mode, child.rule.mode)) return false;

  let undecided = false;
  for (const parentClause of parent.clauses) {
    let best: Containment = false;
    for (const childClause of child.clauses) {
      const result = clauseContains(parentClause, childClause);
      if (result === true) {
        best = true;
        break;
      }
      if (result === 'undecided') best = 'undecided';
    }
    if (best === false) return false;
    if (best === 'undecided') undecided = true;
  }
  return undecided ? 'undecided' : true;
}

/** Whether every clause of a rule matches the value (a conjunction). */
export function evaluateRule(
  rule: CompiledRule,
  value: CanonicalValue,
  budget: number = REGEX_STEP_BUDGET
): ClauseOutcome {
  for (const clause of rule.clauses) {
    const outcome = evaluateClause(clause, value, budget);
    if (outcome !== 'match') return outcome;
  }
  return 'match';
}
