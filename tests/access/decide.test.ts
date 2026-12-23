/**
 * ADR-015 D2, D5, D6, D8 — the decision order, policy compilation, and
 * inheritance narrowing, on policies as data (no grammar involved).
 */

import { compileAccessPolicy } from '../../src/access/compile';
import { decideAccess, type AccessRequest } from '../../src/access/decide';
import { narrowAccessPolicy } from '../../src/access/narrow';
import type {
  AccessClause,
  AccessKindPolicy,
  AccessPolicy,
  AccessRule,
} from '../../src/access/policy';

const B = '\\';

function rule(
  effect: 'allow' | 'deny',
  clauses: AccessClause[],
  extra: Partial<AccessRule> = {}
): AccessRule {
  return {
    name: extra.name ?? `${effect}-${JSON.stringify(clauses)}`,
    named: extra.named ?? false,
    effect,
    mode: extra.mode ?? null,
    clauses,
    resolver: extra.resolver ?? null,
    from: extra.from ?? null,
  };
}

function kind(
  k: AccessKindPolicy['kind'],
  rules: AccessRule[],
  extra: Partial<AccessKindPolicy> = {}
): AccessKindPolicy {
  return {
    kind: k,
    namespace: k === 'resource' ? 'ticket' : null,
    platform: k === 'path' ? 'posix' : null,
    pathCase: 'sensitive',
    vocabulary: k === 'topic' ? ['billing', 'security'] : null,
    rules,
    from: null,
    ...extra,
  };
}

function policy(
  kinds: AccessKindPolicy[],
  extra: Partial<AccessPolicy> = {}
): AccessPolicy {
  return { kinds, subjects: [], auditValues: false, ...extra };
}

function compiled(p: AccessPolicy) {
  const result = compileAccessPolicy(p);
  if (!result.compiled) {
    throw new Error(
      result.problems.map((problem) => problem.message).join('; ')
    );
  }
  return result.compiled;
}

function decide(
  p: AccessPolicy,
  request: Partial<AccessRequest> & { raw: unknown }
) {
  return decideAccess(compiled(p), {
    kind: 'path',
    namespace: null,
    mode: 'read',
    ...request,
  });
}

const PROJECT = policy([
  kind('path', [
    rule('allow', [{ op: 'under', value: '/srv/project' }], {
      mode: 'read',
      name: 'project_read',
      named: true,
    }),
    rule('allow', [{ op: 'under', value: '/srv/project/out' }], {
      mode: 'write',
      name: 'project_write',
      named: true,
      resolver: 'fs.inside',
    }),
    rule('deny', [{ op: 'under', value: '/srv/project/.git' }], {
      name: 'no_git',
      named: true,
    }),
  ]),
]);

describe('canonicalise → deny → allow → refuse', () => {
  it('allows a path under an allow rule, naming the rule that decided', () => {
    const decision = decide(PROJECT, { raw: '/srv/project/src/a.ts' });
    expect(decision.outcome).toBe('allowed');
    expect(decision.rule?.name).toBe('project_read');
  });

  it('the deny rule wins over the allow rule that also matches', () => {
    const decision = decide(PROJECT, { raw: '/srv/project/.git/config' });
    expect(decision.outcome).toBe('denied-rule');
    expect(decision.rule?.name).toBe('no_git');
  });

  it('canonicalises before deciding: traversal cannot leave the allowed root', () => {
    expect(
      decide(PROJECT, { raw: '/srv/project/../../etc/shadow' }).outcome
    ).toBe('denied-default');
    // ...nor slip past the deny through a detour.
    expect(
      decide(PROJECT, { raw: '/srv/project/src/../.git/config' }).outcome
    ).toBe('denied-rule');
    expect(
      decide(PROJECT, { raw: '/srv/project//.git/./config' }).outcome
    ).toBe('denied-rule');
  });

  it('refuses by default what no allow rule covers', () => {
    const decision = decide(PROJECT, { raw: '/srv/other' });
    expect(decision.outcome).toBe('denied-default');
    expect(decision.rule).toBeNull();
  });

  it('refuses a value that does not canonicalise, without deciding on it', () => {
    expect(decide(PROJECT, { raw: 'relative/x' }).outcome).toBe(
      'denied-invalid'
    );
    expect(decide(PROJECT, { raw: '/srv/project/\u0000' }).outcome).toBe(
      'denied-invalid'
    );
    expect(decide(PROJECT, { raw: 42 }).outcome).toBe('denied-invalid');
  });

  it('a kind with no block is refused: absence is not permission', () => {
    const decision = decide(PROJECT, { kind: 'url', raw: 'https://acme.com/' });
    expect(decision.outcome).toBe('denied-default');
    expect(decision.outcome === 'denied-default' && decision.reason).toMatch(
      /declares no url block/
    );
  });

  it('allow read is not a permission to write', () => {
    expect(
      decide(PROJECT, { raw: '/srv/project/src/a.ts', mode: 'write' }).outcome
    ).toBe('denied-default');
    const write = decide(PROJECT, {
      raw: '/srv/project/out/r.txt',
      mode: 'write',
    });
    expect(write.outcome).toBe('allowed');
    expect(write.rule?.name).toBe('project_write');
  });

  it('a bare Path must be permitted for both read and write', () => {
    expect(
      decide(PROJECT, { raw: '/srv/project/src/a.ts', mode: 'read-write' })
        .outcome
    ).toBe('denied-default');
    const both = decide(PROJECT, {
      raw: '/srv/project/out/r.txt',
      mode: 'read-write',
    });
    expect(both.outcome).toBe('allowed');
  });

  it('hands back the resolvers an allowed value must still pass (D6)', () => {
    const write = decide(PROJECT, {
      raw: '/srv/project/out/r.txt',
      mode: 'write',
    });
    expect(
      write.outcome === 'allowed' && write.pending.map((p) => p.resolver)
    ).toEqual(['fs.inside']);
    const read = decide(PROJECT, { raw: '/srv/project/src', mode: 'read' });
    expect(read.outcome === 'allowed' && read.pending).toEqual([]);
  });

  it('a deny rule with a resolver the syntax could not see is handed back too', () => {
    const urls = policy([
      kind('url', [
        rule('allow', [{ op: 'host', value: '.acme.com' }]),
        rule('deny', [{ op: 'private_networks' }], {
          resolver: 'net.public',
          name: 'no_private',
          named: true,
        }),
      ]),
    ]);
    const named = decideAccess(compiled(urls), {
      kind: 'url',
      namespace: null,
      mode: null,
      raw: 'https://api.acme.com/',
    });
    expect(
      named.outcome === 'allowed' && named.pending.map((p) => p.rule.name)
    ).toEqual(['no_private']);
    // A literal private address is decided by the syntax, no resolver needed.
    const literal = decideAccess(compiled(urls), {
      kind: 'url',
      namespace: null,
      mode: null,
      raw: 'http://2130706433/',
    });
    expect(literal.outcome).toBe('denied-rule');
  });

  it('a URL scheme is held to the protocol block when one is declared', () => {
    const p = policy([
      kind('url', [rule('allow', [{ op: 'host', value: '.acme.com' }])]),
      kind('protocol', [
        rule('allow', [{ op: 'one_of', values: ['https'] }], {
          name: 'tls',
          named: true,
        }),
      ]),
    ]);
    const ok = decideAccess(compiled(p), {
      kind: 'url',
      namespace: null,
      mode: null,
      raw: 'https://acme.com/',
    });
    expect(ok.outcome).toBe('allowed');
    const plain = decideAccess(compiled(p), {
      kind: 'url',
      namespace: null,
      mode: null,
      raw: 'http://acme.com/',
    });
    expect(plain.outcome).toBe('denied-default');
    expect(plain.outcome !== 'allowed' && plain.reason).toMatch(
      /scheme "http" is refused/
    );
  });

  it('an exhausted budget refuses, whether it sat in a deny or an allow rule', () => {
    const slow = `/${'*a'.repeat(1_500)}`;
    const value = `/${'a'.repeat(4_000)}`;
    for (const effect of ['deny', 'allow'] as const) {
      const p = policy([
        kind('path', [
          rule(effect, [{ op: 'glob', value: slow }], { mode: 'read' }),
          ...(effect === 'deny'
            ? [rule('allow', [{ op: 'under', value: '/' }], { mode: 'read' })]
            : []),
        ]),
      ]);
      const decision = decide(p, { raw: value });
      expect(decision.outcome).toBe('denied-budget');
    }
  });

  it('is deterministic across runs and across platform modes', () => {
    const windows = policy([
      kind(
        'path',
        [
          rule('allow', [{ op: 'under', value: `C:${B}Data` }], {
            mode: 'read',
          }),
        ],
        {
          platform: 'windows',
          pathCase: 'insensitive',
        }
      ),
    ]);
    const outcomes = new Set<string>();
    for (let i = 0; i < 50; i++) {
      outcomes.add(decide(windows, { raw: `c:/DATA/x/../y` }).outcome);
      outcomes.add(decide(PROJECT, { raw: '/srv/project/x' }).outcome);
    }
    expect([...outcomes].sort()).toEqual(['allowed']);
  });

  it('resource and topic decisions', () => {
    const p = policy([
      kind('resource', [rule('allow', [{ op: 'prefix', value: 'PROJ-' }])]),
      kind('topic', [rule('allow', [{ op: 'one_of', values: ['billing'] }])]),
    ]);
    const c = compiled(p);
    expect(
      decideAccess(c, {
        kind: 'resource',
        namespace: 'ticket',
        mode: null,
        raw: 'PROJ-7',
      }).outcome
    ).toBe('allowed');
    expect(
      decideAccess(c, {
        kind: 'resource',
        namespace: 'other',
        mode: null,
        raw: 'PROJ-7',
      }).outcome
    ).toBe('denied-default');
    expect(
      decideAccess(c, {
        kind: 'topic',
        namespace: null,
        mode: null,
        raw: 'security',
      }).outcome
    ).toBe('denied-default');
    expect(
      decideAccess(c, {
        kind: 'topic',
        namespace: null,
        mode: null,
        raw: 'weather',
      }).outcome
    ).toBe('denied-invalid');
  });
});

describe('compileAccessPolicy — problems, by code', () => {
  const codes = (p: AccessPolicy) =>
    compileAccessPolicy(p).problems.map((problem) => problem.code);

  it('a write containment claim needs a resolver (E_SEMANTIC_070)', () => {
    expect(
      codes(
        policy([
          kind('path', [
            rule('allow', [{ op: 'under', value: '/srv' }], { mode: 'write' }),
          ]),
        ])
      )
    ).toEqual(['missing-resolver']);
    // An unmoded allow permits writing too.
    expect(
      codes(
        policy([
          kind('path', [rule('allow', [{ op: 'under', value: '/srv' }])]),
        ])
      )
    ).toEqual(['missing-resolver']);
    expect(
      codes(
        policy([
          kind('path', [
            rule('allow', [{ op: 'under', value: '/srv' }], { mode: 'read' }),
          ]),
        ])
      )
    ).toEqual([]);
    expect(
      codes(policy([kind('url', [rule('deny', [{ op: 'private_networks' }])])]))
    ).toEqual(['missing-resolver']);
  });

  it('an allow wholly covered by a deny can never fire (E_SEMANTIC_067)', () => {
    expect(
      codes(
        policy([
          kind('path', [
            rule('deny', [{ op: 'under', value: '/srv' }]),
            rule('allow', [{ op: 'under', value: '/srv/x' }], { mode: 'read' }),
          ]),
        ])
      )
    ).toEqual(['unreachable']);
    // A deny on write only leaves the read permission reachable.
    expect(
      codes(
        policy([
          kind('path', [
            rule('deny', [{ op: 'under', value: '/srv' }], { mode: 'write' }),
            rule('allow', [{ op: 'under', value: '/srv/x' }], { mode: 'read' }),
          ]),
        ])
      )
    ).toEqual([]);
  });

  it('duplicate names, missing platform, missing vocabulary, malformed clauses', () => {
    expect(
      codes(
        policy([
          kind('path', [
            rule('allow', [{ op: 'under', value: '/a' }], {
              mode: 'read',
              name: 'x',
              named: true,
            }),
            rule('allow', [{ op: 'under', value: '/b' }], {
              mode: 'read',
              name: 'x',
              named: true,
            }),
          ]),
        ])
      )
    ).toEqual(['duplicate-name']);
    expect(codes(policy([kind('path', [], { platform: null })]))).toEqual([
      'malformed',
    ]);
    expect(codes(policy([kind('topic', [], { vocabulary: null })]))).toEqual([
      'missing-vocabulary',
    ]);
    expect(
      codes(policy([], { subjects: [{ verifier: 'scope.in', from: null }] }))
    ).toEqual(['missing-vocabulary']);
    expect(
      codes(
        policy([
          kind('path', [
            rule('allow', [{ op: 'matches', value: '^(a+)+$' }], {
              mode: 'read',
            }),
          ]),
        ])
      )
    ).toEqual(['regex']);
    expect(
      codes(policy([kind('path', [rule('allow', [], { mode: 'read' })])]))
    ).toEqual(['malformed']);
    expect(
      codes(
        policy([
          kind('url', [
            rule('allow', [{ op: 'host', value: 'a.com' }], { mode: 'read' }),
          ]),
        ])
      )
    ).toEqual(['malformed']);
    expect(codes(policy([kind('url', []), kind('url', [])]))).toEqual([
      'malformed',
    ]);
  });

  it('nothing half-compiled is returned', () => {
    const result = compileAccessPolicy(
      policy([kind('path', [], { platform: null })])
    );
    expect(result.compiled).toBeNull();
  });
});

describe('narrowAccessPolicy — the boundary only narrows (D8)', () => {
  const parent = policy([
    kind('path', [
      rule('allow', [{ op: 'under', value: '/srv/project' }], {
        mode: 'read',
        name: 'p_read',
        named: true,
      }),
      rule('deny', [{ op: 'under', value: '/srv/project/.git' }]),
    ]),
  ]);

  it('accepts a child rule inside a parent rule, and unions the denies', () => {
    const child = policy([
      kind('path', [
        rule('allow', [{ op: 'under', value: '/srv/project/docs' }], {
          mode: 'read',
        }),
      ]),
    ]);
    const narrowed = narrowAccessPolicy(child, parent, 'Base');
    expect(narrowed.problems).toEqual([]);
    const rules = narrowed.policy!.kinds[0]!.rules;
    expect(rules.map((r) => [r.effect, r.from])).toEqual([
      ['deny', 'Base'],
      ['allow', null],
    ]);
    // An inherited positional name is qualified so it cannot collide.
    expect(rules[0]!.name).toBe(
      'Base:deny-[{"op":"under","value":"/srv/project/.git"}]'
    );
  });

  it('refuses a child rule wider than every parent rule, naming both', () => {
    const child = policy([
      kind('path', [
        rule('allow', [{ op: 'under', value: '/srv' }], {
          mode: 'read',
          name: 'wide',
          named: true,
        }),
      ]),
    ]);
    const narrowed = narrowAccessPolicy(child, parent, 'Base');
    expect(narrowed.problems).toMatchObject([
      { rule: 'wide', parent: 'Base', reason: 'outside-every-parent-rule' },
    ]);
  });

  it('refuses a write under a read-only parent, and a dropped resolver', () => {
    const write = policy([
      kind('path', [
        rule('allow', [{ op: 'under', value: '/srv/project/x' }], {
          mode: 'write',
          resolver: 'fs.in',
        }),
      ]),
    ]);
    expect(narrowAccessPolicy(write, parent, 'Base').problems[0]?.reason).toBe(
      'outside-every-parent-rule'
    );

    const resolved = policy([
      kind('path', [
        rule('allow', [{ op: 'under', value: '/out' }], {
          mode: 'write',
          resolver: 'fs.in',
          name: 'w',
          named: true,
        }),
      ]),
    ]);
    const dropped = policy([
      kind('path', [
        rule('allow', [{ op: 'under', value: '/out/x' }], {
          mode: 'write',
          resolver: 'fs.other',
        }),
      ]),
    ]);
    expect(
      narrowAccessPolicy(dropped, resolved, 'Base').problems[0]?.reason
    ).toBe('resolver-dropped');
  });

  it('refuses regex containment rather than approximate it', () => {
    const regexParent = policy([
      kind('path', [
        rule('allow', [{ op: 'matches', value: '^/srv/[a-z]+$' }], {
          mode: 'read',
        }),
      ]),
    ]);
    const same = policy([
      kind('path', [
        rule('allow', [{ op: 'matches', value: '^/srv/[a-z]+$' }], {
          mode: 'read',
        }),
      ]),
    ]);
    const other = policy([
      kind('path', [
        rule('allow', [{ op: 'matches', value: '^/srv/a+$' }], {
          mode: 'read',
        }),
      ]),
    ]);
    expect(narrowAccessPolicy(same, regexParent, 'Base').problems).toEqual([]);
    expect(
      narrowAccessPolicy(other, regexParent, 'Base').problems[0]?.reason
    ).toBe('undecided');
  });

  it('a kind the parent does not govern cannot be granted by the child', () => {
    const child = policy([
      kind('url', [rule('allow', [{ op: 'host', value: 'a.com' }])]),
    ]);
    expect(narrowAccessPolicy(child, parent, 'Base').problems[0]?.reason).toBe(
      'kind-not-granted'
    );
  });

  it('settings must agree; a vocabulary may only shrink; audit values stay out', () => {
    const windowsChild = policy([kind('path', [], { platform: 'windows' })]);
    expect(
      narrowAccessPolicy(windowsChild, parent, 'Base').problems[0]?.reason
    ).toBe('setting-mismatch');

    const topics = policy([kind('topic', [], { vocabulary: ['billing'] })]);
    const wider = policy([
      kind('topic', [], { vocabulary: ['billing', 'weather'] }),
    ]);
    expect(narrowAccessPolicy(wider, topics, 'Base').problems[0]?.reason).toBe(
      'vocabulary-widened'
    );

    const loud = policy([], { auditValues: true });
    expect(
      narrowAccessPolicy(loud, policy([]), 'Base').problems[0]?.reason
    ).toBe('audit-values');
  });

  it('no parent policy: the child stands; no child policy: the parent is inherited', () => {
    expect(narrowAccessPolicy(parent, null, 'Base').policy).toBe(parent);
    const inherited = narrowAccessPolicy(null, parent, 'Base').policy!;
    expect(inherited.kinds[0]!.from).toBe('Base');
  });

  it('subjects union', () => {
    const a = policy([], { subjects: [{ verifier: 'scope.a', from: null }] });
    const b = policy([], { subjects: [{ verifier: 'scope.b', from: null }] });
    expect(
      narrowAccessPolicy(b, a, 'Base').policy!.subjects.map((s) => s.verifier)
    ).toEqual(['scope.a', 'scope.b']);
  });
});
