/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Project capability implementations (ADR-026 D4, D6, D7)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `capability` and `fn` declare a **shape**; this module is where the shape
 * meets the code that honours it, when that code lives in the project rather
 * than in the host application.
 *
 * | file                   | what it decides                                  |
 * | ---------------------- | ------------------------------------------------ |
 * | `project-resolver.ts`  | declared name → file, confined to the folder     |
 * | `esm-loader.ts`        | `.ts/.js/.mjs` → handler, every defect at load   |
 * | `subprocess.ts`        | `.cap.json` → bounded stdio protocol             |
 * | `load.ts`              | the folder → the map the runtime is given        |
 * | `declared-names.ts`    | which names a parsed program actually declares    |
 * | `errors.ts`            | one closed taxonomy of refusals and failures     |
 *
 * PCL still mediates and never executes a model call here; what it executes is
 * a process the **project** named, through one protocol, under two bounds. The
 * division of ADR-013 is unchanged: the host runs, PCL governs.
 *
 * @module @pcl/capabilities
 */

export {
  CapabilityImplementationError,
  type CapabilityImplementationFailure,
} from './errors';
export {
  implementationsFrom,
  projectAnalysisOptions,
  type AnalysisImplementations,
} from './analysis-resolver';
export {
  declaredCapabilityNames,
  declaredMergeStrategyNames,
  declaredResolverIds,
} from './declared-names';
export { loadEsmCapability } from './esm-loader';
export {
  loadProjectCapabilities,
  loadProjectResolvers,
  unionCapabilities,
  type ProjectResolverLoad,
  type CapabilityLoadFailure,
  type ProjectCapabilityLoad,
} from './load';
export {
  createProjectCapabilityResolver,
  implementationKindOf,
  ProjectCapabilityResolver,
  resolveImplementationDir,
  RESOLVER_FILE_INFIX,
  ESM_IMPLEMENTATION_EXTENSIONS,
  SUBPROCESS_DESCRIPTOR_SUFFIX,
  type ImplementationKind,
} from './project-resolver';
export {
  createSubprocessCapability,
  readSubprocessDescriptor,
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_SUBPROCESS_TIMEOUT_MS,
  type SubprocessDescriptor,
} from './subprocess';
