/**
 * ADR-015 D4, D8 — the closed predicate vocabulary, and containment.
 *
 * `under` being segment-aware is the single likeliest silent bug in the whole
 * feature (PLAN-015 phase 2), so it is asserted first and on every kind that
 * has segments.
 */

import {
  canonicalEndpoint,
  canonicalHost,
  canonicalPath,
  canonicalUrl,
  type PathOptions,
} from '../../src/access/canonical';
import type { AccessClause, AccessKindPolicy } from '../../src/access/policy';
import {
  PRIVATE_NETWORKS,
  clauseContains,
  compileClause,
  compileGlob,
  evaluateClause,
  globMatch,
  parseCidr,
  ruleContains,
  type CanonicalValue,
  type CompiledClause,
  type CompiledRule,
} from '../../src/access/predicate';
import type { ResourceKind } from '../../src/access/vocabulary';

const B = '\\';

function block(
  kind: ResourceKind,
  overrides: Partial<AccessKindPolicy> = {}
): AccessKindPolicy {
  return {
    kind,
    namespace: kind === 'resource' ? 'ticket' : null,
    platform: kind === 'path' ? 'posix' : null,
    pathCase: 'sensitive',
    vocabulary: kind === 'topic' ? ['billing', 'security', 'sales'] : null,
    rules: [],
    from: null,
    ...overrides,
  };
}

function clause(
  kindBlock: AccessKindPolicy,
  written: AccessClause
): CompiledClause {
  const compiled = compileClause(kindBlock, written);
  if (!compiled.ok) throw new Error(compiled.refusal.message);
  return compiled.clause;
}

function path(
  raw: string,
  options: PathOptions = { platform: 'posix', pathCase: 'sensitive' }
): CanonicalValue {
  const result = canonicalPath(raw, options);
  if (!result.ok) throw new Error(result.reason);
  return result.value;
}

function url(raw: string): CanonicalValue {
  const result = canonicalUrl(raw);
  if (!result.ok) throw new Error(result.reason);
  return result.value;
}

function host(raw: string): CanonicalValue {
  const result = canonicalHost(raw);
  if (!result.ok) throw new Error(result.reason);
  return result.value;
}

const POSIX_PATH = block('path');

describe('under is segment-aware — never a string prefix', () => {
  const under = clause(POSIX_PATH, { op: 'under', value: '/srv/proj' });

  it.each([
    ['/srv/proj', 'match'],
    ['/srv/proj/x', 'match'],
    ['/srv/proj/a/b/c', 'match'],
    ['/srv/project', 'no-match'],
    ['/srv/proj-old/x', 'no-match'],
    ['/srv/projx', 'no-match'],
    ['/srv', 'no-match'],
    ['/srv/proj/../project', 'no-match'],
  ])('under "/srv/proj" on %s → %s', (raw, expected) => {
    expect(evaluateClause(under, path(raw))).toBe(expected);
  });

  it('on a url path too', () => {
    const urlUnder = clause(block('url'), { op: 'under', value: '/v1' });
    expect(evaluateClause(urlUnder, url('https://a.com/v1/x'))).toBe('match');
    expect(evaluateClause(urlUnder, url('https://a.com/v1'))).toBe('match');
    expect(evaluateClause(urlUnder, url('https://a.com/v10/x'))).toBe(
      'no-match'
    );
    expect(evaluateClause(urlUnder, url('https://a.com/v1/../admin'))).toBe(
      'no-match'
    );
  });

  it('on windows, under the same drive only, and case per the declared rule', () => {
    const windows = block('path', { platform: 'windows' });
    const insensitive = block('path', {
      platform: 'windows',
      pathCase: 'insensitive',
    });
    const sensitiveUnder = clause(windows, {
      op: 'under',
      value: `C:${B}Data`,
    });
    const foldedUnder = clause(insensitive, {
      op: 'under',
      value: `C:${B}Data`,
    });

    const opts = { platform: 'windows', pathCase: 'sensitive' } as const;
    const folded = { platform: 'windows', pathCase: 'insensitive' } as const;
    expect(evaluateClause(sensitiveUnder, path(`C:${B}Data${B}x`, opts))).toBe(
      'match'
    );
    expect(evaluateClause(sensitiveUnder, path(`C:${B}DATA${B}x`, opts))).toBe(
      'no-match'
    );
    expect(evaluateClause(sensitiveUnder, path(`D:${B}Data${B}x`, opts))).toBe(
      'no-match'
    );
    expect(evaluateClause(foldedUnder, path(`C:${B}DATA${B}x`, folded))).toBe(
      'match'
    );
  });
});

describe('glob — one syntax', () => {
  const g = (pattern: string, value: string) =>
    globMatch(compileGlob(pattern, '/'), value);

  it.each([
    ['/srv/*.md', '/srv/a.md', 'match'],
    ['/srv/*.md', '/srv/x/a.md', 'no-match'],
    ['/srv/**.md', '/srv/x/y/a.md', 'match'],
    ['/srv/**/*.md', '/srv/x/a.md', 'match'],
    ['/srv/?.md', '/srv/a.md', 'match'],
    ['/srv/?.md', '/srv/ab.md', 'no-match'],
    ['/srv/?', '/srv//', 'no-match'],
    ['/srv/[a].md', '/srv/[a].md', 'match'],
    ['/srv/[a].md', '/srv/a.md', 'no-match'],
    ['/srv/{a,b}.md', '/srv/a.md', 'no-match'],
    ['/srv/{a,b}.md', '/srv/{a,b}.md', 'match'],
    ['/srv/*', '/srv/', 'match'],
  ])('%s on %s → %s', (pattern, value, expected) => {
    expect(g(pattern, value)).toBe(expected);
  });

  it('exhausts its budget rather than hang, and that is never a match', () => {
    const outcome = globMatch(
      compileGlob(`/${'*a'.repeat(60)}`, '/'),
      `/${'a'.repeat(4_000)}`,
      10_000
    );
    expect(outcome).toBe('budget-exhausted');
  });
});

describe('cidr, private_networks, range, host, scheme, one_of', () => {
  it('cidr boundaries: first and last address in, the one just outside out', () => {
    const net = clause(block('host'), { op: 'cidr', value: '10.0.0.0/8' });
    expect(evaluateClause(net, host('10.0.0.0'))).toBe('match');
    expect(evaluateClause(net, host('10.255.255.255'))).toBe('match');
    expect(evaluateClause(net, host('9.255.255.255'))).toBe('no-match');
    expect(evaluateClause(net, host('11.0.0.0'))).toBe('no-match');
    expect(evaluateClause(net, host('example.com'))).toBe('no-match');
  });

  it('refuses a CIDR with host bits set or an impossible prefix', () => {
    expect(parseCidr('10.0.0.1/8')).toBeNull();
    expect(parseCidr('10.0.0.0/33')).toBeNull();
    expect(parseCidr('fc00::/7')).not.toBeNull();
    expect(parseCidr('not/8')).toBeNull();
  });

  it.each([
    // Loopback in every notation.
    ['127.0.0.1', true],
    ['2130706433', true],
    ['0x7f.1', true],
    ['::ffff:127.0.0.1', true],
    ['::1', true],
    ['localhost', true],
    ['api.localhost', true],
    // "This network" and unspecified.
    ['0.0.0.0', true],
    ['::', true],
    // RFC 1918 — first and last of each, and just outside.
    ['10.0.0.0', true],
    ['10.255.255.255', true],
    ['11.0.0.0', false],
    ['172.16.0.0', true],
    ['172.31.255.255', true],
    ['172.15.255.255', false],
    ['172.32.0.0', false],
    ['192.168.0.0', true],
    ['192.168.255.255', true],
    ['192.169.0.0', false],
    // Link-local, CGNAT, ULA.
    ['169.254.0.1', true],
    ['169.255.0.0', false],
    ['100.64.0.0', true],
    ['100.127.255.255', true],
    ['100.128.0.0', false],
    ['fc00::1', true],
    ['fdff::1', true],
    ['fe00::1', false],
    ['fe80::1', true],
    ['febf::1', true],
    ['fec0::1', false],
    // Public.
    ['8.8.8.8', false],
    ['2001:4860::8888', false],
    ['example.com', false],
  ])('private_networks on %s → %s', (raw, expected) => {
    const privateNets = clause(block('host'), { op: 'private_networks' });
    expect(evaluateClause(privateNets, host(raw))).toBe(
      expected ? 'match' : 'no-match'
    );
  });

  it('classifies the private host of a URL and an endpoint as well', () => {
    const urlPrivate = clause(block('url'), { op: 'private_networks' });
    expect(evaluateClause(urlPrivate, url('http://2130706433/x'))).toBe(
      'match'
    );
    const endpointPrivate = clause(block('endpoint'), {
      op: 'private_networks',
    });
    const endpoint = canonicalEndpoint('10.1.2.3:5432');
    if (!endpoint.ok) throw new Error('unreachable');
    expect(evaluateClause(endpointPrivate, endpoint.value)).toBe('match');
    expect(PRIVATE_NETWORKS.length).toBe(11);
  });

  it('range is inclusive at both ends', () => {
    const range = clause(block('port'), { op: 'range', min: 1024, max: 2048 });
    expect(evaluateClause(range, { kind: 'port', value: 1024 })).toBe('match');
    expect(evaluateClause(range, { kind: 'port', value: 2048 })).toBe('match');
    expect(evaluateClause(range, { kind: 'port', value: 1023 })).toBe(
      'no-match'
    );
    expect(evaluateClause(range, { kind: 'port', value: 2049 })).toBe(
      'no-match'
    );
  });

  it('host: exact label, or a leading dot for the domain and below — label-aware', () => {
    const exact = clause(block('host'), { op: 'host', value: 'acme.com' });
    const below = clause(block('host'), { op: 'host', value: '.acme.com' });
    expect(evaluateClause(exact, host('acme.com'))).toBe('match');
    expect(evaluateClause(exact, host('api.acme.com'))).toBe('no-match');
    expect(evaluateClause(below, host('api.acme.com'))).toBe('match');
    expect(evaluateClause(below, host('acme.com'))).toBe('match');
    expect(evaluateClause(below, host('acme.com.evil.net'))).toBe('no-match');
    expect(evaluateClause(below, host('evilacme.com'))).toBe('no-match');
    expect(evaluateClause(below, host('ACME.COM.'))).toBe('match');
  });

  it('scheme and port on a URL read the default port', () => {
    const scheme = clause(block('url'), { op: 'scheme', values: ['HTTPS'] });
    const port = clause(block('url'), { op: 'port', values: [443] });
    expect(evaluateClause(scheme, url('https://a.com/'))).toBe('match');
    expect(evaluateClause(scheme, url('http://a.com/'))).toBe('no-match');
    expect(evaluateClause(port, url('https://a.com/'))).toBe('match');
    expect(evaluateClause(port, url('https://a.com:444/'))).toBe('no-match');
  });

  it('one_of: protocols are lowercased, resources and topics compared exactly', () => {
    const protocols = clause(block('protocol'), {
      op: 'one_of',
      values: ['HTTPS', 'wss'],
    });
    expect(
      evaluateClause(protocols, { kind: 'protocol', value: 'https' })
    ).toBe('match');
    const tickets = clause(block('resource'), {
      op: 'one_of',
      values: ['PROJ-1'],
    });
    expect(evaluateClause(tickets, { kind: 'resource', value: 'proj-1' })).toBe(
      'no-match'
    );
    const prefix = clause(block('resource'), { op: 'prefix', value: 'PROJ-' });
    expect(evaluateClause(prefix, { kind: 'resource', value: 'PROJ-9' })).toBe(
      'match'
    );
    expect(evaluateClause(prefix, { kind: 'resource', value: 'OPS-9' })).toBe(
      'no-match'
    );
  });

  it('suffix reads the last segment of a path only', () => {
    const suffix = clause(POSIX_PATH, { op: 'suffix', value: '.pem' });
    expect(evaluateClause(suffix, path('/k/server.pem'))).toBe('match');
    expect(evaluateClause(suffix, path('/k.pem/server.txt'))).toBe('no-match');
  });
});

describe('compileClause refuses what means nothing', () => {
  it.each<[ResourceKind, AccessClause, RegExp]>([
    ['port', { op: 'under', value: '/x' }, /does not apply to a port rule/],
    ['path', { op: 'host', value: 'a.com' }, /does not apply to a path rule/],
    ['resource', { op: 'matches', value: '^a$' }, /does not apply/],
    ['path', { op: 'under', value: 'relative' }, /not a canonical path/],
    [
      'path',
      { op: 'glob', value: '/srv/../x/*' },
      /not an absolute, normalised/,
    ],
    ['path', { op: 'suffix', value: 'a/b' }, /carries no separator/],
    ['url', { op: 'under', value: 'v1' }, /not a URL path/],
    ['host', { op: 'host', value: '.10.0.0.1' }, /no subdomains/],
    ['host', { op: 'cidr', value: '10.0.0.1/8' }, /not a network/],
    ['port', { op: 'one_of', values: [0] }, /not a canonical port/],
    ['port', { op: 'range', min: 9, max: 2 }, /a range runs low..high/],
    ['url', { op: 'scheme', values: ['h ttp'] }, /token/],
    ['protocol', { op: 'one_of', values: [] }, /lists nothing/],
    [
      'topic',
      { op: 'one_of', values: ['weather'] },
      /not in the declared vocabulary/,
    ],
  ])('%s: %j', (kind, written, why) => {
    const compiled = compileClause(block(kind), written);
    expect(compiled.ok).toBe(false);
    if (!compiled.ok) {
      expect(compiled.refusal.code).toBe('malformed');
      expect(compiled.refusal.message).toMatch(why);
    }
  });

  it('a matches outside the subset is the regex refusal, with a glob suggested', () => {
    const compiled = compileClause(POSIX_PATH, {
      op: 'matches',
      value: '^/srv/(a+)+$',
    });
    expect(compiled.ok).toBe(false);
    if (!compiled.ok) {
      expect(compiled.refusal.code).toBe('regex');
      expect(compiled.refusal.message).toMatch(/nested quantifier/);
      expect(compiled.refusal.suggestion).toMatch(/glob/);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//                                 CONTAINMENT
// ═══════════════════════════════════════════════════════════════════════════════

function rule(
  kindBlock: AccessKindPolicy,
  clauses: AccessClause[],
  mode: 'read' | 'write' | null = null
): CompiledRule {
  return {
    rule: {
      name: 'r',
      named: false,
      effect: 'allow',
      mode,
      clauses,
      resolver: null,
      from: null,
    },
    clauses: clauses.map((c) => clause(kindBlock, c)),
  };
}

describe('containment — every predicate pair', () => {
  const P = POSIX_PATH;
  const pairs: [
    string,
    AccessKindPolicy,
    AccessClause,
    AccessClause,
    true | false | 'undecided',
  ][] = [
    [
      'under ⊇ deeper under',
      P,
      { op: 'under', value: '/srv/project' },
      { op: 'under', value: '/srv/project/out' },
      true,
    ],
    [
      'under ⊉ shallower under',
      P,
      { op: 'under', value: '/srv/project' },
      { op: 'under', value: '/srv' },
      false,
    ],
    [
      'under ⊉ sibling sharing a prefix',
      P,
      { op: 'under', value: '/srv/proj' },
      { op: 'under', value: '/srv/project' },
      false,
    ],
    [
      'under ⊇ exact inside',
      P,
      { op: 'under', value: '/srv' },
      { op: 'exact', value: '/srv/a' },
      true,
    ],
    [
      'under ⊉ exact outside',
      P,
      { op: 'under', value: '/srv' },
      { op: 'exact', value: '/etc/a' },
      false,
    ],
    [
      'under ⊇ one_of all inside',
      P,
      { op: 'under', value: '/srv' },
      { op: 'one_of', values: ['/srv/a', '/srv/b'] },
      true,
    ],
    [
      'under ⊉ one_of one outside',
      P,
      { op: 'under', value: '/srv' },
      { op: 'one_of', values: ['/srv/a', '/etc/b'] },
      false,
    ],
    [
      'under ⊇ glob whose literal prefix is inside',
      P,
      { op: 'under', value: '/srv' },
      { op: 'glob', value: '/srv/x/**' },
      true,
    ],
    [
      'under ⊉ glob escaping by a wildcard segment',
      P,
      { op: 'under', value: '/srv/x' },
      { op: 'glob', value: '/srv/*/y' },
      false,
    ],
    [
      'glob ⊇ identical glob',
      P,
      { op: 'glob', value: '/srv/*.md' },
      { op: 'glob', value: '/srv/*.md' },
      true,
    ],
    [
      'glob ⊉ different glob',
      P,
      { op: 'glob', value: '/srv/*.md' },
      { op: 'glob', value: '/srv/a*.md' },
      false,
    ],
    [
      'glob ⊇ exact it matches',
      P,
      { op: 'glob', value: '/srv/*.md' },
      { op: 'exact', value: '/srv/a.md' },
      true,
    ],
    [
      'suffix ⊇ longer suffix',
      P,
      { op: 'suffix', value: '.md' },
      { op: 'suffix', value: '.draft.md' },
      true,
    ],
    [
      'suffix ⊉ other suffix',
      P,
      { op: 'suffix', value: '.md' },
      { op: 'suffix', value: '.txt' },
      false,
    ],
    [
      'matches ⊇ identical matches',
      P,
      { op: 'matches', value: '^/srv/[a-z]+$' },
      { op: 'matches', value: '^/srv/[a-z]+$' },
      true,
    ],
    [
      'matches vs different matches is undecided',
      P,
      { op: 'matches', value: '^/srv/[a-z]+$' },
      { op: 'matches', value: '^/srv/a+$' },
      'undecided',
    ],
    [
      'matches vs under is undecided',
      P,
      { op: 'matches', value: '^/srv/.*$' },
      { op: 'under', value: '/srv' },
      'undecided',
    ],
    [
      'under vs matches is undecided',
      P,
      { op: 'under', value: '/srv' },
      { op: 'matches', value: '^/srv/.*$' },
      'undecided',
    ],
    [
      'matches ⊇ exact it matches (decidable by evaluation)',
      P,
      { op: 'matches', value: '^/srv/[a-z]+$' },
      { op: 'exact', value: '/srv/abc' },
      true,
    ],
    [
      'host suffix ⊇ subdomain',
      block('host'),
      { op: 'host', value: '.acme.com' },
      { op: 'host', value: 'api.acme.com' },
      true,
    ],
    [
      'host suffix ⊇ deeper suffix',
      block('host'),
      { op: 'host', value: '.acme.com' },
      { op: 'host', value: '.eu.acme.com' },
      true,
    ],
    [
      'host exact ⊉ suffix',
      block('host'),
      { op: 'host', value: 'acme.com' },
      { op: 'host', value: '.acme.com' },
      false,
    ],
    [
      'host suffix ⊉ lookalike',
      block('host'),
      { op: 'host', value: '.acme.com' },
      { op: 'host', value: 'acme.com.evil.net' },
      false,
    ],
    [
      'scheme ⊇ subset',
      block('url'),
      { op: 'scheme', values: ['https', 'wss'] },
      { op: 'scheme', values: ['https'] },
      true,
    ],
    [
      'scheme ⊉ superset',
      block('url'),
      { op: 'scheme', values: ['https'] },
      { op: 'scheme', values: ['https', 'http'] },
      false,
    ],
    [
      'port ⊇ inner range',
      block('url'),
      { op: 'port', values: [{ min: 1000, max: 2000 }] },
      { op: 'port', values: [1500, { min: 1100, max: 1200 }] },
      true,
    ],
    [
      'port ⊇ across adjacent ranges',
      block('url'),
      {
        op: 'port',
        values: [
          { min: 1, max: 10 },
          { min: 11, max: 20 },
        ],
      },
      { op: 'port', values: [{ min: 5, max: 15 }] },
      true,
    ],
    [
      'port ⊉ overflowing range',
      block('url'),
      { op: 'port', values: [{ min: 1000, max: 2000 }] },
      { op: 'port', values: [{ min: 1500, max: 2500 }] },
      false,
    ],
    [
      'cidr ⊇ narrower cidr',
      block('host'),
      { op: 'cidr', value: '10.0.0.0/8' },
      { op: 'cidr', value: '10.1.0.0/16' },
      true,
    ],
    [
      'cidr ⊉ wider cidr',
      block('host'),
      { op: 'cidr', value: '10.1.0.0/16' },
      { op: 'cidr', value: '10.0.0.0/8' },
      false,
    ],
    [
      'private_networks ⊇ private cidr',
      block('host'),
      { op: 'private_networks' },
      { op: 'cidr', value: '192.168.1.0/24' },
      true,
    ],
    [
      'private_networks ⊉ public cidr',
      block('host'),
      { op: 'private_networks' },
      { op: 'cidr', value: '8.8.8.0/24' },
      false,
    ],
    [
      'prefix ⊇ longer prefix',
      block('resource'),
      { op: 'prefix', value: 'PROJ-' },
      { op: 'prefix', value: 'PROJ-1' },
      true,
    ],
    [
      'prefix ⊉ other prefix',
      block('resource'),
      { op: 'prefix', value: 'PROJ-' },
      { op: 'prefix', value: 'OPS-' },
      false,
    ],
    [
      'range ⊇ port one_of inside',
      block('port'),
      { op: 'range', min: 1, max: 1024 },
      { op: 'one_of', values: [22, 443] },
      true,
    ],
    [
      'url-under ⊇ deeper',
      block('url'),
      { op: 'under', value: '/v1' },
      { op: 'under', value: '/v1/reports' },
      true,
    ],
    [
      'url-under ⊉ sibling',
      block('url'),
      { op: 'under', value: '/v1' },
      { op: 'under', value: '/v10' },
      false,
    ],
  ];

  it.each(pairs)('%s', (_label, kindBlock, parent, child, expected) => {
    expect(
      clauseContains(clause(kindBlock, parent), clause(kindBlock, child))
    ).toBe(expected);
  });

  it('a rule is contained when every parent clause is implied by a child clause', () => {
    const U = block('url');
    const parent = rule(U, [
      { op: 'host', value: '.acme.com' },
      { op: 'scheme', values: ['https'] },
    ]);
    const child = rule(U, [
      { op: 'host', value: 'api.acme.com' },
      { op: 'scheme', values: ['https'] },
      { op: 'port', values: [443] },
    ]);
    const wider = rule(U, [{ op: 'host', value: 'api.acme.com' }]);
    expect(ruleContains(parent, child)).toBe(true);
    // The child does not restrict the scheme, so it admits http: not contained.
    expect(ruleContains(parent, wider)).toBe(false);
  });

  it('modes: a read rule does not contain a write rule, an unmoded one contains both', () => {
    const anyMode = rule(P0(), [{ op: 'under', value: '/srv' }], null);
    const read = rule(P0(), [{ op: 'under', value: '/srv/x' }], 'read');
    const write = rule(P0(), [{ op: 'under', value: '/srv/x' }], 'write');
    expect(ruleContains(anyMode, read)).toBe(true);
    expect(ruleContains(anyMode, write)).toBe(true);
    expect(ruleContains(read, write)).toBe(false);
    expect(
      ruleContains(read, rule(P0(), [{ op: 'under', value: '/srv/x' }], null))
    ).toBe(false);
  });
});

function P0(): AccessKindPolicy {
  return POSIX_PATH;
}
