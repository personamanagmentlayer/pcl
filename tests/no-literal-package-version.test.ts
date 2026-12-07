/**
 * No module states this package's version as a literal.
 *
 * `'1.0.0'` stood for "our version" in the health status, the telemetry
 * resource, the meter and tracer scopes, the HTTP server, the LSP `serverInfo`
 * and seventeen provider stamps — while the package was at 26.x. Every one of
 * them now reads `packageVersion()` (`src/package-version.ts`).
 *
 * This guard reads every source file and finds a semantic-version literal
 * bound to something version-shaped: `version: '…'`, `VERSION = '…'`,
 * `?? '…'` / `|| '…'`, a meter or tracer scope, a version line written into a
 * document. Each remaining one is listed below with **why** it is not this
 * package's version. A new literal fails here until it is either routed
 * through `packageVersion()` or given a line and a reason.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const SRC = join(ROOT, 'src');

/**
 * `<file> <matched text>`, exactly as matched → why it is not this package's
 * version.
 */
const ALLOWED: Readonly<Record<string, string>> = {
  // Format versions: the version of a document schema or file format, which
  // changes when the format does, not when the package is released.
  "src/codegen/index.ts version: '1.0.0'":
    'JSON target document format (paired with $schema …/v1.json)',
  'src/codegen/index.ts \'version: "1.0.0':
    'YAML target document format (paired with $schema …/v1.yaml)',
  "src/cli/commands/install.ts version: '1.0.0'": 'pcl.lock file format',
  "src/runtime/snapshot.ts VERSION = '1.0.0'": 'runtime snapshot format',

  // Defaults for the user's own artifact: the first version of something the
  // user creates or exports, not the version of PCL.
  "src/build/package-format.ts version: '1.0.0'":
    'default version of a new user package (pcl.json template)',
  "src/cli/commands/init.ts || '1.0.0'": 'pcl init: version of the new project',
  "src/cli/commands/registry/create.ts version: '1.0.0'":
    'pcl registry create: version of an artifact that declares none',
  "src/cli/commands/skills/wizard.ts || '1.0.0'":
    'skill wizard: default version of the new skill',
  "src/cli/commands/skills/create.ts 'version: 0.1.0":
    'skill template: version of the new skill',
  "src/commands/families/ecosystem.ts ?? '1.0.0'":
    'publish command: version of the artifact when none is given',
  "src/commands/families/state.ts version: '0.0.0'":
    'manifest exported from the user program',
  "src/registry/skill-metadata.ts version: '1.0.0'":
    'default metadata of a newly created skill',

  // An example inside a diagnostic, showing the user what to write.
  'src/loader/workflow-builder.ts version: "1.0.0"':
    'example in the workflow-properties error message',
};

/** A semantic-version literal bound to something version-shaped. */
const VERSION_SHAPED =
  /\bversion\s*[:=]\s*['"`]\d+\.\d+\.\d+['"`]|\bVERSION\s*=\s*['"`]\d+\.\d+\.\d+['"`]|(?:\?\?|\|\|)\s*['"`]\d+\.\d+\.\d+['"`]|\bget(?:Meter|Tracer)\([^)]*['"`]\d+\.\d+\.\d+['"`]|['"`]version:\s*"?\d+\.\d+\.\d+/g;

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) found.push(...sourceFiles(path));
    else if (entry.endsWith('.ts') && !entry.endsWith('.d.ts'))
      found.push(path);
  }
  return found;
}

function isComment(line: string): boolean {
  const trimmed = line.trimStart();
  return (
    trimmed.startsWith('//') ||
    trimmed.startsWith('*') ||
    trimmed.startsWith('/*')
  );
}

function findings(): { key: string; where: string }[] {
  const found: { key: string; where: string }[] = [];
  for (const path of sourceFiles(SRC)) {
    if (path.endsWith(`${sep}package-version.ts`)) continue;
    const rel = relative(ROOT, path).split(sep).join('/');
    readFileSync(path, 'utf8')
      .split('\n')
      .forEach((line, index) => {
        if (isComment(line)) return;
        for (const match of line.matchAll(VERSION_SHAPED)) {
          found.push({
            key: `${rel} ${match[0]}`,
            where: `${rel}:${index + 1}  ${line.trim()}`,
          });
        }
      });
  }
  return found;
}

describe('this package states its version in one place', () => {
  it('has no version-shaped literal outside the allowlist', () => {
    const unexplained = findings()
      .filter(({ key }) => !(key in ALLOWED))
      .map(({ key, where }) => `${where}  [key: ${key}]`);

    expect(unexplained).toEqual([]);
  });

  it('keeps no allowlist line that no longer matches anything', () => {
    // A stale exemption is an exemption nobody can audit.
    const present = new Set(findings().map(({ key }) => key));
    const stale = Object.keys(ALLOWED).filter((key) => !present.has(key));

    expect(stale).toEqual([]);
  });

  it('would catch a literal stamp', () => {
    // Discriminance: the pattern must see the shapes it replaced.
    for (const line of [
      "  readonly version = '1.0.0';",
      "      version: process.env.npm_package_version || '1.0.0',",
      "    this.meter = metrics.getMeter('pcl-runtime', '1.0.0');",
      "        version: '1.0.0',",
    ]) {
      expect(line.match(VERSION_SHAPED), line).not.toBeNull();
    }
  });
});
