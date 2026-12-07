/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — what `pcl check` says about `access { }` (ADR-015 D1, D2, D5, D8)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * One refusal probe per code, asserting the code **and** the span — the line
 * and column an author's editor underlines — and a positive case per code
 * proving it does not over-fire. `E_SEMANTIC_072` gets the parent/child matrix
 * of ADR-015 D8.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { parse } from '../../src/parser';
import { analyze } from '../../src/semantic';
import type { PCLError } from '../../src/types';

function check(source: string): PCLError[] {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  const analysis = analyze(parsed.value.program);
  if (!analysis.ok) throw new Error('analyze() is expected to return Ok');
  return [...analysis.value.errors];
}

const codes = (errors: readonly PCLError[]): string[] =>
  errors.map((error) => error.code);

/** Where an error starts, as `line:column`. */
const at = (error: PCLError | undefined): string =>
  error?.span ? `${error.span.start.line}:${error.span.start.column}` : 'none';

/** The line and column of the first occurrence of `needle` in `source`. */
function locate(source: string, needle: string, occurrence = 1): string {
  let index = -1;
  for (let i = 0; i < occurrence; i++)
    index = source.indexOf(needle, index + 1);
  if (index < 0) throw new Error(`"${needle}" not in source`);
  const before = source.slice(0, index).split('\n');
  return `${before.length}:${before[before.length - 1]!.length + 1}`;
}

const READ = `capability ReadFile {
  input { path: Path<read> }
  output { text: String }
}
`;

const WRITE = `capability WriteFile {
  input { path: Path<write>, text: String }
  output { ok: Bool }
}
`;

const FETCH = `capability Fetch {
  input { target: Url }
  output { body: String }
}
`;

const persona = (
  body: string,
  capabilities = '[ReadFile]'
) => `persona Assistant {
  intent: "Help"
  capabilities: ${capabilities}
${body}
}
`;

describe('a well-formed access block passes', () => {
  it('every kind, every predicate the ADR names', () => {
    const source =
      READ +
      WRITE +
      FETCH +
      `capability Probe {
  input { h: Host, p: Port, proto: Protocol, e: Endpoint, t: Resource<ticket>, topic: Topic }
  output { ok: Bool }
}
` +
      persona(
        `  access {
    path {
      platform: posix
      path_case: sensitive
      allow read under "/srv/project" as project_read
      allow write under "/srv/project/out" resolve_with "fs.realpath-inside-root" as project_write
      allow read glob "/srv/docs/**/*.md"
      allow read matches "^/srv/notes/[a-z]+\\\\.txt$"
      allow read one_of ["/etc/hostname"]
      deny under "/srv/project/.git"
      deny suffix ".pem"
    }
    url {
      allow host ".acme.com" scheme ["https"] port [443, 8443]
      allow cidr "203.0.113.0/24"
      deny private_networks resolve_with "net.resolves-public"
    }
    host { allow host ".acme.com" }
    port { allow range 1024..65535 }
    protocol { allow one_of ["https", "wss"] }
    endpoint { allow one_of ["db.internal:5432"] }
    resource ticket { allow prefix "PROJ-" }
    topic {
      vocabulary ["billing", "security"]
      allow one_of ["billing"]
    }
    subject: verified_by "scope.in-domain" on_request
  }`,
        '[ReadFile, WriteFile, Fetch, Probe]'
      );
    expect(check(source)).toEqual([]);
  });
});

describe('E_SEMANTIC_066 — a resource nobody governs, a rule governing nothing', () => {
  it('refuses a Path argument with no path block, on the capability reference', () => {
    const source =
      FETCH +
      READ +
      persona(`  access { url { allow host "a.com" } }`, '[ReadFile, Fetch]');
    const errors = check(source).filter((e) => e.code === 'E_SEMANTIC_066');
    expect(errors).toHaveLength(1);
    expect(errors[0]!.message).toMatch(
      /takes path: Path<read>.*declares no path access/
    );
    expect(at(errors[0])).toBe(locate(source, 'ReadFile, Fetch]'));
  });

  it('refuses a resource argument on a persona with no access block at all', () => {
    const source = READ + persona('');
    expect(codes(check(source))).toEqual(['E_SEMANTIC_066']);
  });

  it('refuses a block that governs nothing — the path: String case', () => {
    const source =
      `capability ReadFile {
  input { path: String }
  output { text: String }
}
` +
      persona(`  access {
    path { platform: posix  allow read under "/srv" }
  }`);
    const errors = check(source);
    expect(codes(errors)).toEqual(['E_SEMANTIC_066']);
    expect(errors[0]!.message).toMatch(/governs nothing/);
    expect(errors[0]!.message).toContain('Type the argument');
    expect(at(errors[0])).toBe(locate(source, 'path {'));
  });

  it('does not fire on an ancestor whose block a descendant consumes', () => {
    const source =
      READ +
      `persona Base {
  intent: "Family boundary"
  access { path { platform: posix  allow read under "/srv" } }
}
persona Child extends Base {
  intent: "Reader"
  capabilities: [ReadFile]
}
`;
    expect(check(source)).toEqual([]);
  });

  it('a protocol block is consumed by a Url argument; a topic block by a subject', () => {
    const source =
      FETCH +
      persona(
        `  access {
    url { allow host "a.com" }
    protocol { allow one_of ["https"] }
    topic { vocabulary ["billing"] }
    subject: verified_by "scope.in-domain" on_request
  }`,
        '[Fetch]'
      );
    expect(check(source)).toEqual([]);
  });
});

describe('E_SEMANTIC_067 — an allow rule that can never fire', () => {
  it('refuses an allow a deny wholly covers, on the allow rule', () => {
    const source =
      READ +
      persona(`  access {
    path {
      platform: posix
      deny under "/srv"
      allow read under "/srv/project" as reader
    }
  }`);
    const errors = check(source);
    expect(codes(errors)).toEqual(['E_SEMANTIC_067']);
    expect(errors[0]!.message).toMatch(/"reader" can never fire/);
    expect(at(errors[0])).toBe(locate(source, 'allow read under'));
  });

  it('does not fire when the deny only narrows it', () => {
    const source =
      READ +
      persona(`  access {
    path {
      platform: posix
      deny under "/srv/project/.git"
      allow read under "/srv/project"
    }
  }`);
    expect(check(source)).toEqual([]);
  });
});

describe('E_SEMANTIC_068 — two rules, one name', () => {
  it('refuses the second, on its name', () => {
    const source =
      READ +
      FETCH +
      persona(
        `  access {
    path { platform: posix  allow read under "/a" as same }
    url { allow host "a.com" as same }
  }`,
        '[ReadFile, Fetch]'
      );
    const errors = check(source);
    expect(codes(errors)).toEqual(['E_SEMANTIC_068']);
    expect(at(errors[0])).toBe(locate(source, 'same', 2));
  });
});

describe('E_SEMANTIC_069 — a pattern outside the linear subset', () => {
  it('names the construct, offers a glob, and points at the clause', () => {
    const source =
      READ +
      persona(`  access {
    path { platform: posix  allow read matches "^/srv/(a+)+$" }
  }`);
    const errors = check(source);
    expect(codes(errors)).toEqual(['E_SEMANTIC_069']);
    expect(errors[0]!.message).toMatch(/nested quantifier/);
    expect(errors[0]!.message).toMatch(/Suggestion: .*glob/);
    expect(at(errors[0])).toBe(locate(source, 'matches'));
  });

  it.each(['^(a)\\\\1$', '^(?=a)a$', 'srv'])('refuses %s', (pattern) => {
    const source =
      READ +
      persona(`  access {
    path { platform: posix  allow read matches "${pattern}" }
  }`);
    expect(codes(check(source))).toEqual(['E_SEMANTIC_069']);
  });
});

describe('E_SEMANTIC_070 — a containment claim with no resolver', () => {
  it('refuses a write rule without resolve_with, on the rule', () => {
    const source =
      WRITE +
      persona(
        `  access {
    path { platform: posix  allow write under "/srv/out" }
  }`,
        '[WriteFile]'
      );
    const errors = check(source);
    expect(codes(errors)).toEqual(['E_SEMANTIC_070']);
    expect(at(errors[0])).toBe(locate(source, 'allow write'));
  });

  it('refuses deny private_networks without resolve_with', () => {
    const source =
      FETCH +
      persona(
        `  access {
    url { allow host "a.com"  deny private_networks }
  }`,
        '[Fetch]'
      );
    expect(codes(check(source))).toEqual(['E_SEMANTIC_070']);
  });

  it('does not fire on a read rule, nor once the resolver is named', () => {
    const source =
      WRITE +
      READ +
      persona(
        `  access {
    path {
      platform: posix
      allow read under "/srv"
      allow write under "/srv/out" resolve_with "fs.inside"
    }
  }`,
        '[ReadFile, WriteFile]'
      );
    expect(check(source)).toEqual([]);
  });
});

describe('E_SEMANTIC_071 — a topic or a subject with no vocabulary', () => {
  it('refuses a topic block with no vocabulary, on the block', () => {
    const source =
      `capability Route {
  input { topic: Topic }
  output { ok: Bool }
}
` + persona(`  access { topic { allow one_of ["billing"] } }`, '[Route]');
    const errors = check(source);
    expect(codes(errors)).toContain('E_SEMANTIC_071');
    expect(at(errors.find((e) => e.code === 'E_SEMANTIC_071'))).toBe(
      locate(source, 'topic {')
    );
  });

  it('refuses a subject with no topic vocabulary', () => {
    const source = persona(
      `  access { subject: verified_by "scope.in" on_request }`,
      '[]'
    );
    expect(codes(check(source))).toContain('E_SEMANTIC_071');
  });
});

describe('E_SEMANTIC_072 — a child widening an inherited rule (the D8 matrix)', () => {
  const family = (parent: string, child: string, caps = '[ReadFile]') =>
    READ +
    WRITE +
    `persona Base {
  intent: "Boundary"
  capabilities: ${caps}
  access {
${parent}
  }
}
persona Child extends Base {
  intent: "Narrower"
  access {
${child}
  }
}
`;

  const PARENT = `    path { platform: posix  allow read under "/srv/project" as base_read }`;

  it.each([
    [
      'a deeper rule is accepted',
      `    path { platform: posix  allow read under "/srv/project/out" }`,
      [],
    ],
    [
      'an identical rule is accepted',
      `    path { platform: posix  allow read under "/srv/project" }`,
      [],
    ],
    [
      'a deny-only child is accepted',
      `    path { platform: posix  deny under "/srv/project/tmp" }`,
      [],
    ],
    [
      'a shallower rule is refused',
      `    path { platform: posix  allow read under "/srv" as wide }`,
      ['E_SEMANTIC_072'],
    ],
    [
      'a sibling sharing a prefix is refused',
      `    path { platform: posix  allow read under "/srv/projects" }`,
      ['E_SEMANTIC_072'],
    ],
    [
      'a write under a read parent is refused',
      `    path { platform: posix  allow write under "/srv/project/x" resolve_with "fs.in" }`,
      ['E_SEMANTIC_072'],
    ],
    [
      'another platform is refused',
      `    path { platform: windows  allow read under "C:\\\\x" }`,
      ['E_SEMANTIC_072', 'E_SEMANTIC_072'],
    ],
  ])('%s', (_label, child, expected) => {
    expect(codes(check(family(PARENT, child)))).toEqual(expected);
  });

  it('reports the widening on the child rule, naming both rules and both personas', () => {
    const source = family(
      PARENT,
      `    path { platform: posix  allow read under "/srv" as wide }`
    );
    const errors = check(source);
    expect(errors[0]!.message).toMatch(
      /'Child' widens the path access of its ancestor 'Base': rule "wide"/
    );
    expect(errors[0]!.message).toMatch(
      /inside "base_read" of 'Base'|not inside any allow rule/
    );
    expect(at(errors[0])).toBe(
      locate(source, 'allow read under "/srv" as wide')
    );
  });

  it('a regex child is accepted only when textually identical', () => {
    const parent = `    path { platform: posix  allow read matches "^/srv/[a-z]+$" }`;
    expect(check(family(parent, parent))).toEqual([]);
    expect(
      codes(
        check(
          family(
            parent,
            `    path { platform: posix  allow read matches "^/srv/a+$" }`
          )
        )
      )
    ).toEqual(['E_SEMANTIC_072']);
  });

  it('a kind the parent does not govern cannot be granted by the child', () => {
    const source =
      FETCH +
      READ +
      `persona Base {
  intent: "Boundary"
  capabilities: [ReadFile]
  access { path { platform: posix  allow read under "/srv" } }
}
persona Child extends Base {
  intent: "Wider"
  capabilities: [Fetch]
  access { url { allow host "a.com" } }
}
`;
    expect(codes(check(source))).toEqual(['E_SEMANTIC_072']);
  });
});

describe('E_SEMANTIC_100 — a construct that means nothing', () => {
  it.each([
    ['an unknown kind', `    folder { allow read under "/srv" }`, 'folder'],
    [
      'a path block without its platform',
      `    path { allow read under "/srv" }`,
      'path {',
    ],
    [
      'a setting in the wrong block',
      `    path { platform: posix  vocabulary ["a"]  allow read under "/srv" }`,
      'vocabulary',
    ],
    [
      'an unknown platform',
      `    path { platform: macos  allow read under "/srv" }`,
      'macos',
    ],
    [
      'a predicate outside its kind',
      `    path { platform: posix  allow read host "a.com" }`,
      'host "a.com"',
    ],
    [
      'an operand that does not canonicalise',
      `    path { platform: posix  allow read under "relative" }`,
      'under "relative"',
    ],
    [
      'an operand of the wrong shape',
      `    path { platform: posix  allow read under ["/srv"] }`,
      '["/srv"]',
    ],
    [
      'a resolver id that is a path',
      `    path { platform: posix  allow read under "/srv" resolve_with "/bin/check" }`,
      '"/bin/check"',
    ],
    [
      'a mode on a non-path rule',
      `    path { platform: posix  allow read under "/srv" }\n    url { allow read host "a.com" }`,
      'read host',
    ],
    [
      'a rule with no predicate',
      `    path { platform: posix  allow read }`,
      'allow read }',
    ],
  ])('%s', (_label, body, needle) => {
    const source =
      READ + FETCH + persona(`  access {\n${body}\n  }`, '[ReadFile, Fetch]');
    const errors = check(source).filter((e) => e.code === 'E_SEMANTIC_100');
    expect(errors.length).toBeGreaterThan(0);
    expect(at(errors[0])).toBe(locate(source, needle));
  });

  it('refuses a persona declaring access twice', () => {
    const source =
      READ +
      persona(`  access { path { platform: posix  allow read under "/a" } }
  access { path { platform: posix  allow read under "/b" } }`);
    expect(codes(check(source))).toContain('E_SEMANTIC_100');
  });

  it('refuses a subject verified at a stage other than on_request', () => {
    const source = persona(
      `  access {
    topic { vocabulary ["a"] }
    subject: verified_by "scope.in" on_response
  }`,
      '[]'
    );
    expect(codes(check(source))).toContain('E_SEMANTIC_100');
  });
});

describe('resource types in a capability shape (D1)', () => {
  it.each([
    ['Path<execute>', /Path takes <read> or <write>/],
    ['Resource', /Resource names its namespace/],
    ['Url<x>', /Url takes no type argument/],
  ])('refuses %s as E_SEMANTIC_043', (type, why) => {
    const source = `capability C {
  input { r: ${type} }
  output { ok: Bool }
}
`;
    const errors = check(source);
    expect(codes(errors)).toEqual(['E_SEMANTIC_043']);
    expect(errors[0]!.message).toMatch(why);
  });

  it('refuses a resource type in a result: it would govern nothing', () => {
    const source = `capability C {
  input { q: String }
  output { where: Path }
}
`;
    const errors = check(source);
    expect(codes(errors)).toEqual(['E_SEMANTIC_043']);
    expect(errors[0]!.message).toMatch(/result field "where" is typed Path/);
  });

  it('refuses an array of a resource type', () => {
    const source = `capability C {
  input { paths: Array<Path> }
  output { ok: Bool }
}
`;
    expect(codes(check(source))).toEqual(['E_SEMANTIC_043']);
  });
});

describe('E_SEMANTIC_108 / 109 — where a resolver comes from (A17)', () => {
  /** A project as the analyzer is told it: resolver files by id. */
  const project = (files: Record<string, string[]>) => ({
    resolve: () => [],
    candidates: () => [],
    resolveResolver: (id: string) => files[id] ?? [],
    resolverCandidates: (id: string) => [`/p/capabilities/${id}.resolver.ts`],
    resolverIds: () => Object.keys(files),
  });

  const analyse = (
    source: string,
    options: { project?: ReturnType<typeof project>; host?: string[] } = {}
  ): PCLError[] => {
    const parsed = parse(source);
    if (!parsed.ok) throw new Error('unreachable');
    const analysis = analyze(parsed.value.program, {
      ...(options.project
        ? { capabilityImplementations: options.project }
        : {}),
      ...(options.host ? { hostResolverIds: options.host } : {}),
    });
    if (!analysis.ok) throw new Error('unreachable');
    return [...analysis.value.errors];
  };

  const using = (id: string) =>
    WRITE +
    persona(
      `  access {
    path { platform: posix  allow write under "/srv/out" resolve_with "${id}" }
  }`,
      '[WriteFile]'
    );

  it('a shipped resolver needs nothing else', () => {
    expect(
      codes(analyse(using('fs.realpath-inside-root'), { project: project({}) }))
    ).toEqual([]);
  });

  it('a project resolver file satisfies the id', () => {
    expect(
      codes(
        analyse(using('scope.out'), {
          project: project({
            'scope.out': ['/p/capabilities/scope.out.resolver.ts'],
          }),
        })
      )
    ).toEqual([]);
  });

  it('an id no source provides is refused when the project is known, naming the file to create', () => {
    const source = using('scope.out');
    const errors = analyse(source, { project: project({}) });
    expect(codes(errors)).toEqual(['E_SEMANTIC_108']);
    expect(errors[0]!.message).toMatch(
      /not built in, not implemented in this project/
    );
    expect(errors[0]!.message).toMatch(/scope\.out\.resolver\.ts/);
    expect(at(errors[0])).toBe(locate(source, 'allow write'));
  });

  it('a host that declares the id satisfies it', () => {
    expect(
      codes(
        analyse(using('scope.out'), {
          project: project({}),
          host: ['scope.out'],
        })
      )
    ).toEqual([]);
  });

  it('a library host with no project injected is checked at load instead', () => {
    expect(codes(analyse(using('scope.out')))).toEqual([]);
  });

  it.each<[string, Parameters<typeof analyse>[1], RegExp]>([
    [
      'project file reusing a shipped id',
      { project: project({ 'fs.realpath-inside-root': ['/p/x'] }) },
      /defined by built-in and the project[\s\S]*never replaced/,
    ],
    [
      'host reusing a shipped id',
      { project: project({}), host: ['fs.realpath-inside-root'] },
      /defined by built-in and the host/,
    ],
    [
      'project and host',
      { project: project({ 'scope.out': ['/p/x'] }), host: ['scope.out'] },
      /defined by the host and the project/,
    ],
    [
      'two project files',
      { project: project({ 'scope.out': ['/p/a.ts', '/p/a.mjs'] }) },
      /has 2 files in the project/,
    ],
  ])('collision: %s', (_label, options, why) => {
    const id = _label.includes('shipped')
      ? 'fs.realpath-inside-root'
      : 'scope.out';
    const errors = analyse(using(id), options);
    expect(codes(errors)).toEqual(['E_SEMANTIC_109']);
    expect(errors[0]!.message).toMatch(why);
  });

  it('a shipped resolver on a kind it does not decide, or without its root, is malformed', () => {
    const onUrl =
      FETCH +
      persona(
        `  access {
    url { allow host "a.com" resolve_with "fs.realpath-inside-root" }
  }`,
        '[Fetch]'
      );
    expect(
      analyse(onUrl)
        .map((e) => `${e.code} ${e.message}`)
        .join('\n')
    ).toMatch(/E_SEMANTIC_100.*decides path rules, not a url rule/);
    const noRoot =
      WRITE +
      persona(
        `  access {
    path { platform: posix  allow write one_of ["/srv/out/a"] resolve_with "fs.realpath-inside-root" }
  }`,
        '[WriteFile]'
      );
    expect(
      analyse(noRoot)
        .map((e) => `${e.code} ${e.message}`)
        .join('\n')
    ).toMatch(/E_SEMANTIC_100.*the rule names none/);
  });
});
