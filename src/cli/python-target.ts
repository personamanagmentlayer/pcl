/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — What `pcl gen -t python` and `pcl build` tell the Python target
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The module's name and the entry file it states, derived once for both
 * commands (ADR-073 D5 amended):
 *
 * - the name is the stem of the output file (`-o app.py` → `app`), else of
 *   the source file — refused when it is not a Python identifier
 *   (`E_CODEGEN_005`), never rewritten into one;
 * - the entry is the source file relative to its project root (`pcl.json`),
 *   `/`-separated — the file a host hands the engine — or its file name when
 *   it sits in no project.
 *
 * @module @pcl/cli/python-target
 */

import { basename, dirname } from 'node:path';
import { projectRelative, projectRootOf } from '../loader/project-file';
import {
  pythonModuleName,
  type PythonTargetOptions,
} from '../codegen/targets/python';

export function pythonTargetOptions(
  sourceFile: string,
  outputFile: string | undefined
): PythonTargetOptions {
  const module = pythonModuleName(outputFile ?? sourceFile);
  const project = projectRootOf(dirname(sourceFile));
  const entry = project.ok
    ? projectRelative(project.root, sourceFile)
    : basename(sourceFile);
  return { module, entry };
}
