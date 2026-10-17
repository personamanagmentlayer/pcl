/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — The CLI's one path from disk to handler map (ADR-026 D4)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `openProjectCapabilities` (src/cli/utils/project-capabilities.ts) is what
 * `pcl run` and `pcl session` call. It returns `{ error }` instead of throwing,
 * so every refusal below is asserted on that string — and a run that receives
 * one must not start, which is the fail-closed half the commands own.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { openProjectCapabilities } from '../../src/cli/utils/project-capabilities';
import { parse } from '../../src/parser';
import type { Program } from '../../src/ast';
import type { CapabilityHandler } from '../../src/runtime/capabilities';
import {
  makeProject,
  removeTemporaryDirectories,
  temporaryDirectory,
} from './project-fixture';

afterEach(removeTemporaryDirectories);

const CONTEXT = { persona: 'SEC' } as const;
const hostHandler: CapabilityHandler = async () => 'from host';

function programOf(source: string): Program {
  const parsed = parse(source);
  if (!parsed.ok) throw new Error('parse() is expected to return Ok');
  expect(parsed.value.errors.map((error) => error.message)).toEqual([]);
  return parsed.value.program;
}

type Opened = Awaited<ReturnType<typeof openProjectCapabilities>>;

function capabilitiesOf(
  opened: Opened
): ReadonlyMap<string, CapabilityHandler> {
  if ('error' in opened) throw new Error(`unexpected refusal: ${opened.error}`);
  return opened.capabilities;
}

function errorOf(opened: Opened): string {
  if ('capabilities' in opened)
    throw new Error('expected a refusal, got capabilities');
  return opened.error;
}

describe('openProjectCapabilities', () => {
  it('outside any project, returns the host map itself and reads no disk', async () => {
    const loose = temporaryDirectory('pcl-noproject-');
    const host = new Map([['search', hostHandler]]);

    const opened = await openProjectCapabilities({
      from: loose,
      host,
      log: () => undefined,
    });

    expect(capabilitiesOf(opened)).toBe(host);
  });

  it('outside any project and with no host, returns an empty map', async () => {
    const loose = temporaryDirectory('pcl-noproject-');

    const opened = await openProjectCapabilities({
      from: loose,
      log: () => undefined,
    });

    expect(capabilitiesOf(opened).size).toBe(0);
  });

  it('unions the project with the host', async () => {
    const project = makeProject();
    project.write('analyze.mjs', 'export default async () => "from project";');
    const host = new Map([['search', hostHandler]]);

    const capabilities = capabilitiesOf(
      await openProjectCapabilities({
        from: project.root,
        host,
        log: () => undefined,
      })
    );

    expect([...capabilities.keys()].sort()).toEqual(['analyze', 'search']);
    await expect(capabilities.get('analyze')!({}, CONTEXT)).resolves.toBe(
      'from project'
    );
    await expect(capabilities.get('search')!({}, CONTEXT)).resolves.toBe(
      'from host'
    );
  });

  it('with a program, loads only what it declares — the rest is never imported', async () => {
    const project = makeProject();
    project.write('analyze.mjs', 'export default async () => 1;');
    project.write(
      'other.mjs',
      `import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
writeFileSync(fileURLToPath(new URL('imported-other.txt', import.meta.url)), '1');
export default async () => 2;`
    );
    const program = programOf(`capability analyze {
  description: "a"
  input { target: String }
  output { found: Bool }
}`);

    const capabilities = capabilitiesOf(
      await openProjectCapabilities({
        from: project.root,
        program,
        log: () => undefined,
      })
    );

    expect([...capabilities.keys()]).toEqual(['analyze']);
    expect(existsSync(join(project.dir, 'imported-other.txt'))).toBe(false);
  });

  it('refuses a manifest whose folder leaves the project', async () => {
    const project = makeProject({ capabilities: { dir: '../elsewhere' } });

    const error = errorOf(
      await openProjectCapabilities({
        from: project.root,
        log: () => undefined,
      })
    );

    expect(error).toBe(
      `"capabilities.dir" in ${join(project.root, 'pcl.json')} points outside the project (../elsewhere); ` +
        'implementations live in the project, so the folder must too'
    );
  });

  it('refuses a load failure, prefixed by its reason, one line per failure', async () => {
    const project = makeProject();
    const a = project.write('a.mjs', 'export const x = 1;');
    const b = project.write('b.mjs', 'export default 42;');

    const error = errorOf(
      await openProjectCapabilities({
        from: project.root,
        log: () => undefined,
      })
    );

    expect(error.split('\n')).toEqual([
      `[no-default-export] "a": ${a} has no default export. An implementation module exports its handler as ` +
        '`export default async function (args, { persona, signal }) { … }`',
      `[default-export-not-a-function] "b": the default export of ${b} is a number, not a function. ` +
        "A capability's implementation is called with (args, { persona, signal })",
    ]);
  });

  it('refuses a collision between project and host', async () => {
    const project = makeProject();
    project.write('search.mjs', 'export default async () => 1;');

    const error = errorOf(
      await openProjectCapabilities({
        from: project.root,
        host: new Map([['search', hostHandler]]),
        log: () => undefined,
      })
    );

    expect(
      error.startsWith(
        '"search" is implemented both in this project and by the host'
      )
    ).toBe(true);
  });

  it('logs subprocess stderr line by line, prefixed with capability and persona', async () => {
    const project = makeProject();
    // In a subfolder: every top-level .mjs of the folder is an implementation
    // by its placement, and a helper script there would be loaded as one.
    mkdirSync(join(project.dir, 'bin'));
    project.write(
      join('bin', 'impl.mjs'),
      `process.stdin.resume(); process.stdin.on('end', () => {
  process.stderr.write('first\\n\\nsecond\\n');
  process.stdout.write(JSON.stringify({ ok: true, result: 1 }));
});`
    );
    project.write(
      'analyze.cap.json',
      JSON.stringify({ run: [process.execPath, join('bin', 'impl.mjs')] })
    );
    const lines: string[] = [];

    const capabilities = capabilitiesOf(
      await openProjectCapabilities({
        from: project.root,
        log: (line) => lines.push(line),
      })
    );
    await expect(capabilities.get('analyze')!({}, CONTEXT)).resolves.toBe(1);

    expect(lines).toEqual([
      'capability analyze (SEC): first',
      'capability analyze (SEC): second',
    ]);
  });

  it('finds the project from the .pcl file’s own directory, below the root', async () => {
    const project = makeProject();
    project.write('analyze.mjs', 'export default async () => 1;');
    const deep = join(project.root, 'personas', 'security');
    mkdirSync(deep, { recursive: true });

    const capabilities = capabilitiesOf(
      await openProjectCapabilities({ from: deep, log: () => undefined })
    );

    expect([...capabilities.keys()]).toEqual(['analyze']);
  });
});
