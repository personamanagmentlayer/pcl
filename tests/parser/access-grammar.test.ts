/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the `access { }` grammar is reachable, branch by branch (ADR-015 D2)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A reachability gate from a logged defect: six skill-body branches were once
 * unreachable because `checkKeyword` required a lexer KEYWORD. So each branch
 * here asserts the **AST kind actually produced**, not that the file parses —
 * including the two words of this grammar that *are* lexer keywords (`topic`,
 * `as`), which a keyword-only check would have missed.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type * as AST from '../../src/ast';
import { format } from '../../src/formatter';
import { parse } from '../../src/parser';

function personaOf(source: string): AST.PersonaDeclaration {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  const persona = parsed.value.program.statements.find(
    (statement) => statement.kind === 'PersonaDeclaration'
  );
  return persona as AST.PersonaDeclaration;
}

function accessOf(source: string): AST.PersonaAccessDeclaration {
  const member = personaOf(source).body.members.find(
    (entry) => entry.kind === 'PersonaAccessDeclaration'
  );
  if (!member) throw new Error('no PersonaAccessDeclaration was produced');
  return member as AST.PersonaAccessDeclaration;
}

function parseErrors(source: string): string[] {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  return parsed.value.errors.map((error) => error.message);
}

const FULL = `persona Assistant {
  intent: "Help"
  access {
    path {
      platform: windows
      path_case: insensitive
      allow read under "C:\\\\Data" as data_read
      allow write under "C:\\\\Data\\\\Out" resolve_with "fs.realpath-inside-root" as data_write
      deny suffix ".pem"
    }
    url {
      allow host ".acme.com" scheme ["https"] port [443, 8000..8080]
      deny private_networks resolve_with "net.resolves-public"
    }
    port { allow range 1024..65535; deny one_of [3306] }
    resource ticket { allow prefix "PROJ-" }
    topic {
      vocabulary ["billing", "security"]
      allow one_of ["billing"] as billing_only
    }
    subject: verified_by "scope.in-domain" on_request
    audit_values: true
  }
}
`;

describe('every branch produces its node', () => {
  const access = accessOf(FULL);

  it('the block, its kinds, the subject and audit_values', () => {
    expect(access.kind).toBe('PersonaAccessDeclaration');
    expect(access.blocks.map((block) => block.kind)).toEqual(
      Array(5).fill('AccessKindBlock')
    );
    expect(access.blocks.map((block) => block.resource.name)).toEqual([
      'path',
      'url',
      'port',
      'resource',
      'topic',
    ]);
    expect(access.subjects).toHaveLength(1);
    expect(access.subjects[0]!.kind).toBe('AccessSubjectDeclaration');
    expect(access.subjects[0]!.verifier.value).toBe('scope.in-domain');
    expect(access.subjects[0]!.stage.name).toBe('on_request');
    expect(access.auditValues?.kind).toBe('BooleanLiteral');
    expect(access.auditValues?.value).toBe(true);
  });

  it('settings: a word after a colon, and a list (vocabulary)', () => {
    const [path, , , , topic] = access.blocks;
    expect(
      path!.settings.map((s) => [
        s.kind,
        s.name.name,
        (s.value as AST.Identifier).name,
      ])
    ).toEqual([
      ['AccessSetting', 'platform', 'windows'],
      ['AccessSetting', 'path_case', 'insensitive'],
    ]);
    const vocabulary = topic!.settings[0]!;
    expect(vocabulary.name.name).toBe('vocabulary');
    expect(
      (vocabulary.value as readonly AST.StringLiteral[]).map(
        (item) => item.value
      )
    ).toEqual(['billing', 'security']);
  });

  it('a rule: effect, mode, clauses, resolver, name', () => {
    const write = access.blocks[0]!.rules[1]!;
    expect(write.kind).toBe('AccessRuleDeclaration');
    expect(write.effect).toBe('allow');
    expect(write.mode?.name).toBe('write');
    expect(write.clauses.map((c) => [c.kind, c.predicate.name])).toEqual([
      ['AccessClauseDeclaration', 'under'],
    ]);
    expect(write.resolver?.value).toBe('fs.realpath-inside-root');
    expect(write.name?.name).toBe('data_write');
    // `as` is a lexer keyword; the name after it is still read.
    expect(access.blocks[4]!.rules[0]!.name?.name).toBe('billing_only');
  });

  it('operands: string, list of strings, list of numbers and ranges, range, none', () => {
    const urlRule = access.blocks[1]!.rules[0]!;
    expect(urlRule.clauses.map((c) => c.operand?.kind)).toEqual([
      'StringLiteral',
      'AccessListOperand',
      'AccessListOperand',
    ]);
    const ports = urlRule.clauses[2]!.operand as AST.AccessListOperand;
    expect(ports.items.map((item) => item.kind)).toEqual([
      'NumberLiteral',
      'AccessRangeOperand',
    ]);
    const range = access.blocks[2]!.rules[0]!.clauses[0]!
      .operand as AST.AccessRangeOperand;
    expect([range.kind, range.min.value, range.max.value]).toEqual([
      'AccessRangeOperand',
      1024,
      65535,
    ]);
    const privateNets = access.blocks[1]!.rules[1]!.clauses[0]!;
    expect([privateNets.predicate.name, privateNets.operand]).toEqual([
      'private_networks',
      null,
    ]);
  });

  it('a resource block carries its namespace; topic, a lexer keyword, is a kind', () => {
    expect(access.blocks[3]!.namespace?.name).toBe('ticket');
    expect(access.blocks[0]!.namespace).toBeNull();
    expect(access.blocks[4]!.resource.name).toBe('topic');
  });

  it('a rule list separated by ";" and by newlines alike', () => {
    expect(access.blocks[2]!.rules.map((rule) => rule.effect)).toEqual([
      'allow',
      'deny',
    ]);
  });
});

describe('access stays a contextual word', () => {
  it('a property named access still parses as a property', () => {
    const persona = personaOf(
      'persona P {\n  intent: "x"\n  access: "public"\n}\n'
    );
    const property = persona.body.members.find(
      (m) =>
        m.kind === 'PropertyDeclaration' &&
        (m as AST.PropertyDeclaration).name.name === 'access'
    );
    expect(property).toBeDefined();
    expect(
      persona.body.members.some((m) => m.kind === 'PersonaAccessDeclaration')
    ).toBe(false);
  });
});

describe('what the grammar refuses, and says so', () => {
  it.each([
    [
      'a rule word that is not a predicate',
      'path { platform: posix  allow read inside "/x" }',
      /Expected a predicate/,
    ],
    [
      'a subject without verified_by',
      'subject: "scope.in"',
      /Expected verified_by/,
    ],
    [
      'a subject verifier that is not a string',
      'subject: verified_by scope on_request',
      /verifier identifier string/,
    ],
    [
      'resolve_with without a string',
      'path { platform: posix  allow read under "/x" resolve_with fs }',
      /resolver identifier string/,
    ],
    [
      'audit_values that is not a boolean',
      'audit_values: yes',
      /true or false/,
    ],
    [
      'a half-open range',
      'port { allow range 1024.. }',
      /upper bound of the range/,
    ],
  ])('%s', (_label, body, why) => {
    const errors = parseErrors(
      `persona P {\n  intent: "x"\n  access {\n    ${body}\n  }\n}\n`
    );
    expect(errors.join('\n')).toMatch(why);
  });
});

describe('pcl fmt keeps every rule what it was', () => {
  const strip = (node: unknown): unknown =>
    JSON.parse(
      JSON.stringify(node, (key, value) =>
        key === 'span' || key === 'raw' ? undefined : value
      )
    );

  it('format(source) parses to the same access tree, and is a fixed point', () => {
    const formatted = format(FULL);
    expect(strip(accessOf(formatted))).toEqual(strip(accessOf(FULL)));
    expect(format(formatted)).toBe(formatted);
  });

  it('never rewrites inside a string: URLs, Windows paths, IPv6 networks', () => {
    const source =
      'persona P {\n  intent: "x"\n  access {\n    url { allow cidr "fc00::/7"  allow one_of ["https://acme.com:8443/a=b"] }\n    endpoint { allow one_of ["db.internal:5432"] }\n  }\n}\n';
    const formatted = format(source);
    expect(formatted).toContain('"fc00::/7"');
    expect(formatted).toContain('"https://acme.com:8443/a=b"');
    expect(formatted).toContain('"db.internal:5432"');
    expect(strip(accessOf(formatted))).toEqual(strip(accessOf(source)));
  });
});
