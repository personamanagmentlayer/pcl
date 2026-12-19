/**
 * The handler behind `capability WriteFile` in ../agent.pcl.
 *
 * Reached only once `approval { capability WriteFile requester }` has
 * granted this exact call, and only with a `path` the `access { }` policy
 * already confined to `/srv/project/out`.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

interface WriteFileArguments {
  readonly path: string;
  readonly text: string;
}

interface WriteFileResult {
  readonly ok: boolean;
}

export default async function WriteFile(
  args: WriteFileArguments
): Promise<WriteFileResult> {
  await mkdir(dirname(args.path), { recursive: true });
  await writeFile(args.path, args.text, 'utf8');
  return { ok: true };
}
