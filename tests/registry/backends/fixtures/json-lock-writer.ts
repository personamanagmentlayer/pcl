/**
 * A separate process writing one JSON-file registry: `json-file-processes.test.ts`
 * runs several of these at once against the same file.
 *
 * argv: <file> <prefix> <count>. Exits 0 when every create succeeded, 1
 * otherwise, printing the failures on stderr.
 */

import { JSONFileBackend } from '../../../../src/registry/backends/json-file';
import { ArtifactType } from '../../../../src/registry/interfaces';

const [filePath, prefix, count] = process.argv.slice(2);

async function main(): Promise<number> {
  const backend = new JSONFileBackend({
    filePath: filePath!,
    lockTimeoutMs: 60_000,
  });
  const connected = await backend.connect();
  if (!connected.ok) {
    console.error(connected.error.message);
    return 1;
  }
  const failures: string[] = [];
  for (let i = 0; i < Number(count); i++) {
    const created = await backend.create({
      type: ArtifactType.PERSONA,
      metadata: {
        name: `${prefix}-${i}`,
        slug: `${prefix}-${i}`,
        version: '1.0.0',
        tags: [],
      },
      source: `persona P${i} {}`,
      stats: { downloads: 0, stars: 0, views: 0 },
      published: false,
      deleted: false,
    });
    if (!created.ok) failures.push(created.error.message);
  }
  await backend.disconnect();
  if (failures.length > 0) {
    console.error(failures.join('\n'));
    return 1;
  }
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  }
);
