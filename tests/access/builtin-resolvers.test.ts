/**
 * ADR-015 A17 — the two resolvers PCL ships, against real cases.
 *
 * `fs.realpath-inside-root` runs on a real temporary directory with a real
 * directory link (a junction on Windows, which needs no privilege): a link out
 * of the root, `..` resolved lexically into it, a target not created yet, a
 * dangling link, a missing root. `net.resolves-public` runs every address
 * class through the classifier, the real system resolver on `localhost`, and
 * an injected multi-address answer mixing public and private records.
 */

import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { canonicalHost, canonicalPath } from '../../src/access/canonical';
import type { ResolverRequest } from '../../src/access/resolver-registry';
import {
  builtinResolvers,
  createFsRealpathInsideRoot,
  createNetResolvesPublic,
  isPublicAddress,
  resolveThroughNearestAncestor,
  segmentsInside,
} from '../../src/access/resolvers';
import { BUILTIN_RESOLVER_IDS } from '../../src/access/vocabulary';
import {
  removeTemporaryDirectories,
  temporaryDirectory,
} from '../capabilities/project-fixture';

afterAll(() => removeTemporaryDirectories());

const PLATFORM = process.platform === 'win32' ? 'windows' : 'posix';

function canonical(path: string): string {
  const result = canonicalPath(path, {
    platform: PLATFORM,
    pathCase: 'sensitive',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.value.value;
}

function request(
  kind: ResolverRequest['kind'],
  value: string,
  rule: Partial<ResolverRequest['rule']> = {}
): ResolverRequest {
  return {
    persona: 'P',
    kind,
    namespace: null,
    value,
    mode: kind === 'path' ? 'write' : null,
    rule: { name: 'r', effect: 'allow', clauses: [], ...rule },
    signal: new AbortController().signal,
  };
}

/** A real tree: root/{inside.txt, sub/}, outside/{secret.txt}, root/escape → outside. */
function tree() {
  const base = realpathSync(temporaryDirectory('pcl-fs-resolver-'));
  const root = join(base, 'root');
  const outside = join(base, 'outside');
  mkdirSync(join(root, 'sub'), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(root, 'inside.txt'), 'x');
  writeFileSync(join(outside, 'secret.txt'), 'x');
  symlinkSync(outside, join(root, 'escape'), 'junction');
  return { base, root, outside };
}

describe('fs.realpath-inside-root', () => {
  const resolver = createFsRealpathInsideRoot();
  const allowUnder = (root: string) => ({
    clauses: [{ op: 'under' as const, value: root }],
  });

  it('confirms a real file under the root, and a file not created yet', async () => {
    const { root } = tree();
    for (const target of [
      join(root, 'inside.txt'),
      join(root, 'sub', 'new-report.txt'),
      join(root, 'new', 'deeper', 'x.txt'),
    ]) {
      const verdict = await resolver.resolve(
        request('path', canonical(target), allowUnder(root))
      );
      expect(verdict.verdict, target).toBe('allow');
    }
  });

  it('refuses a path that escapes through a link, existing or not yet created', async () => {
    const { root } = tree();
    for (const target of [
      join(root, 'escape', 'secret.txt'),
      join(root, 'escape', 'planted.txt'),
    ]) {
      const verdict = await resolver.resolve(
        request('path', canonical(target), allowUnder(root))
      );
      expect(verdict.verdict, target).toBe('deny');
    }
  });

  it('refuses `..` that the lexical step resolves onto the link', async () => {
    const { root } = tree();
    // `root/sub/../escape/secret.txt` is canonicalised to `root/escape/secret.txt`
    // before any rule — lexically inside — and the resolver sees through the link.
    const value = canonical(
      `${root}${sep}sub${sep}..${sep}escape${sep}secret.txt`
    );
    expect(value).toBe(join(root, 'escape', 'secret.txt'));
    expect(
      (await resolver.resolve(request('path', value, allowUnder(root)))).verdict
    ).toBe('deny');
  });

  it('refuses a dangling link: writing through it would create its target elsewhere', async () => {
    const { base, root } = tree();
    symlinkSync(join(base, 'not-there'), join(root, 'dangling'), 'junction');
    await expect(
      resolveThroughNearestAncestor(join(root, 'dangling', 'x.txt'))
    ).rejects.toThrow(/dangling symbolic link/);
    await expect(
      resolver.resolve(
        request(
          'path',
          canonical(join(root, 'dangling', 'x.txt')),
          allowUnder(root)
        )
      )
    ).rejects.toThrow();
  });

  it('answers a deny rule by whether it applies once resolved', async () => {
    const { root, outside } = tree();
    const denyUnderOutside = {
      effect: 'deny' as const,
      clauses: [{ op: 'under' as const, value: outside }],
    };
    // Lexically under root, really under outside: the deny applies.
    expect(
      (
        await resolver.resolve(
          request(
            'path',
            canonical(join(root, 'escape', 'secret.txt')),
            denyUnderOutside
          )
        )
      ).verdict
    ).toBe('deny');
    expect(
      (
        await resolver.resolve(
          request('path', canonical(join(root, 'inside.txt')), denyUnderOutside)
        )
      ).verdict
    ).toBe('allow');
  });

  it('refuses (throws) on a root that does not exist, and on a rule with no root', async () => {
    const { base, root } = tree();
    await expect(
      resolver.resolve(
        request(
          'path',
          canonical(join(root, 'inside.txt')),
          allowUnder(join(base, 'nope'))
        )
      )
    ).rejects.toThrow();
    await expect(
      resolver.resolve(request('path', canonical(join(root, 'inside.txt'))))
    ).rejects.toThrow(/under/);
    await expect(
      resolver.resolve(request('url', 'https://a.com/'))
    ).rejects.toThrow(/path rules only/);
  });

  it('compares segment by segment, case-exactly — never a string prefix', () => {
    expect(
      segmentsInside(`${sep}srv${sep}proj`, `${sep}srv${sep}project${sep}x`)
    ).toBe(false);
    expect(
      segmentsInside(`${sep}srv${sep}proj`, `${sep}srv${sep}proj${sep}x`)
    ).toBe(true);
    expect(
      segmentsInside(`${sep}srv${sep}Proj`, `${sep}srv${sep}proj${sep}x`)
    ).toBe(false);
    expect(segmentsInside(`${sep}srv`, `${sep}srv`)).toBe(true);
  });

  it('carries no path in its evidence', async () => {
    const { root } = tree();
    const verdict = await resolver.resolve(
      request('path', canonical(join(root, 'inside.txt')), allowUnder(root))
    );
    expect(JSON.stringify(verdict.evidence)).not.toContain(root);
  });
});

describe('net.resolves-public — the address classes', () => {
  const ip = (text: string) => {
    const parsed = canonicalHost(text);
    if (!parsed.ok || parsed.value.ip === null) throw new Error(text);
    return parsed.value.ip;
  };

  it.each([
    // public
    ['8.8.8.8', true],
    ['1.1.1.1', true],
    ['2001:4860:4860::8888', true],
    ['2606:4700::1111', true],
    // IPv4 non-public, boundaries included
    ['0.0.0.0', false],
    ['10.255.255.255', false],
    ['100.64.0.1', false],
    ['127.0.0.1', false],
    ['169.254.1.1', false],
    ['172.31.255.255', false],
    ['172.32.0.0', true],
    ['192.0.2.1', false],
    ['192.168.1.1', false],
    ['198.18.0.1', false],
    ['203.0.113.9', false],
    ['224.0.0.1', false],
    ['239.255.255.255', false],
    ['240.0.0.1', false],
    ['255.255.255.255', false],
    // IPv6 non-public
    ['::', false],
    ['::1', false],
    ['fc00::1', false],
    ['fd12:3456::1', false],
    ['fe80::1', false],
    ['fec0::1', false],
    ['ff02::1', false],
    ['2001:db8::1', false],
    ['100::1', false],
    // IPv4 embedded in IPv6 is judged by the IPv4
    ['::ffff:10.0.0.1', false],
    ['::ffff:8.8.8.8', true],
    ['64:ff9b::10.0.0.1', false],
    ['64:ff9b::8.8.8.8', true],
    ['2002:0a00:0001::1', false],
    ['::10.0.0.1', false],
    // Local-use NAT64 (RFC 8215, ADR-066 N17): judged by its own range,
    // never by an IPv4 read at bytes 12-15 — where a /48 does not put it.
    ['64:ff9b:1::808:808', false],
    ['64:ff9b:1:abcd::8.8.8.8', false],
    ['64:ff9b:1:ffff:ffff:ffff:ffff:ffff', false],
  ])('%s → public: %s', (text, expected) => {
    expect(isPublicAddress(ip(text))).toBe(expected);
  });
});

describe('net.resolves-public — every address, not the first', () => {
  const answering = (...addresses: string[]) => {
    const calls: string[] = [];
    const resolver = createNetResolvesPublic(async (host) => {
      calls.push(host);
      return addresses.map((address) => ({ address }));
    });
    return { resolver, calls };
  };

  it('refuses a mixed record set: one public and one private address', async () => {
    const { resolver } = answering('93.184.216.34', '10.0.0.5');
    const verdict = await resolver.resolve(
      request('url', 'https://mixed.example/')
    );
    expect(verdict.verdict).toBe('deny');
    expect(verdict.evidence).toEqual({ addresses: 2, public: 1 });
  });

  it('refuses a private IPv6 and a mapped private IPv4 among public ones', async () => {
    expect(
      (
        await answering('2606:4700::1111', 'fd00::5').resolver.resolve(
          request('host', 'v6.example')
        )
      ).verdict
    ).toBe('deny');
    expect(
      (
        await answering('8.8.8.8', '::ffff:127.0.0.1').resolver.resolve(
          request('endpoint', 'mapped.example:443')
        )
      ).verdict
    ).toBe('deny');
  });

  it('confirms when every address is public', async () => {
    const { resolver } = answering(
      '93.184.216.34',
      '2606:2800:220:1:248:1893:25c8:1946'
    );
    expect(
      (await resolver.resolve(request('url', 'https://public.example/')))
        .verdict
    ).toBe('allow');
  });

  it('decides an IP literal without a lookup', async () => {
    const { resolver, calls } = answering('8.8.8.8');
    expect(
      (await resolver.resolve(request('url', 'https://127.0.0.1/'))).verdict
    ).toBe('deny');
    expect(calls).toEqual([]);
  });

  it('refuses (throws) on no answer, an unparsable answer, a failed lookup', async () => {
    await expect(
      answering().resolver.resolve(request('host', 'empty.example'))
    ).rejects.toThrow(/no address/);
    await expect(
      answering('not-an-ip').resolver.resolve(request('host', 'odd.example'))
    ).rejects.toThrow(/does not parse/);
    const failing = createNetResolvesPublic(async () => {
      throw Object.assign(new Error('getaddrinfo ENOTFOUND'), {
        code: 'ENOTFOUND',
      });
    });
    await expect(
      failing.resolve(request('host', 'nx.example'))
    ).rejects.toThrow();
    await expect(
      answering('8.8.8.8').resolver.resolve(request('path', '/x'))
    ).rejects.toThrow(/url, host and endpoint/);
  });

  it('the system resolver: localhost resolves to loopback, and is refused', async () => {
    const verdict = await createNetResolvesPublic().resolve(
      request('url', 'http://localhost/')
    );
    expect(verdict.verdict).toBe('deny');
  });
});

describe('the shipped set', () => {
  it('is exactly the ids the vocabulary declares', () => {
    expect(
      builtinResolvers()
        .map((r) => r.id)
        .sort()
    ).toEqual([...BUILTIN_RESOLVER_IDS]);
  });
});
