/**
 * The handler behind `capability ReadFile` in ../agent.pcl.
 *
 * `path` has already been validated against the `access { path { } }` policy
 * before this runs: a value outside `/srv/project` or inside `.git` never
 * reaches here, and the string received is the canonicalised one, not the
 * one the model wrote.
 */
import { readFile } from 'node:fs/promises';

interface ReadFileArguments {
  readonly path: string;
}

interface ReadFileResult {
  readonly text: string;
}

export default async function ReadFile(
  args: ReadFileArguments
): Promise<ReadFileResult> {
  const text = await readFile(args.path, 'utf8');
  return { text };
}
