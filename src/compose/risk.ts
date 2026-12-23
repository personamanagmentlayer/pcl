/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — risk classification, one reading for the analyzer and the runtime
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-030. A level is load-bearing: it **requires** controls (D23), it composes
 * upward (a team is at least its riskiest declared member, a child at least
 * its parent), and an `autonomous` persona — declared in the file **and**
 * allowed by the host — waives what the level requires, except the audit,
 * which records each waiver (D24).
 *
 * The level is never computed from what an entity can do (D22): the declared
 * level is authoritative, and an entity that declares none requires nothing
 * (D25).
 *
 * @module @pcl/compose/risk
 */

import type * as AST from '../ast';
import type { AccessPolicy } from '../access/policy';
import { kindPolicy } from '../access/policy';
import { resourceFields } from '../access/shape';
import type { ApprovalPolicy } from './approval';
import {
  RISK_LEVELS,
  RISK_REQUIREMENTS_BY_LEVEL,
  type RiskLevel,
  type RiskRequirement,
} from '../types';

/** A risk level as an entity runs under it. */
export interface DeclaredRisk {
  readonly level: RiskLevel;
  /** The spelling as written: `minimal` stays `minimal` in every artefact. */
  readonly written: string;
  readonly because: string | null;
  /** The ancestor that declared it, or null for the entity's own. */
  readonly from: string | null;
}

/** The `risk:` members an entity declares itself, in order. */
export function riskDeclarations(
  members: readonly AST.ASTNode[]
): readonly AST.RiskDeclaration[] {
  return members.filter(
    (member): member is AST.RiskDeclaration => member.kind === 'RiskDeclaration'
  );
}

/**
 * The level one entity declares itself, or null — none declared, or one the
 * analyzer refuses (an unknown spelling, `unacceptable`). The runtime reads
 * an unparseable level as absent only for an analysed program; an unanalysed
 * one is refused at load (`refusedRisk`).
 */
export function ownRisk(
  members: readonly AST.ASTNode[],
  from: string | null = null
): DeclaredRisk | null {
  const declared = riskDeclarations(members)[0];
  if (!declared || declared.level === null) return null;
  const because = declared.because?.value.trim() ?? '';
  return {
    level: declared.level,
    written: declared.written.name,
    because: because === '' ? null : because,
    from,
  };
}

/** Why the `risk:` members of one entity mean nothing, or null. */
export function refusedRisk(members: readonly AST.ASTNode[]): string | null {
  const declared = riskDeclarations(members);
  if (declared.length === 0) return null;
  if (declared.length > 1) return 'risk is declared twice';
  const only = declared[0]!;
  if (only.level === null) {
    return `"${only.written.name}" is not a risk level`;
  }
  if (only.because !== null && only.because.value.trim() === '') {
    return 'because is empty';
  }
  return null;
}

export function riskRank(level: RiskLevel): number {
  return RISK_LEVELS.indexOf(level);
}

/** The highest of `levels`, or null when none is declared. */
export function highestRisk(
  levels: readonly (RiskLevel | null)[]
): RiskLevel | null {
  let highest: RiskLevel | null = null;
  for (const level of levels) {
    if (
      level !== null &&
      (highest === null || riskRank(level) > riskRank(highest))
    ) {
      highest = level;
    }
  }
  return highest;
}

/** `autonomous: "reason"` — declared only on the persona itself. */
export type Autonomy =
  | { readonly state: 'declared'; readonly reason: string }
  | { readonly state: 'malformed' };

/**
 * What a persona's own `autonomous` property says, or null. Never inherited:
 * the waiver is one of two keys, and a key is turned by the file that runs,
 * not by an ancestor (ADR-030 D24).
 */
export function ownAutonomy(decl: AST.PersonaDeclaration): Autonomy | null {
  const declared = decl.body.members.filter(
    (member): member is AST.PropertyDeclaration =>
      member.kind === 'PropertyDeclaration' &&
      (member as AST.PropertyDeclaration).name.name === 'autonomous'
  );
  if (declared.length === 0) return null;
  const value = declared[0]!.initializer;
  if (declared.length > 1 || value?.kind !== 'StringLiteral') {
    return { state: 'malformed' };
  }
  const reason = (value as AST.StringLiteral).value.trim();
  return reason === '' ? { state: 'malformed' } : { state: 'declared', reason };
}

/** What can be read about a persona to decide its requirements. */
export interface RiskFacts {
  readonly because: boolean;
  readonly approval: boolean;
  readonly lock: boolean;
  readonly verify: boolean;
  /** Known at load only; the analyzer passes null. */
  readonly audit: boolean | null;
  readonly signature: boolean | null;
}

/**
 * The requirements of `level` that `facts` leave unmet, in the closed order
 * of `RISK_REQUIREMENTS_BY_LEVEL`. A fact that is null is not known in this
 * phase and is not reported here.
 */
export function unmetRequirements(
  level: RiskLevel,
  facts: RiskFacts
): readonly RiskRequirement[] {
  return RISK_REQUIREMENTS_BY_LEVEL[level].filter(
    (requirement) => facts[requirement] === false
  );
}

/** What each requirement asks, for a diagnostic that names the fix. */
export const REQUIREMENT_FIX: Readonly<Record<RiskRequirement, string>> = {
  because: 'write the reason: risk: high because "…"',
  audit: 'configure an audit log on the runtime (createRuntime({ audit }))',
  approval:
    'declare approval { capability X within … } for each capability that writes to a governed resource',
  lock: 'declare lock: "…"',
  verify: 'declare a verify { } contract',
  signature:
    'sign the persona (pcl sign) and load it with createRuntime({ signatures, trustedSigners }), or --signatures <file.sig> --trusted-signer <label>=<public-key.pem>',
};

/**
 * The capabilities whose call a level from `high` up puts under human
 * approval and that `approvals` leaves ungated (ADR-030 D23, ADR-031).
 *
 * "A write" is every governed argument except `Path<read>` and `Topic`: a
 * URL, an endpoint or a resource may carry an effect, and PCL cannot tell a
 * GET from a POST — so it asks, fail-closed. A capability is gated by a
 * `capability` entry naming it, or by `rule` entries naming every `allow`
 * rule that can admit its write arguments: both stop the effect before it
 * happens.
 */
export function ungatedWrites(
  capabilities: readonly AST.CapabilityDeclaration[],
  access: AccessPolicy | null,
  approvals: ApprovalPolicy | null
): readonly string[] {
  const entries = approvals?.entries ?? [];
  const gated = (kind: 'capability' | 'rule', target: string): boolean =>
    entries.some((entry) => entry.kind === kind && entry.target === target);
  const out: string[] = [];
  for (const decl of capabilities) {
    const writes = resourceFields(decl).filter(
      (field) =>
        !(field.kind === 'path' && field.mode === 'read') &&
        field.kind !== 'topic'
    );
    if (writes.length === 0 || gated('capability', decl.id.name)) continue;
    const byRules = writes.every((field) => {
      const block =
        access === null
          ? null
          : kindPolicy(access, field.kind, field.namespace);
      const allows = (block?.rules ?? []).filter(
        (rule) =>
          rule.effect === 'allow' &&
          (field.kind !== 'path' || rule.mode === null || rule.mode !== 'read')
      );
      return (
        allows.length > 0 && allows.every((rule) => gated('rule', rule.name))
      );
    });
    if (!byRules) out.push(decl.id.name);
  }
  return out;
}

/**
 * Qualified names of the personas a program declares `autonomous`, modules
 * included — the runtime's two-key check, and the command language's
 * refusal: an autonomous persona is loaded by the host, never by a command.
 */
export function autonomousPersonasIn(
  statements: readonly AST.Statement[],
  namespace = ''
): string[] {
  const out: string[] = [];
  for (const statement of statements) {
    if (statement.kind === 'PersonaDeclaration') {
      const decl = statement as AST.PersonaDeclaration;
      if (ownAutonomy(decl) !== null) {
        out.push(
          namespace === '' ? decl.id.name : `${namespace}::${decl.id.name}`
        );
      }
    } else if (statement.kind === 'ModuleDeclaration') {
      const module = statement as AST.ModuleDeclaration;
      const name = module.id.name;
      out.push(
        ...autonomousPersonasIn(
          module.body,
          namespace === '' ? name : `${namespace}::${name}`
        )
      );
    }
  }
  return out;
}
