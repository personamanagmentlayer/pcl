/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — canonicalisation is the control (ADR-015 D3)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A model supplies the value; a rule is compared against it. Unless both pass
 * through **one** total function first, `/srv/project/../../etc/shadow`,
 * `http://2130706433` and `SECRET.TXT.` are not the strings the rule was
 * written against, and the comparison is theatre. So every resource type has
 * exactly one canonicaliser here, pure, with no I/O, and its rejections are part
 * of the specification rather than accidents of a parser.
 *
 * The same functions canonicalise a rule's operands at analysis and a model's
 * arguments at run time: a second implementation would be a second decision on
 * the same value, which is how two decisions diverge.
 *
 * Not decided here, and said so: symlinks and hard links (a lexical path cannot
 * see them) and DNS (a name resolving to a private address is a resolution-time
 * fact). Both belong to a host resolver, `resolve_with` (D6).
 *
 * WHATWG parsing is the platform `URL` global — the standard's own reference
 * behaviour, including IDNA and the IPv4 number forms — and nothing here
 * imports from the runtime or the loader.
 *
 * @module @pcl/access/canonical
 */

import {
  MAX_RESOURCE_CHARS,
  type PathCase,
  type PathPlatform,
} from './vocabulary';

/** A canonicalisation either produces the canonical value or says why not. */
export type Canonical<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: string };

const ok = <T>(value: T): Canonical<T> => ({ ok: true, value });
const refuse = <T>(reason: string): Canonical<T> => ({ ok: false, reason });

// ═══════════════════════════════════════════════════════════════════════════════
//                              SHARED TEXT CHECKS
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Whether a JS string is well-formed UTF-16: no lone surrogate.
 *
 * A lone surrogate has no UTF-8 encoding, so the OS receiving it would see a
 * replacement character or an error — a different name from the one decided.
 */
export function isWellFormed(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/** True when the text carries a C0 control character or DEL. */
function hasControl(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * The checks every textual resource passes before its own rules: a string, of
 * bounded length, well-formed, with no NUL or other control character.
 *
 * Control characters are refused for every type, not only NUL (D3 names NUL):
 * a newline in a file name or a host is a log-injection and parser-differential
 * hazard with no legitimate use in a resource a model names.
 */
function textOf(raw: unknown, type: string): Canonical<string> {
  if (typeof raw !== 'string') {
    return refuse(
      `a ${type} is a string, got ${raw === null ? 'null' : typeof raw}`
    );
  }
  if (raw.length === 0) return refuse(`an empty ${type}`);
  if (raw.length > MAX_RESOURCE_CHARS) {
    return refuse(
      `longer than ${MAX_RESOURCE_CHARS} characters — refused unread`
    );
  }
  if (!isWellFormed(raw)) {
    return refuse('ill-formed Unicode (a lone surrogate)');
  }
  if (raw.includes('\u0000')) return refuse('a NUL byte');
  if (hasControl(raw)) return refuse('a control character');
  return ok(raw.normalize('NFC'));
}

// ═══════════════════════════════════════════════════════════════════════════════
//                                    PATH
// ═══════════════════════════════════════════════════════════════════════════════

export interface PathOptions {
  readonly platform: PathPlatform;
  readonly pathCase: PathCase;
}

export interface CanonicalPath {
  readonly kind: 'path';
  /** The canonical spelling, handed to the capability handler. */
  readonly value: string;
  /** `/` on posix, `C:` (drive, uppercased) on windows. */
  readonly root: string;
  /** Segments as written, after normalisation. */
  readonly segments: readonly string[];
  /**
   * Segments as compared: equal to `segments`, or lowercased when the block
   * declares `path_case: insensitive`. Every predicate compares these.
   */
  readonly keys: readonly string[];
  readonly platform: PathPlatform;
}

/** Win32 device names, refused with or without an extension. */
const WINDOWS_RESERVED = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  'conin$',
  'conout$',
  ...Array.from({ length: 10 }, (_, i) => `com${i}`),
  ...Array.from({ length: 10 }, (_, i) => `lpt${i}`),
  // The superscript digits Win32 also treats as device suffixes.
  'com¹',
  'com²',
  'com³',
  'lpt¹',
  'lpt²',
  'lpt³',
]);

/** Characters the Win32 naming rules forbid in a path component. */
const WINDOWS_FORBIDDEN = /[<>"|?*:]/;

/** An 8.3 short name: `PROGRA~1`. Two names for one file, so refused. */
const WINDOWS_SHORT_NAME = /~\d/;

function windowsSegmentProblem(segment: string): string | null {
  if (WINDOWS_FORBIDDEN.test(segment)) {
    return `"${segment}" carries a character Windows forbids in a name (< > " | ? * :) — ":" would also name an alternate data stream`;
  }
  if (/[. ]$/.test(segment)) {
    return `"${segment}" ends with a dot or a space, which Windows strips — two names would reach one file under two decisions`;
  }
  const stem = segment.split('.')[0]!.trimEnd().toLowerCase();
  if (WINDOWS_RESERVED.has(stem)) {
    return `"${segment}" is a reserved Windows device name`;
  }
  if (WINDOWS_SHORT_NAME.test(segment)) {
    return `"${segment}" looks like an 8.3 short name, a second name for another file`;
  }
  return null;
}

/**
 * The canonical form of an absolute path (ADR-015 D3).
 *
 * Refused: a relative path, NUL and control characters, ill-formed Unicode, a
 * path escaping above its root once `..` is resolved. On windows also: a UNC
 * or `\\?\` / `\\.\` prefix, a drive-relative path (`C:foo`), a reserved device
 * name, a trailing dot or space, an 8.3 short name, and a forbidden character.
 *
 * Normalised: Unicode NFC, duplicate separators collapsed, `.` and `..`
 * resolved **lexically**, trailing separator stripped; on windows `/` is a
 * separator, the canonical one is `\`, and the drive letter is uppercased.
 */
export function canonicalPath(
  raw: unknown,
  options: PathOptions
): Canonical<CanonicalPath> {
  const text = textOf(raw, 'path');
  if (!text.ok) return text;
  const value = text.value;

  let root: string;
  let rest: string;

  if (options.platform === 'posix') {
    if (!value.startsWith('/')) {
      return refuse('not an absolute path — it does not start with "/"');
    }
    root = '/';
    rest = value;
  } else {
    if (value.startsWith('\\\\') || value.startsWith('//')) {
      return refuse(
        'a UNC or device path (\\\\server, \\\\?\\, \\\\.\\) — it bypasses the normalisation this decision rests on'
      );
    }
    const drive = /^([A-Za-z]):([\\/]|$)/.exec(value);
    if (!drive) {
      return refuse(
        value.startsWith('\\') || value.startsWith('/')
          ? 'no drive letter — a rooted path without one resolves against whatever drive is current'
          : /^[A-Za-z]:/.test(value)
            ? 'a drive-relative path (C:foo) — it resolves against the drive’s current directory'
            : 'not an absolute path — expected a drive, e.g. C:\\'
      );
    }
    if (drive[2] === '') {
      return refuse(
        'a bare drive (C:) is drive-relative — write C:\\ for its root'
      );
    }
    root = `${drive[1]!.toUpperCase()}:`;
    rest = value.slice(2);
  }

  const separator = options.platform === 'posix' ? /\/+/ : /[\\/]+/;
  const segments: string[] = [];
  for (const segment of rest.split(separator)) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (segments.length === 0) {
        return refuse('escapes above its root once ".." is resolved');
      }
      segments.pop();
      continue;
    }
    if (options.platform === 'windows') {
      const problem = windowsSegmentProblem(segment);
      if (problem) return refuse(problem);
    }
    segments.push(segment);
  }

  const keys =
    options.pathCase === 'insensitive'
      ? segments.map((segment) => segment.toLowerCase())
      : segments;

  const canonical =
    options.platform === 'posix'
      ? `/${segments.join('/')}`
      : `${root}\\${segments.join('\\')}`;

  return ok({
    kind: 'path',
    value: canonical,
    root,
    segments,
    keys,
    platform: options.platform,
  });
}

/** The separator a canonical path of this platform is written with. */
export function pathSeparator(platform: PathPlatform): string {
  return platform === 'posix' ? '/' : '\\';
}

// ═══════════════════════════════════════════════════════════════════════════════
//                                 IP AND HOST
// ═══════════════════════════════════════════════════════════════════════════════

export interface IpAddress {
  readonly version: 4 | 6;
  /** 4 or 16 bytes, network order. */
  readonly bytes: readonly number[];
}

export interface CanonicalHost {
  readonly kind: 'host';
  /** Lowercase, IDNA (punycode), no trailing dot; an IP in canonical text. */
  readonly value: string;
  /** Non-null when the host is an IP literal, in any notation it was written. */
  readonly ip: IpAddress | null;
}

/** Parses dotted-decimal IPv4 (the only form WHATWG serialises to). */
function parseIpv4(text: string): IpAddress | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  const bytes: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const byte = Number(part);
    if (byte > 255) return null;
    bytes.push(byte);
  }
  return { version: 4, bytes };
}

/** Parses an IPv6 literal, compressed or not, with an optional dotted tail. */
export function parseIpv6(text: string): IpAddress | null {
  let body = text;
  let tail: number[] = [];
  const dotted = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(body);
  if (dotted) {
    const v4 = parseIpv4(dotted[2]!);
    if (!v4) return null;
    tail = [
      (v4.bytes[0]! << 8) | v4.bytes[1]!,
      (v4.bytes[2]! << 8) | v4.bytes[3]!,
    ];
    body = dotted[1]!.endsWith('::') ? dotted[1]! : dotted[1]!.slice(0, -1);
  }

  const halves = body.split('::');
  if (halves.length > 2) return null;
  const words = (part: string): number[] | null => {
    if (part === '') return [];
    const out: number[] = [];
    for (const word of part.split(':')) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(word)) return null;
      out.push(parseInt(word, 16));
    }
    return out;
  };
  const head = words(halves[0]!);
  const back = halves.length === 2 ? words(halves[1]!) : [];
  if (!head || !back) return null;

  const total = head.length + back.length + tail.length;
  let groups: number[];
  if (halves.length === 2) {
    if (total > 7) return null;
    groups = [
      ...head,
      ...new Array<number>(8 - total).fill(0),
      ...back,
      ...tail,
    ];
  } else {
    if (total !== 8) return null;
    groups = [...head, ...tail];
  }

  const bytes: number[] = [];
  for (const group of groups) bytes.push(group >> 8, group & 0xff);
  return { version: 6, bytes };
}

/** `::ffff:a.b.c.d` is IPv4 on the wire, so it is canonicalised to IPv4. */
function unmapIpv4(ip: IpAddress): IpAddress {
  if (ip.version !== 6) return ip;
  const prefix = ip.bytes.slice(0, 12);
  const mapped =
    prefix.slice(0, 10).every((byte) => byte === 0) &&
    prefix[10] === 0xff &&
    prefix[11] === 0xff;
  return mapped ? { version: 4, bytes: ip.bytes.slice(12) } : ip;
}

/** The canonical text of an IP: dotted decimal, or RFC 5952 IPv6. */
export function formatIp(ip: IpAddress): string {
  if (ip.version === 4) return ip.bytes.join('.');
  const groups: number[] = [];
  for (let i = 0; i < 16; i += 2) {
    groups.push((ip.bytes[i]! << 8) | ip.bytes[i + 1]!);
  }
  // RFC 5952: compress the longest run of two or more zero groups, the first
  // one on a tie.
  let bestStart = -1;
  let bestLength = 0;
  for (let i = 0; i < 8; ) {
    if (groups[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && groups[j] === 0) j++;
    if (j - i > bestLength && j - i >= 2) {
      bestStart = i;
      bestLength = j - i;
    }
    i = j;
  }
  const hex = groups.map((group) => group.toString(16));
  if (bestStart < 0) return hex.join(':');
  const left = hex.slice(0, bestStart).join(':');
  const right = hex.slice(bestStart + bestLength).join(':');
  return `${left}::${right}`;
}

/**
 * The canonical form of a host name or IP literal (ADR-015 D3).
 *
 * IDNA through the WHATWG host parser, lowercase, trailing dot stripped. An IP
 * literal is parsed **as an IP**, so `0x7f.1`, `2130706433`, `127.1`,
 * `0177.0.0.1` and `::ffff:127.0.0.1` reach one canonical address. A non-ASCII
 * name that does not IDNA-encode is refused, never passed through.
 *
 * Refused outright: a port, a path, userinfo or a percent sign smuggled into
 * the value — a host is a host, and a value carrying more is a value whose
 * meaning depends on which parser reads it next.
 */
export function canonicalHost(raw: unknown): Canonical<CanonicalHost> {
  const text = textOf(raw, 'host');
  if (!text.ok) return text;
  const value = text.value;

  if (/[\s/\\?#@%]/.test(value)) {
    return refuse(
      'a host carries no space, path, query, fragment, userinfo or percent-encoding'
    );
  }

  let bracketed: string;
  if (value.startsWith('[') && value.endsWith(']')) {
    bracketed = value;
  } else if (value.includes(':')) {
    // A bare colon is either an IPv6 literal or a port; a host type carries no
    // port, so it must parse as IPv6 or it is refused.
    bracketed = `[${value}]`;
  } else {
    bracketed = value;
  }

  let hostname: string;
  try {
    const url = new URL(`http://${bracketed}/`);
    if (url.port !== '' || url.pathname !== '/') {
      return refuse('not a bare host');
    }
    hostname = url.hostname;
  } catch {
    return refuse(
      'not a valid host name or IP literal (a non-ASCII name must IDNA-encode)'
    );
  }

  if (hostname.startsWith('[')) {
    const parsed = parseIpv6(hostname.slice(1, -1));
    if (!parsed) return refuse('not a valid IPv6 literal');
    const ip = unmapIpv4(parsed);
    return ok({ kind: 'host', value: formatIp(ip), ip });
  }

  if (hostname.endsWith('.')) hostname = hostname.slice(0, -1);
  if (hostname === '') return refuse('an empty host');

  const v4 = parseIpv4(hostname);
  if (v4) return ok({ kind: 'host', value: formatIp(v4), ip: v4 });

  // WHATWG refuses a name whose last label is numeric and not a valid IPv4;
  // anything reaching here is a domain name. It accepts empty labels and
  // over-long ones, which DNS does not: `a..b` would be a name no resolver
  // answers for, decided as though one did.
  const labels = hostname.split('.');
  if (labels.some((label) => label === '' || label.length > 63)) {
    return refuse('a host label is empty or longer than 63 characters');
  }
  if (hostname.length > 253) return refuse('a host is at most 253 characters');
  return ok({ kind: 'host', value: hostname, ip: null });
}

/** A host as it is written inside a URL or an endpoint: IPv6 bracketed. */
export function serializeHost(host: CanonicalHost): string {
  return host.ip?.version === 6 ? `[${host.value}]` : host.value;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                                    URL
// ═══════════════════════════════════════════════════════════════════════════════

/** Ports a scheme reaches when none is written (WHATWG special schemes). */
export const DEFAULT_PORTS: Readonly<Record<string, number>> = {
  http: 80,
  https: 443,
  ws: 80,
  wss: 443,
  ftp: 21,
};

export interface CanonicalUrl {
  readonly kind: 'url';
  /** The canonical spelling, handed to the capability handler. */
  readonly value: string;
  readonly scheme: string;
  readonly host: CanonicalHost;
  /** The port reached: the written one, or the scheme's default; null if unknown. */
  readonly port: number | null;
  /** Path segments, percent-decoded exactly once and NFC-normalised. */
  readonly segments: readonly string[];
  /** The query as WHATWG serialises it, `''` when absent. */
  readonly query: string;
}

export interface UrlOptions {
  /**
   * Schemes the persona's `protocol { }` block allows, or null when it
   * declares none. A scheme outside a declared set is refused here (D3).
   */
  readonly allowedSchemes: readonly string[] | null;
}

/** RFC 3986 unreserved and sub-delims, `:` and `@`: written literally. */
const PATH_SEGMENT_LITERAL = /[A-Za-z0-9\-._~!$&'()*+,;=:@]/;

/** One decoded segment re-encoded the one canonical way. */
function encodeSegment(segment: string): string {
  let out = '';
  for (const char of segment) {
    if (PATH_SEGMENT_LITERAL.test(char)) {
      out += char;
      continue;
    }
    for (const byte of new TextEncoder().encode(char)) {
      out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return out;
}

/**
 * The canonical form of an absolute URL (ADR-015 D3).
 *
 * WHATWG parse. Refused: a relative URL, userinfo (`user:pass@`), a backslash
 * or a control character in the raw text, a scheme outside the declared
 * `protocol` set, an empty host, a non-ASCII host that does not IDNA-encode,
 * malformed percent-encoding, and a segment that decodes to a separator or a
 * dot segment — an encoded `/` or `..` is a second path one server decodes and
 * another does not.
 *
 * Normalised: scheme and host lowercased, host IDNA and trailing dot stripped,
 * an IP literal canonical, default port removed, path percent-decoded **exactly
 * once** then re-encoded canonically, dot segments resolved, fragment dropped.
 */
export function canonicalUrl(
  raw: unknown,
  options: UrlOptions = { allowedSchemes: null }
): Canonical<CanonicalUrl> {
  const text = textOf(raw, 'URL');
  if (!text.ok) return text;
  const value = text.value;

  if (/[\s\\]/.test(value)) {
    return refuse(
      'a space or a backslash — WHATWG reads "\\" as "/" and other parsers do not'
    );
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return refuse('not an absolute URL');
  }

  if (url.username !== '' || url.password !== '') {
    return refuse('userinfo (user:pass@) — the host after "@" is not the host');
  }

  const scheme = url.protocol.slice(0, -1).toLowerCase();
  if (
    options.allowedSchemes !== null &&
    !options.allowedSchemes.includes(scheme)
  ) {
    return refuse(
      `scheme "${scheme}" is outside this persona's protocol set (${options.allowedSchemes.join(', ') || 'none'})`
    );
  }

  if (url.hostname === '') return refuse('no host');
  let hostText = url.hostname;
  if (!(scheme in DEFAULT_PORTS) && scheme !== 'file') {
    // A non-special scheme keeps its host opaque; the host rules are the same
    // whatever the scheme, so it goes through the host canonicaliser.
    try {
      hostText = decodeURIComponent(hostText);
    } catch {
      return refuse('malformed percent-encoding in the host');
    }
  }
  const host = canonicalHost(hostText);
  if (!host.ok) return refuse(`host: ${host.reason}`);

  const explicitPort = url.port === '' ? null : Number(url.port);
  const defaultPort = DEFAULT_PORTS[scheme] ?? null;
  const port = explicitPort ?? defaultPort;
  const written =
    explicitPort !== null && explicitPort !== defaultPort ? explicitPort : null;

  if (!url.pathname.startsWith('/') && url.pathname !== '') {
    return refuse('an opaque path — not a hierarchical URL');
  }

  const segments: string[] = [];
  for (const piece of url.pathname.split('/').slice(1)) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(piece);
    } catch {
      return refuse('malformed percent-encoding in the path');
    }
    if (decoded.includes('/') || decoded.includes('\\')) {
      return refuse(
        'a path segment encodes a separator (%2F or %5C) — a server that decodes it routes elsewhere'
      );
    }
    if (decoded === '.' || decoded === '..') {
      return refuse('a path segment encodes a dot segment');
    }
    if (decoded.includes('\u0000') || hasControl(decoded)) {
      return refuse('a path segment encodes a control character');
    }
    if (!isWellFormed(decoded)) {
      return refuse('a path segment encodes ill-formed Unicode');
    }
    segments.push(decoded.normalize('NFC'));
  }

  const path = `/${segments.map(encodeSegment).join('/')}`;
  const canonical = `${scheme}://${serializeHost(host.value)}${written !== null ? `:${written}` : ''}${path}${url.search}`;

  return ok({
    kind: 'url',
    value: canonical,
    scheme,
    host: host.value,
    port,
    segments,
    query: url.search,
  });
}

// ═══════════════════════════════════════════════════════════════════════════════
//                        PORT, PROTOCOL, ENDPOINT
// ═══════════════════════════════════════════════════════════════════════════════

export interface CanonicalPort {
  readonly kind: 'port';
  readonly value: number;
}

/**
 * A port: an integer 1..65535, on the wire a JSON number. Nothing is coerced
 * (ADR-013 D2): `"443"` is not `443`.
 */
export function canonicalPort(raw: unknown): Canonical<CanonicalPort> {
  if (typeof raw !== 'number' || !Number.isInteger(raw)) {
    return refuse(
      `a port is an integer, got ${typeof raw === 'number' ? String(raw) : typeof raw}`
    );
  }
  if (raw < 1 || raw > 65_535) return refuse('a port is between 1 and 65535');
  return ok({ kind: 'port', value: raw });
}

export interface CanonicalProtocol {
  readonly kind: 'protocol';
  readonly value: string;
}

/** A scheme or wire-protocol token, lowercased and compared exactly. */
export function canonicalProtocol(raw: unknown): Canonical<CanonicalProtocol> {
  const text = textOf(raw, 'protocol');
  if (!text.ok) return text;
  const value = text.value.toLowerCase();
  if (value.length > 32 || !/^[a-z][a-z0-9+.-]*$/.test(value)) {
    return refuse(
      'a protocol is a token: a letter, then letters, digits, +, . or -'
    );
  }
  return ok({ kind: 'protocol', value });
}

export interface CanonicalEndpoint {
  readonly kind: 'endpoint';
  readonly value: string;
  readonly scheme: string | null;
  readonly host: CanonicalHost;
  readonly port: number | null;
}

/**
 * `host[:port]`, optionally scheme-qualified (`postgres://db.internal:5432`).
 * The host and port rules apply, composed; a path is refused — an endpoint
 * names where to connect, not what to ask for.
 */
export function canonicalEndpoint(
  raw: unknown,
  options: UrlOptions = { allowedSchemes: null }
): Canonical<CanonicalEndpoint> {
  const text = textOf(raw, 'endpoint');
  if (!text.ok) return text;
  let rest = text.value;

  let scheme: string | null = null;
  const qualified = /^([^:/]+):\/\//.exec(rest);
  if (qualified) {
    const protocol = canonicalProtocol(qualified[1]);
    if (!protocol.ok) return refuse(`scheme: ${protocol.reason}`);
    scheme = protocol.value.value;
    if (
      options.allowedSchemes !== null &&
      !options.allowedSchemes.includes(scheme)
    ) {
      return refuse(
        `scheme "${scheme}" is outside this persona's protocol set (${options.allowedSchemes.join(', ') || 'none'})`
      );
    }
    rest = rest.slice(qualified[0].length);
  }

  let hostPart = rest;
  let portPart: string | null = null;
  if (rest.startsWith('[')) {
    const close = rest.indexOf(']');
    if (close < 0) return refuse('an unterminated IPv6 literal');
    hostPart = rest.slice(0, close + 1);
    const after = rest.slice(close + 1);
    if (after !== '') {
      if (!after.startsWith(':')) return refuse('an endpoint carries no path');
      portPart = after.slice(1);
    }
  } else {
    const colons = rest.split(':').length - 1;
    if (colons === 1) {
      [hostPart, portPart] = rest.split(':') as [string, string];
    } else if (colons > 1) {
      return refuse('an IPv6 endpoint is written [address]:port');
    }
  }

  const host = canonicalHost(hostPart);
  if (!host.ok) return refuse(`host: ${host.reason}`);

  let port: number | null = null;
  if (portPart !== null) {
    if (!/^\d{1,5}$/.test(portPart)) return refuse('the port is not a number');
    const parsed = canonicalPort(Number(portPart));
    if (!parsed.ok) return parsed;
    port = parsed.value.value;
  }

  const value = `${scheme !== null ? `${scheme}://` : ''}${serializeHost(host.value)}${port !== null ? `:${port}` : ''}`;
  return ok({ kind: 'endpoint', value, scheme, host: host.value, port });
}

// ═══════════════════════════════════════════════════════════════════════════════
//                              RESOURCE AND TOPIC
// ═══════════════════════════════════════════════════════════════════════════════

/** Longest opaque identifier: PCL does not know the namespace, so it bounds it. */
export const MAX_RESOURCE_ID_CHARS = 1_024;

export interface CanonicalResource {
  readonly kind: 'resource';
  readonly value: string;
}

/**
 * An opaque identifier in a host-defined namespace (`Resource<K>`). PCL does
 * not know the namespace's syntax, so it does no more than NFC and a length
 * bound — and the universal refusals every text value gets.
 */
export function canonicalResource(raw: unknown): Canonical<CanonicalResource> {
  const text = textOf(raw, 'resource identifier');
  if (!text.ok) return text;
  if (text.value.length > MAX_RESOURCE_ID_CHARS) {
    return refuse(`longer than ${MAX_RESOURCE_ID_CHARS} characters`);
  }
  return ok({ kind: 'resource', value: text.value });
}

export interface CanonicalTopic {
  readonly kind: 'topic';
  readonly value: string;
}

/**
 * A subject label from the vocabulary declared in the same block. An unknown
 * label is a refusal, never a new topic.
 */
export function canonicalTopic(
  raw: unknown,
  vocabulary: readonly string[]
): Canonical<CanonicalTopic> {
  const text = textOf(raw, 'topic');
  if (!text.ok) return text;
  if (!vocabulary.includes(text.value)) {
    return refuse(
      `"${text.value}" is not in the declared vocabulary (${vocabulary.join(', ')})`
    );
  }
  return ok({ kind: 'topic', value: text.value });
}
