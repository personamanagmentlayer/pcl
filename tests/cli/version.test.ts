/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL CLI — version and help flags
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The version used to be a string pinned in the source ('1.0.0-alpha') while the
 * package was at 26.x, so `pcl version` reported something no release ever had —
 * and `pcl --version` printed the help instead, because an argument starting
 * with "-" never becomes the command. Both are what a user quotes in a bug
 * report, so both are checked against the manifest by running the real CLI.
 */

import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = resolve(ROOT, 'src/cli/index.ts');
const VERSION = (
  JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8')) as {
    version: string;
  }
).version;

async function cli(...args: string[]) {
  const { stdout, stderr } = await run(
    process.execPath,
    [resolve(ROOT, 'node_modules/tsx/dist/cli.mjs'), CLI, ...args],
    { cwd: ROOT, maxBuffer: 4 * 1024 * 1024 }
  );
  return `${stdout}${stderr}`;
}

describe('pcl version', () => {
  it('reports the version from the package manifest', async () => {
    const output = await cli('version');
    expect(output).toContain(`PCL ${VERSION}`);
    expect(output).not.toContain('1.0.0-alpha');
  }, 60_000);

  it('answers --version with the version, not the help', async () => {
    const output = await cli('--version');
    expect(output.trim()).toBe(`PCL ${VERSION}`);
    expect(output).not.toContain('Usage: pcl');
  }, 60_000);

  it('shows the same version in the banner', async () => {
    const output = await cli('--help');
    expect(output).toContain(`v${VERSION}`);
    expect(output).toContain('Usage: pcl');
  }, 60_000);

  it('keeps the banner box aligned whatever the version is', async () => {
    const output = await cli('--help');
    const box = output
      .split('\n')
      .filter((line) => line.startsWith('║') && line.trimEnd().endsWith('║'));

    expect(box.length).toBeGreaterThan(3);
    const widths = new Set(box.map((line) => line.trimEnd().length));
    expect(widths.size).toBe(1);
  }, 60_000);
});
