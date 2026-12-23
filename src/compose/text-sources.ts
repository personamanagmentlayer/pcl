/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — `const X from "./x.md"`: the program with every text read (ADR-066 D1)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * As parsed, a `const … from` has no value: the parser reads no file. This
 * is the one place it receives one — the file's text as a string literal,
 * spanned on the reference, with the file and digest it came from — before
 * anything folds a value. The analyzer calls it (and reports what could not
 * be read), the loader calls it to build the program the runtime and the
 * targets receive, and both hand it the same resolver, which reads each file
 * once.
 *
 * Nothing here reads a disk: the resolver does, and without one every
 * reference is refused (E_SEMANTIC_186).
 *
 * @module @pcl/compose/text-sources
 */

import type * as AST from '../ast';
import type { TextSourceResolver } from '../semantic';
import type { PinnedTableKind } from './pinned-table';
import { ErrorCode, type ErrorCodeType, type Span } from '../types';
import { derivedProgram } from './analysed';

export interface TextSourceProblem {
  readonly code: ErrorCodeType;
  readonly severity: 'error' | 'warning';
  readonly message: string;
  readonly suggestion: string;
  readonly span: Span;
}

export interface ExpandedTextSources {
  /** The program, every readable `const … from` given its text. */
  readonly program: AST.Program;
  readonly problems: readonly TextSourceProblem[];
  /** Whether the program names any file text at all. */
  readonly any: boolean;
}

/**
 * `program` with every `const X from "…"` the resolver can read given its
 * text. A reference that cannot be read keeps `value: null` and is reported;
 * the fold refuses such a declaration, so it never reaches a prompt.
 */
export function expandTextSources(
  program: AST.Program,
  resolver: TextSourceResolver | undefined
): ExpandedTextSources {
  const problems: TextSourceProblem[] = [];
  let any = false;

  const constant = (decl: AST.ConstDeclaration): AST.ConstDeclaration => {
    const source = decl.source;
    if (source === null || decl.value !== null) return decl;
    any = true;
    const specifier = source.specifier.value;
    if (resolver === undefined) {
      problems.push({
        code: ErrorCode.SEMANTIC_TEXT_SOURCE_UNRESOLVED,
        severity: 'error',
        message: `const ${decl.id.name} reads "${specifier}", and this program has no project to read it from`,
        suggestion:
          'A text is read from the project the file sits in: check or run the file from its project (pcl check, pcl run). A signed, published, installed or checked artefact cannot read one',
        span: source.specifier.span,
      });
      return decl;
    }
    const resolution = resolver.resolve(specifier, 'text', decl.span.source);
    if (!resolution.ok) {
      problems.push({
        code: resolution.code,
        severity: 'error',
        message: `const ${decl.id.name}: ${resolution.message}`,
        suggestion: resolution.suggestion,
        span: source.specifier.span,
      });
      return decl;
    }
    const read = resolution.text;
    if (read.relativeLinkLines.length > 0) {
      const lines = read.relativeLinkLines;
      problems.push({
        code: ErrorCode.SEMANTIC_TEXT_SOURCE_LINKS_NOT_FOLLOWED,
        severity: 'warning',
        message: `${lines.length} relative link${lines.length === 1 ? '' : 's'} in ${read.file} (line${lines.length === 1 ? '' : 's'} ${lines.slice(0, 10).join(', ')}${lines.length > 10 ? ', …' : ''}) ${lines.length === 1 ? 'is' : 'are'} not followed: the linked files are not in the prompt`,
        suggestion:
          'Include each text the persona needs with its own const … from "./…md"; a link is only text to the model',
        span: source.specifier.span,
      });
    }
    const value: AST.StringLiteral = {
      kind: 'StringLiteral',
      value: read.text,
      raw: JSON.stringify(read.text),
      span: source.specifier.span,
    };
    return {
      ...decl,
      value,
      source: { ...source, file: read.file, digest: read.digest },
    };
  };

  /**
   * A pinned table (ADR-067 D1) given the text of its file, through the same
   * reader as a text: read once, judged against its pin by whoever reads it
   * next (`readPinnedTable`), never parsed here.
   */
  const table = (
    reference: AST.PinnedTableReference
  ): AST.PinnedTableReference => {
    if (reference.text !== null) return reference;
    any = true;
    const path = reference.path.value;
    if (resolver === undefined) {
      problems.push({
        code: ErrorCode.SEMANTIC_PINNED_TABLE_UNRESOLVED,
        severity: 'error',
        message: `table("${path}") is read from a project, and this program has none to read it from`,
        suggestion:
          'A pinned table is read from the project the file sits in: check or run the file from its project (pcl check, pcl run)',
        span: reference.path.span,
      });
      return reference;
    }
    const resolution = resolver.resolve(path, 'table', reference.span.source);
    if (!resolution.ok) {
      problems.push({
        code: resolution.code,
        severity: 'error',
        message: `table("${path}"): ${resolution.message}`,
        suggestion: resolution.suggestion,
        span: reference.path.span,
      });
      return reference;
    }
    return {
      ...reference,
      text: resolution.text.text,
      file: resolution.text.file,
    };
  };

  const personaMembers = (
    members: readonly AST.PersonaMember[]
  ): readonly AST.PersonaMember[] => {
    let changed = false;
    const out = members.map((member): AST.PersonaMember => {
      if (member.kind === 'ConstDeclaration') {
        const next = constant(member);
        if (next !== member) changed = true;
        return next;
      }
      if (
        member.kind === 'PersonaProvidersDeclaration' &&
        member.route?.value.kind === 'PinnedTableReference'
      ) {
        const read = table(member.route.value);
        if (read === member.route.value) return member;
        changed = true;
        return { ...member, route: { ...member.route, value: read } };
      }
      if (member.kind === 'PersonaCalibrationDeclaration') {
        const read = table(member.table);
        if (read === member.table) return member;
        changed = true;
        return { ...member, table: read };
      }
      return member;
    });
    return changed ? out : members;
  };

  const teamMembers = (
    members: readonly AST.TeamMember[]
  ): readonly AST.TeamMember[] => {
    let changed = false;
    const out = members.map((member): AST.TeamMember => {
      if (member.kind !== 'TeamWeightsTableDeclaration') return member;
      const read = table(member.table);
      if (read === member.table) return member;
      changed = true;
      return { ...member, table: read };
    });
    return changed ? out : members;
  };

  const statement = (node: AST.Statement): AST.Statement => {
    switch (node.kind) {
      case 'ConstDeclaration':
        return constant(node as AST.ConstDeclaration);
      case 'ExportDeclaration': {
        const decl = node as AST.ExportDeclaration;
        if (decl.declaration === null) return decl;
        const inner = statement(decl.declaration);
        return inner === decl.declaration
          ? decl
          : { ...decl, declaration: inner };
      }
      case 'ModuleDeclaration': {
        const decl = node as AST.ModuleDeclaration;
        const body = statements(decl.body);
        return body === decl.body ? decl : { ...decl, body };
      }
      case 'PersonaDeclaration': {
        const decl = node as AST.PersonaDeclaration;
        const members = personaMembers(decl.body.members);
        return members === decl.body.members
          ? decl
          : { ...decl, body: { ...decl.body, members } };
      }
      case 'TeamDeclaration': {
        const decl = node as AST.TeamDeclaration;
        const members = teamMembers(decl.body.members);
        return members === decl.body.members
          ? decl
          : { ...decl, body: { ...decl.body, members } };
      }
      default:
        return node;
    }
  };

  const statements = (
    list: readonly AST.Statement[]
  ): readonly AST.Statement[] => {
    let changed = false;
    const out = list.map((node) => {
      const next = statement(node);
      if (next !== node) changed = true;
      return next;
    });
    return changed ? out : list;
  };

  const next = statements(program.statements);
  return {
    program:
      next === program.statements
        ? program
        : // Each text the analysis's resolver read (ADR-080 C3).
          derivedProgram(program, next as AST.Statement[]),
    problems,
    any,
  };
}

/** One `table("…", sha256: "…")` a program writes, and what it is read as. */
export interface PinnedTableSite {
  /** The path as written, relative to the `.pcl`. */
  readonly path: string;
  /** The pin as written. */
  readonly sha256: string;
  readonly kind: PinnedTableKind;
}

/**
 * Every pinned `table("…")` `program` writes, as written (ADR-067 D1), with
 * its pin and its kind — for the surfaces that carry tables with a source
 * rather than read them from a project: `pcl registry create` embeds each,
 * `pcl install` writes and checks each (ADR-067 D12).
 */
export function pinnedTableReferencesOf(
  program: AST.Program
): PinnedTableSite[] {
  const found: PinnedTableSite[] = [];
  const site = (
    reference: AST.PinnedTableReference,
    kind: PinnedTableKind
  ): void => {
    found.push({
      path: reference.path.value,
      sha256: reference.sha256.value,
      kind,
    });
  };
  const visit = (node: AST.Statement): void => {
    switch (node.kind) {
      case 'ExportDeclaration': {
        const decl = node as AST.ExportDeclaration;
        if (decl.declaration !== null) visit(decl.declaration);
        return;
      }
      case 'ModuleDeclaration':
        for (const inner of (node as AST.ModuleDeclaration).body) visit(inner);
        return;
      case 'PersonaDeclaration':
        for (const member of (node as AST.PersonaDeclaration).body.members) {
          if (
            member.kind === 'PersonaProvidersDeclaration' &&
            member.route?.value.kind === 'PinnedTableReference'
          ) {
            site(member.route.value, 'route');
          }
          if (member.kind === 'PersonaCalibrationDeclaration') {
            site(member.table, 'calibration');
          }
        }
        return;
      case 'TeamDeclaration':
        for (const member of (node as AST.TeamDeclaration).body.members) {
          if (member.kind === 'TeamWeightsTableDeclaration') {
            site(member.table, 'weights');
          }
        }
        return;
      default:
        return;
    }
  };
  for (const statement of program.statements) visit(statement);
  return found;
}

/**
 * Every `const X from "…"` reference `program` writes, as written — for a
 * surface with no project to read them from, which refuses the program
 * rather than install or sign text it does not hold (ADR-066 D2, D8).
 */
export function textReferencesOf(program: AST.Program): string[] {
  const found: string[] = [];
  const visit = (node: AST.Statement): void => {
    switch (node.kind) {
      case 'ConstDeclaration': {
        const decl = node as AST.ConstDeclaration;
        if (decl.source !== null) found.push(decl.source.specifier.value);
        return;
      }
      case 'ExportDeclaration': {
        const decl = node as AST.ExportDeclaration;
        if (decl.declaration !== null) visit(decl.declaration);
        return;
      }
      case 'ModuleDeclaration':
        for (const inner of (node as AST.ModuleDeclaration).body) visit(inner);
        return;
      case 'PersonaDeclaration':
        for (const member of (node as AST.PersonaDeclaration).body.members) {
          if (member.kind === 'ConstDeclaration' && member.source !== null) {
            found.push(member.source.specifier.value);
          }
        }
        return;
      default:
        return;
    }
  };
  for (const statement of program.statements) visit(statement);
  return found;
}
