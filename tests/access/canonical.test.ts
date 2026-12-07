/**
 * ADR-015 D3 — canonicalisation is the control.
 *
 * Table-driven, one row per rejection and per normalisation the ADR names,
 * then two properties: idempotence (a non-idempotent canonicaliser is a
 * bypass — the second pass would see a different value than the decision
 * did) and a differential against `node:path` where Node's semantics are the
 * reference, with every disagreement an intentional, documented rejection.
 *
 * Both platform modes run on every OS: the platform is a declared fact of the
 * file, never `process.platform`.
 */

import { posix, win32 } from 'node:path';
import {
  canonicalEndpoint,
  canonicalHost,
  canonicalPath,
  canonicalPort,
  canonicalProtocol,
  canonicalResource,
  canonicalTopic,
  canonicalUrl,
  formatIp,
  parseIpv6,
} from '../../src/access/canonical';
import { MAX_RESOURCE_CHARS } from '../../src/access/vocabulary';

const B = '\\';
const POSIX = { platform: 'posix', pathCase: 'sensitive' } as const;
const WINDOWS = { platform: 'windows', pathCase: 'sensitive' } as const;
const WINDOWS_CI = { platform: 'windows', pathCase: 'insensitive' } as const;

function value<T extends { ok: boolean }>(result: T): string {
  if (!result.ok) {
    throw new Error(
      `expected a canonical value, got: ${(result as unknown as { reason: string }).reason}`
    );
  }
  return (result as unknown as { value: { value: string } }).value.value;
}

function reason(result: { ok: boolean }): string {
  if (result.ok) throw new Error('expected a refusal, got a canonical value');
  return (result as unknown as { reason: string }).reason;
}

// ═══════════════════════════════════════════════════════════════════════════════
//                                    PATH
// ═══════════════════════════════════════════════════════════════════════════════

describe('canonicalPath — posix', () => {
  it.each([
    ['/srv/project/../../etc/shadow', '/etc/shadow'],
    ['/srv/project/../project/x', '/srv/project/x'],
    ['/srv//project///x', '/srv/project/x'],
    ['/srv/./project/./x/.', '/srv/project/x'],
    ['/srv/project/', '/srv/project'],
    ['/srv/project/x/..', '/srv/project'],
    ['/', '/'],
    ['/a/b/../../', '/'],
    // `..` mid-segment is a name, not a traversal.
    ['/srv/a..b', '/srv/a..b'],
    ['/srv/..a', '/srv/..a'],
    ['/srv/...', '/srv/...'],
    // A backslash is a file-name character on posix.
    [`/srv/a${B}..${B}b`, `/srv/a${B}..${B}b`],
    // Percent-encoding is not decoded in a path: `%2e%2e` is a literal name.
    ['/srv/%2e%2e/x', '/srv/%2e%2e/x'],
  ])('%s → %s', (raw, expected) => {
    expect(value(canonicalPath(raw, POSIX))).toBe(expected);
  });

  it('NFC and NFD spellings of one name are one path', () => {
    const nfd = '/srv/cafe\u0301';
    const nfc = '/srv/caf\u00e9';
    expect(value(canonicalPath(nfd, POSIX))).toBe(
      value(canonicalPath(nfc, POSIX))
    );
  });

  it.each([
    ['relative', /not an absolute path/],
    ['./x', /not an absolute path/],
    ['', /empty/],
    ['/..', /escapes above its root/],
    ['/srv/../..', /escapes above its root/],
    ['/a/../../b', /escapes above its root/],
    ['/srv/\u0000x', /NUL/],
    ['/srv/a\nb', /control/],
    ['/srv/\ud800', /ill-formed/],
    ['/srv/\udc00x', /ill-formed/],
  ])('refuses %j', (raw, why) => {
    expect(reason(canonicalPath(raw, POSIX))).toMatch(why);
  });

  it('refuses a value that is not a string, and a too-long one unread', () => {
    expect(reason(canonicalPath(42, POSIX))).toMatch(/string/);
    expect(reason(canonicalPath(null, POSIX))).toMatch(/string/);
    expect(
      reason(canonicalPath(`/${'a'.repeat(MAX_RESOURCE_CHARS)}`, POSIX))
    ).toMatch(/longer than/);
  });
});

describe('canonicalPath — windows (Win32 naming rules)', () => {
  it.each([
    [`c:${B}Srv${B}x`, `C:${B}Srv${B}x`],
    ['C:/srv/x/../y', `C:${B}srv${B}y`],
    [`C:${B}srv/x${B}${B}y`, `C:${B}srv${B}x${B}y`],
    [`C:${B}`, `C:${B}`],
    [`C:${B}a${B}.${B}b${B}`, `C:${B}a${B}b`],
  ])('%s → %s', (raw, expected) => {
    expect(value(canonicalPath(raw, WINDOWS))).toBe(expected);
  });

  it.each([
    [`${B}${B}?${B}C:${B}x`, /UNC or device/],
    [`${B}${B}.${B}C:${B}x`, /UNC or device/],
    [`${B}${B}server${B}share${B}x`, /UNC or device/],
    ['//server/share', /UNC or device/],
    ['C:foo', /drive-relative/],
    ['C:', /bare drive/],
    [`${B}srv`, /no drive letter/],
    ['/srv', /no drive letter/],
    ['srv', /not an absolute path/],
    [`C:${B}..`, /escapes above/],
    // Reserved device names, with and without an extension, any case.
    ...[
      'CON',
      'con',
      'PRN',
      'AUX',
      'NUL',
      'COM1',
      'COM9',
      'LPT1',
      'lpt9',
      'COM0',
      'CON.txt',
      'nul.tar.gz',
      'CONIN$',
      'conout$',
      'COM¹',
    ].map(
      (name) =>
        [`C:${B}x${B}${name}`, /reserved Windows device name/] as [
          string,
          RegExp,
        ]
    ),
    // Trailing dot and space: the OS strips them, so two names reach one file.
    [`C:${B}secret.txt.`, /ends with a dot or a space/],
    [`C:${B}secret.txt `, /ends with a dot or a space/],
    [`C:${B}dir.${B}x`, /ends with a dot or a space/],
    // 8.3 short names.
    [`C:${B}PROGRA~1${B}x`, /8\.3 short name/],
    [`C:${B}x${B}SECRET~2.TXT`, /8\.3 short name/],
    // Alternate data streams and forbidden characters.
    [`C:${B}a.txt:stream`, /forbids/],
    [`C:${B}a${B}b?`, /forbids/],
    [`C:${B}a*`, /forbids/],
    [`C:${B}a<b`, /forbids/],
    [`C:${B}a"b`, /forbids/],
    [`C:${B}a|b`, /forbids/],
  ])('refuses %j', (raw, why) => {
    expect(reason(canonicalPath(raw, WINDOWS))).toMatch(why);
  });

  it('compares case-insensitively only when the file declares it', () => {
    const sensitive = canonicalPath(`C:${B}Secret${B}KEY.txt`, WINDOWS);
    const insensitive = canonicalPath(`C:${B}Secret${B}KEY.txt`, WINDOWS_CI);
    if (!sensitive.ok || !insensitive.ok) throw new Error('unreachable');
    expect(sensitive.value.keys).toEqual(['Secret', 'KEY.txt']);
    expect(insensitive.value.keys).toEqual(['secret', 'key.txt']);
    // The spelling handed to the handler is never folded.
    expect(insensitive.value.value).toBe(`C:${B}Secret${B}KEY.txt`);
  });

  it('a windows path read as posix is refused, not reinterpreted', () => {
    expect(reason(canonicalPath(`C:${B}x`, POSIX))).toMatch(
      /not an absolute path/
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                               HOST AND IP
// ═══════════════════════════════════════════════════════════════════════════════

describe('canonicalHost', () => {
  it.each([
    // Every notation of loopback reaches one canonical address.
    ['2130706433', '127.0.0.1'],
    ['0x7f.1', '127.0.0.1'],
    ['0x7f000001', '127.0.0.1'],
    ['127.1', '127.0.0.1'],
    ['0177.0.0.1', '127.0.0.1'],
    ['127.0.0.1.', '127.0.0.1'],
    ['::ffff:127.0.0.1', '127.0.0.1'],
    ['[::ffff:7f00:1]', '127.0.0.1'],
    ['::1', '::1'],
    ['[::1]', '::1'],
    ['[0:0:0:0:0:0:0:1]', '::1'],
    ['0.0.0.0', '0.0.0.0'],
    ['::', '::'],
    // Names.
    ['ACME.com', 'acme.com'],
    ['acme.com.', 'acme.com'],
    ['bücher.de', 'xn--bcher-kva.de'],
    ['xn--bcher-kva.de', 'xn--bcher-kva.de'],
    ['acme.com.evil.net', 'acme.com.evil.net'],
    ['localhost', 'localhost'],
  ])('%s → %s', (raw, expected) => {
    expect(value(canonicalHost(raw))).toBe(expected);
  });

  it('a homoglyph is a different host, never the one it imitates', () => {
    // Cyrillic "а" (U+0430) in place of Latin "a".
    const spoof = value(canonicalHost('\u0430cme.com'));
    expect(spoof).not.toBe('acme.com');
    expect(spoof.startsWith('xn--')).toBe(true);
  });

  it.each([
    [`evil.net${B}@acme.com`, /carries no/],
    ['user@acme.com', /carries no/],
    ['acme.com/x', /carries no/],
    ['acme.com:443', /not a valid host/],
    ['fe80::1%eth0', /carries no/],
    ['acme.com#x', /carries no/],
    ['1.2.3.4.5', /not a valid host/],
    ['999.1.1.1', /not a valid host/],
    ['a..b', /label is empty/],
    ['.acme.com', /label is empty/],
    [`${'a'.repeat(64)}.com`, /longer than 63/],
    ['acme com', /carries no/],
    ['', /empty/],
  ])('refuses %j', (raw, why) => {
    expect(reason(canonicalHost(raw))).toMatch(why);
  });

  it('formats IPv6 per RFC 5952 and round-trips it', () => {
    for (const text of [
      '2001:db8::1',
      'fe80::',
      '::',
      '1:0:0:1:0:0:0:1',
      '2001:db8:0:0:1:0:0:1',
    ]) {
      const parsed = parseIpv6(text)!;
      expect(parseIpv6(formatIp(parsed))).toEqual(parsed);
    }
    expect(formatIp(parseIpv6('2001:db8:0:0:1:0:0:1')!)).toBe(
      '2001:db8::1:0:0:1'
    );
    expect(formatIp(parseIpv6('1:0:0:1:0:0:0:1')!)).toBe('1:0:0:1::1');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                                    URL
// ═══════════════════════════════════════════════════════════════════════════════

describe('canonicalUrl', () => {
  it.each([
    ['http://2130706433/x', 'http://127.0.0.1/x'],
    ['http://0x7f.1/', 'http://127.0.0.1/'],
    ['https://ACME.com:443/a/./b/../c?q=1#frag', 'https://acme.com/a/c?q=1'],
    ['https://acme.com./x/', 'https://acme.com/x/'],
    ['https://acme.com:8443/', 'https://acme.com:8443/'],
    ['https://[::ffff:127.0.0.1]:8443/', 'https://127.0.0.1:8443/'],
    ['https://bücher.de/', 'https://xn--bcher-kva.de/'],
    // Dot segments, encoded or not, resolve before anything is compared.
    ['https://acme.com/v1/%2e%2e/admin', 'https://acme.com/admin'],
    ['https://acme.com/v1/.%2E/admin', 'https://acme.com/admin'],
    // Decoded **exactly once**: `%252e%252e` is the literal name "%2e%2e".
    ['https://acme.com/%252e%252e/x', 'https://acme.com/%252e%252e/x'],
    // Re-encoded the one canonical way, upper-case hex.
    ['https://acme.com/caf%c3%a9', 'https://acme.com/caf%C3%A9'],
    ['https://acme.com/café', 'https://acme.com/caf%C3%A9'],
    ['https://acme.com/a%41b', 'https://acme.com/aAb'],
    ['postgres://DB.Internal:5432/db', 'postgres://db.internal:5432/db'],
  ])('%s → %s', (raw, expected) => {
    expect(value(canonicalUrl(raw))).toBe(expected);
  });

  it('keeps parsed parts so a predicate never re-parses the string', () => {
    const url = canonicalUrl('https://Api.ACME.com/v1/Reports%20Q3?x=1');
    if (!url.ok) throw new Error('unreachable');
    expect(url.value.scheme).toBe('https');
    expect(url.value.host.value).toBe('api.acme.com');
    expect(url.value.port).toBe(443);
    expect(url.value.segments).toEqual(['v1', 'Reports Q3']);
    expect(url.value.query).toBe('?x=1');
  });

  it.each([
    ['https://user:pw@acme.com/', /userinfo/],
    ['https://user@acme.com/', /userinfo/],
    [`https://evil.net${B}@acme.com`, /backslash/],
    [`https://acme.com${B}x`, /backslash/],
    ['https://acme.com/a b', /space/],
    ['/relative', /not an absolute URL/],
    ['acme.com/x', /not an absolute URL/],
    ['mailto:a@b.c', /no host/],
    ['https://acme.com/a%2Fb', /encodes a separator/],
    ['https://acme.com/a%5Cb', /encodes a separator/],
    ['https://acme.com/a%', /malformed percent-encoding/],
    ['https://acme.com/%00', /control/],
    ['https://acme.com/%ED%A0%80', /malformed percent-encoding/],
    ['https://a..b/', /host/],
  ])('refuses %j', (raw, why) => {
    expect(reason(canonicalUrl(raw))).toMatch(why);
  });

  it('refuses a scheme outside the declared protocol set', () => {
    expect(
      reason(canonicalUrl('ftp://acme.com/', { allowedSchemes: ['https'] }))
    ).toMatch(/outside this persona's protocol set/);
    expect(
      value(canonicalUrl('https://acme.com/', { allowedSchemes: ['https'] }))
    ).toBe('https://acme.com/');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                   PORT, PROTOCOL, ENDPOINT, RESOURCE, TOPIC
// ═══════════════════════════════════════════════════════════════════════════════

describe('the other resource types', () => {
  it('port: an integer 1..65535, never coerced', () => {
    expect(canonicalPort(443)).toEqual({
      ok: true,
      value: { kind: 'port', value: 443 },
    });
    for (const bad of ['443', 0, 65_536, 1.5, -1, null, NaN]) {
      expect(canonicalPort(bad).ok).toBe(false);
    }
  });

  it('protocol: a token, lowercased, compared exactly', () => {
    expect(value(canonicalProtocol('HTTPS'))).toBe('https');
    expect(value(canonicalProtocol('git+ssh'))).toBe('git+ssh');
    for (const bad of ['', '1http', 'ht tp', 'http:', 'a'.repeat(33)]) {
      expect(canonicalProtocol(bad).ok).toBe(false);
    }
  });

  it.each([
    ['db.internal:5432', 'db.internal:5432'],
    ['DB.Internal', 'db.internal'],
    ['postgres://db.internal:5432', 'postgres://db.internal:5432'],
    ['[::1]:80', '[::1]:80'],
    ['2130706433:22', '127.0.0.1:22'],
  ])('endpoint %s → %s', (raw, expected) => {
    expect(value(canonicalEndpoint(raw))).toBe(expected);
  });

  it.each([
    '::1:80',
    'a.com:99999',
    'a.com:0',
    'a.com/x',
    'a.com:x',
    '[::1',
    'user@a.com:1',
  ])('endpoint refuses %j', (raw) => {
    expect(canonicalEndpoint(raw).ok).toBe(false);
  });

  it('resource: NFC and a length bound only', () => {
    expect(value(canonicalResource('PROJ-1'))).toBe('PROJ-1');
    expect(value(canonicalResource('cafe\u0301'))).toBe('caf\u00e9');
    expect(canonicalResource('x'.repeat(1_025)).ok).toBe(false);
    expect(canonicalResource('a\u0000').ok).toBe(false);
  });

  it('topic: a label from the declared vocabulary, never a new one', () => {
    expect(value(canonicalTopic('billing', ['billing', 'security']))).toBe(
      'billing'
    );
    expect(reason(canonicalTopic('weather', ['billing']))).toMatch(
      /not in the declared vocabulary/
    );
    expect(canonicalTopic('Billing', ['billing']).ok).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                          IDEMPOTENCE — FUZZED
// ═══════════════════════════════════════════════════════════════════════════════

/** mulberry32: a seeded generator, so a failure replays exactly. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const PATH_PIECES = [
  'a',
  'B',
  '..',
  '.',
  '',
  'x y',
  'caf\u00e9',
  'cafe\u0301',
  '%2e%2e',
  'é',
  'ß',
  'İ',
  '~',
  'a.b',
  'CON',
  'x~1',
];
const HOST_PIECES = [
  'acme',
  'ACME',
  'com',
  'xn--bcher-kva',
  'bücher',
  '127',
  '0x7f',
  '1',
  '0',
  '255',
  'localhost',
  'a-b',
];

function fuzzPath(
  random: () => number,
  separator: string,
  root: string
): string {
  const length = 1 + Math.floor(random() * 7);
  const parts: string[] = [];
  for (let i = 0; i < length; i++) {
    parts.push(PATH_PIECES[Math.floor(random() * PATH_PIECES.length)]!);
  }
  return root + parts.join(random() < 0.2 ? separator + separator : separator);
}

function fuzzHost(random: () => number): string {
  const length = 1 + Math.floor(random() * 4);
  const parts: string[] = [];
  for (let i = 0; i < length; i++) {
    parts.push(HOST_PIECES[Math.floor(random() * HOST_PIECES.length)]!);
  }
  return parts.join('.') + (random() < 0.2 ? '.' : '');
}

describe('canon(canon(x)) === canon(x) — a non-idempotent canonicaliser is a bypass', () => {
  const random = generator(0x15_0d3);
  const ROUNDS = 2_000;

  it('path, both platforms, both case rules', () => {
    let checked = 0;
    for (let i = 0; i < ROUNDS; i++) {
      for (const options of [POSIX, WINDOWS, WINDOWS_CI] as const) {
        const raw =
          options.platform === 'posix'
            ? fuzzPath(random, '/', '/')
            : fuzzPath(
                random,
                random() < 0.5 ? B : '/',
                random() < 0.5 ? 'c:\\' : 'D:/'
              );
        const once = canonicalPath(raw, options);
        if (!once.ok) continue;
        const twice = canonicalPath(once.value.value, options);
        expect(twice.ok, `second pass refused ${once.value.value}`).toBe(true);
        if (twice.ok) {
          expect(twice.value.value).toBe(once.value.value);
          expect(twice.value.keys).toEqual(once.value.keys);
        }
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(ROUNDS);
  });

  it('host and URL', () => {
    let checked = 0;
    for (let i = 0; i < ROUNDS; i++) {
      const host = fuzzHost(random);
      const once = canonicalHost(host);
      if (once.ok) {
        expect(value(canonicalHost(once.value.value))).toBe(once.value.value);
        checked++;
      }
      const url = `https://${host}${random() < 0.5 ? ':8443' : ''}${fuzzPath(random, '/', '/')}${random() < 0.3 ? '?q=%41' : ''}`;
      const first = canonicalUrl(url);
      if (first.ok) {
        expect(value(canonicalUrl(first.value.value))).toBe(first.value.value);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(ROUNDS / 2);
  });

  it('endpoint', () => {
    for (let i = 0; i < ROUNDS; i++) {
      const raw = `${random() < 0.3 ? 'tcp://' : ''}${fuzzHost(random)}${random() < 0.5 ? `:${1 + Math.floor(random() * 65_535)}` : ''}`;
      const once = canonicalEndpoint(raw);
      if (!once.ok) continue;
      expect(value(canonicalEndpoint(once.value.value))).toBe(once.value.value);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                     DIFFERENTIAL — node:path IS THE REFERENCE
// ═══════════════════════════════════════════════════════════════════════════════

describe('differential: lexical resolution agrees with node:path', () => {
  const random = generator(0xd1ff);

  it('posix: posix.resolve agrees wherever no documented rejection applies', () => {
    let compared = 0;
    for (let i = 0; i < 3_000; i++) {
      const raw = fuzzPath(random, '/', '/');
      const ours = canonicalPath(raw, POSIX);
      // Node clamps `..` at the root; this module refuses it (D3: "reject any
      // path that escapes above its root"). The one intentional disagreement.
      const escapes = (() => {
        let depth = 0;
        for (const part of raw.split('/')) {
          if (part === '..') depth--;
          else if (part !== '' && part !== '.') depth++;
          if (depth < 0) return true;
        }
        return false;
      })();
      if (escapes) {
        expect(ours.ok).toBe(false);
        continue;
      }
      expect(ours.ok).toBe(true);
      if (ours.ok) {
        expect(ours.value.value.normalize('NFC')).toBe(
          posix.resolve(raw).normalize('NFC')
        );
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(1_000);
  });

  it('windows: win32.resolve agrees on every path this module accepts', () => {
    let compared = 0;
    for (let i = 0; i < 3_000; i++) {
      const raw = fuzzPath(random, random() < 0.5 ? B : '/', 'C:\\');
      const ours = canonicalPath(raw, WINDOWS);
      if (!ours.ok) {
        // Every refusal is one of the documented ones.
        expect(ours.reason).toMatch(
          /escapes above|reserved Windows device|8\.3 short name|ends with a dot or a space|forbids/
        );
        continue;
      }
      expect(ours.value.value).toBe(win32.resolve(raw).normalize('NFC'));
      compared++;
    }
    expect(compared).toBeGreaterThan(500);
  });
});
