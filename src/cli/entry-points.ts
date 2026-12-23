/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — A package's entry points (ADR-078)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `main` and the `personas` / `teams` / `workflows` / `skills` lists of a
 * `pcl.json` say what a package exposes. `pcl build` refuses a list that names
 * a declaration it does not build, of another kind, or not exported (D4);
 * `pcl registry create` publishes only an entry point of a project that
 * declares any (D5).
 *
 * @module @pcl/cli/entry-points
 */

import { resolve } from 'node:path';
import type * as AST from '../ast';
import {
  ENTRY_POINT_FIELDS,
  ENTRY_POINT_KIND,
  type EntryPointField,
  type PCLPackage,
} from '../build/package-format.js';
import { indexProgramScopes } from '../compose/scope';
import { readSourceText } from '../loader/project-file';
import { parse } from '../parser';

/** The declaration kind each list names. */
const DECLARATION_OF: Readonly<Record<EntryPointField, string>> = {
  personas: 'PersonaDeclaration',
  teams: 'TeamDeclaration',
  workflows: 'WorkflowDeclaration',
  skills: 'SkillDeclaration',
};

/** The list an artifact of a declaration kind is published from. */
export function entryFieldOf(kind: string): EntryPointField | null {
  for (const field of ENTRY_POINT_FIELDS) {
    if (DECLARATION_OF[field] === kind) return field;
  }
  return null;
}

/** True when the manifest declares `main` or any entry-point list. */
export function declaresEntryPoints(pkg: PCLPackage): boolean {
  return (
    pkg.main !== undefined ||
    ENTRY_POINT_FIELDS.some((field) => pkg[field] !== undefined)
  );
}

interface Declared {
  readonly file: string;
  readonly kind: string;
  readonly exported: boolean;
}

/**
 * What is wrong with the entry points of `pkg`, given the files `pcl build`
 * builds (absolute paths): one sentence each, empty when nothing is.
 *
 * A list names exported declarations of a `.pcl` file — a YAML, JSON or
 * Markdown persona has no export (ADR-037 D2). A file that does not parse is
 * not read here: the build reports it.
 */
export function entryPointProblems(
  pkg: PCLPackage,
  root: string,
  files: readonly string[],
  display: (file: string) => string
): string[] {
  const problems: string[] = [];
  const built = new Set(files.map((file) => resolve(file)));

  if (pkg.main !== undefined) {
    const main = resolve(root, pkg.main);
    if (!built.has(main)) {
      problems.push(
        `main "${pkg.main}" is not a file pcl build builds: create it, or include it (build.srcDir, build.include)`
      );
    }
  }

  if (!ENTRY_POINT_FIELDS.some((field) => pkg[field] !== undefined)) {
    return problems;
  }

  const declared = new Map<string, Declared[]>();
  for (const file of built) {
    if (!file.endsWith('.pcl')) continue;
    const parsed = parse(readSourceText(file), { source: file });
    if (!parsed.ok || parsed.value.errors.length > 0) continue;
    const scope = indexProgramScopes(parsed.value.program.statements).file;
    for (const name of scope.names()) {
      const entry = scope.own(name)!;
      const kind = (entry.declaration as AST.Statement).kind;
      declared.set(name, [
        ...(declared.get(name) ?? []),
        { file, kind, exported: entry.exported },
      ]);
    }
  }

  for (const field of ENTRY_POINT_FIELDS) {
    const wantedKind = DECLARATION_OF[field];
    const noun = ENTRY_POINT_KIND[field];
    for (const name of pkg[field] ?? []) {
      const found = declared.get(name) ?? [];
      const ofKind = found.filter((d) => d.kind === wantedKind);
      if (ofKind.length === 0) {
        problems.push(
          found.length === 0
            ? `${field} lists "${name}", which no file pcl build builds declares`
            : `${field} lists "${name}", which ${display(found[0]!.file)} declares as a ${kindNoun(found[0]!.kind)}, not a ${noun}`
        );
        continue;
      }
      if (ofKind.length > 1) {
        problems.push(
          `${field} lists "${name}", which ${ofKind.map((d) => display(d.file)).join(' and ')} both declare: an entry point is one declaration`
        );
        continue;
      }
      if (!ofKind[0]!.exported) {
        problems.push(
          `${field} lists "${name}", which ${display(ofKind[0]!.file)} does not export: write export ${noun} ${name}, or remove it from ${field}`
        );
      }
    }
  }
  return problems;
}

/**
 * Why a file whose primary declaration is `kind` `name` is not an entry
 * point of `pkg` (D5), or null when it is — or when the manifest declares no
 * entry point at all.
 */
export function notAnEntryPoint(
  pkg: PCLPackage,
  root: string,
  file: string,
  kind: string,
  name: string
): string | null {
  if (!declaresEntryPoints(pkg)) return null;
  if (pkg.main !== undefined && resolve(root, pkg.main) === resolve(file)) {
    return null;
  }
  const field = entryFieldOf(kind);
  if (field !== null && (pkg[field] ?? []).includes(name)) return null;
  return field === null
    ? `${name} is not an entry point of the package ${pkg.name}: a ${kindNoun(kind)} is not published from it`
    : `${name} is not an entry point of the package ${pkg.name}: add "${name}" to ${field} in pcl.json, or publish its main file`;
}

function kindNoun(kind: string): string {
  return kind.replace(/Declaration$/, '').toLowerCase();
}
