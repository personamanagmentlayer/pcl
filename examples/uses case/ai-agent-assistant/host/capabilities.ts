/**
 * What the three declared capabilities actually run.
 *
 * The PCL file carries the shapes; these are the implementations, and the
 * runtime is the only thing that connects them. What the handlers do **not**
 * do is as important as what they do:
 *
 *   - they never re-validate the argument shape. The runtime refused a missing
 *     field, a wrong type and an unknown field before calling, and coerced
 *     nothing (ADR-013 D2), so a cast below states a fact rather than creating
 *     one.
 *   - they never sanitise their return for the prompt. The runtime validates
 *     it against the declared `output`, then sanitises, truncates, escapes and
 *     delimits it (ADR-013 D5). A handler doing it again would be a second,
 *     differently-wrong definition of the same thing.
 *   - they *do* re-check the path's containment once more (`host/project.ts`,
 *     `resolveInsideProject`): `assistant.pcl`'s own `access { path { } }`
 *     block already governed the argument by the time it reaches here (ADR-015),
 *     so this is defense in depth against a link swapped since that decision
 *     (TOCTOU), not the only guard it once was.
 */

import type { CapabilityHandler } from '../../../../src/runtime/capabilities.js';
import { deleteProjectFile, listProject, readProjectFile } from './project.js';

export function createCapabilities(): Map<string, CapabilityHandler> {
  const list: CapabilityHandler = async (args) => {
    const listing = listProject(args.directory as string);
    return { entries: [...listing.entries], truncated: listing.truncated };
  };

  const read: CapabilityHandler = async (args) => {
    const file = readProjectFile(args.path as string);
    return { content: file.content, bytes: file.bytes };
  };

  const remove: CapabilityHandler = async (args) => ({
    deleted: deleteProjectFile(args.path as string),
  });

  return new Map<string, CapabilityHandler>([
    ['ListProjectFiles', list],
    ['ReadProjectFile', read],
    ['DeleteProjectFile', remove],
  ]);
}
