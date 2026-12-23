/**
 * ADR-073 F4/F8 and condition P10: the platform wheel of the Python SDK and the
 * SBOM it carries, built from what the wheel really holds.
 *
 * One dev engine and two dev wheels are built from the working tree (the
 * second proves the bytes are reproducible). Python 3.13 with setuptools,
 * build and wheel is required, as the wheel builder itself requires it.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

interface EngineManifest {
  engine: { version: string };
  release: boolean;
  target: { platform: string; arch: string; libc: string | null };
  binary: { file: string; sha256: string };
  bundle: { file: string; sha256: string };
  node: {
    version: string;
    lts: string | null;
    versions: Record<string, string>;
  };
  packages: { name: string; version: string; license: string | null }[];
}

interface Component {
  type: string;
  'bom-ref': string;
  name: string;
  version: string;
  purl: string;
  hashes?: { alg: string; content: string }[];
  components?: Component[];
}

interface Sbom {
  bomFormat: string;
  specVersion: string;
  serialNumber: string;
  metadata: { component: Component };
  components: Component[];
  dependencies: { ref: string; dependsOn: string[] }[];
}

interface WheelScript {
  platformTag(
    target: { platform: string; arch: string; libc: string | null },
    options?: { macosMin?: number }
  ): string;
  readEngine(directory: string): Promise<EngineManifest>;
  main(
    argv: string[],
    options?: { log?: (line: string) => void }
  ): Promise<{ wheel: string; tag: string; version: string }>;
}

interface SeaScript {
  main(
    argv: string[],
    options?: { log?: (line: string) => void }
  ): Promise<{ out: string; manifest: EngineManifest }>;
}

const python = (code: string, ...args: string[]): string => {
  const [command, prefix] =
    process.platform === 'win32' ? ['py', ['-3.13']] : ['python3.13', []];
  const run = spawnSync(command, [...prefix, '-I', '-c', code, ...args], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (run.status !== 0) throw new Error(`python failed: ${run.stderr}`);
  return run.stdout;
};

const READ_MEMBER = `import sys, zipfile
sys.stdout.write(zipfile.ZipFile(sys.argv[1]).read(sys.argv[2]).decode("utf-8"))`;

const CHECK_RECORD = `import sys, zipfile, hashlib, base64, json
z = zipfile.ZipFile(sys.argv[1])
names = [i.filename for i in z.infolist()]
record = [n for n in names if n.endswith(".dist-info/RECORD")][0]
rows = [r.rsplit(",", 2) for r in z.read(record).decode().splitlines() if r]
listed = {r[0] for r in rows}
bad = []
for path, digest, size in rows:
    if path == record:
        continue
    data = z.read(path)
    want = "sha256=" + base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode()
    if digest != want or int(size) != len(data):
        bad.append(path)
modes = {i.filename: (i.external_attr >> 16) & 0o777 for i in z.infolist()}
print(json.dumps({"bad": bad, "unlisted": sorted(set(names) - listed), "names": names, "modes": modes}))`;

let wheels: WheelScript;
let work: string;
let engineDir: string;
let manifest: EngineManifest;
let built: { wheel: string; tag: string; version: string };
let sbom: Sbom;

beforeAll(async () => {
  wheels = (await import(
    pathToFileURL(join(ROOT, 'scripts', 'build-python-wheels.mjs')).href
  )) as WheelScript;
  const sea = (await import(
    pathToFileURL(join(ROOT, 'scripts', 'build-engine-sea.mjs')).href
  )) as SeaScript;
  work = mkdtempSync(join(tmpdir(), 'pcl-wheel-test-'));
  const engine = await sea.main(['--dev', '--out', join(work, 'engine')], {
    log: () => {},
  });
  engineDir = join(engine.out);
  manifest = engine.manifest;
  built = await wheels.main(
    ['--dev', '--engine-dir', engineDir, '--out', join(work, 'wheels')],
    { log: () => {} }
  );
  sbom = JSON.parse(
    python(
      READ_MEMBER,
      built.wheel,
      `pcl_sdk-${built.version}.dist-info/sboms/pcl-sdk.cdx.json`
    )
  ) as Sbom;
}, 900_000);

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

describe('the per-wheel SBOM (P10)', () => {
  it('the wheel SBOM lists the embedded Node and its bundled libraries and every bundled npm package, and nothing else', () => {
    const npmPurl = (name: string, version: string): string =>
      name.startsWith('@')
        ? `pkg:npm/${encodeURIComponent(name.slice(0, name.indexOf('/')))}/${name.slice(name.indexOf('/') + 1)}@${version}`
        : `pkg:npm/${name}@${version}`;
    const libraries = Object.entries(manifest.node.versions)
      .filter(
        ([name]) => !['node', 'modules', 'napi', 'unicode'].includes(name)
      )
      .map(([name, version]) => `pkg:generic/${name}@${version}`)
      .sort();
    const nodeRef = `pkg:generic/nodejs@${manifest.node.version.replace(/^v/, '')}`;
    const engineRef = npmPurl('@pcl/sdk', manifest.engine.version);

    expect(sbom.bomFormat).toBe('CycloneDX');
    expect(sbom.specVersion).toBe('1.5');
    expect(sbom.metadata.component.purl).toBe(
      `pkg:pypi/pcl-sdk@${built.version}`
    );

    const top = sbom.components.map((component) => component.purl).sort();
    const expectedTop = [
      engineRef,
      nodeRef,
      ...manifest.packages.map((entry) => npmPurl(entry.name, entry.version)),
    ].sort();
    expect(top).toEqual(expectedTop);

    const node = sbom.components.find(
      (component) => component.purl === nodeRef
    )!;
    expect(node.type).toBe('platform');
    expect(
      (node.components ?? []).map((component) => component.purl).sort()
    ).toEqual(libraries);
    for (const library of [
      'openssl',
      'icu',
      'v8',
      'uv',
      'zlib',
      'llhttp',
      'nghttp2',
    ]) {
      expect(
        libraries.some((purl) => purl.startsWith(`pkg:generic/${library}@`))
      ).toBe(true);
    }

    const engine = sbom.components.find(
      (component) => component.purl === engineRef
    )!;
    expect(engine.hashes).toEqual([
      { alg: 'SHA-256', content: manifest.binary.sha256 },
    ]);
    expect(sbom.dependencies).toContainEqual({
      ref: `pkg:pypi/pcl-sdk@${built.version}`,
      dependsOn: [engineRef],
    });
  });

  it('carries the lockfile integrity hash of every bundled npm package the lockfile records', () => {
    const lock = JSON.parse(
      readFileSync(join(ROOT, 'package-lock.json'), 'utf8')
    ) as {
      packages: Record<
        string,
        { name?: string; version?: string; integrity?: string }
      >;
    };
    const recorded = new Set(
      Object.entries(lock.packages)
        .filter(([, entry]) => typeof entry.integrity === 'string')
        .map(
          ([path, entry]) =>
            `${entry.name ?? path.split('node_modules/').pop()}@${entry.version}`
        )
    );
    const npm = sbom.components.filter(
      (component) =>
        component.purl.startsWith('pkg:npm/') && component.name !== '@pcl/sdk'
    );
    expect(npm.length).toBe(manifest.packages.length);
    for (const component of npm) {
      if (recorded.has(`${component.name}@${component.version}`)) {
        expect(component.hashes?.[0]?.alg).toBe('SHA-512');
      }
    }
  });
});

describe('the platform wheel', () => {
  it('is tagged for this platform, not purelib, and versioned so PyPI refuses it', () => {
    const wheelMeta = python(
      READ_MEMBER,
      built.wheel,
      `pcl_sdk-${built.version}.dist-info/WHEEL`
    );
    expect(wheelMeta).toContain('Root-Is-Purelib: false');
    expect(wheelMeta).toContain(`Tag: py3-none-${built.tag}`);
    expect(wheelMeta.match(/^Tag:/gm)).toHaveLength(1);
    expect(built.version).toMatch(/^\d+\.\d+\.\d+\+dev\.[0-9a-f]{12}$/);
    expect(built.wheel).toMatch(new RegExp(`py3-none-${built.tag}\\.whl$`));
  });

  it('holds a RECORD that hashes every member, and exactly the engine its manifest names', () => {
    const report = JSON.parse(python(CHECK_RECORD, built.wheel)) as {
      bad: string[];
      unlisted: string[];
      names: string[];
      modes: Record<string, number>;
    };
    expect(report.bad).toEqual([]);
    expect(report.unlisted).toEqual([]);
    const engineFiles = report.names
      .filter((name) => name.startsWith('pcl_sdk/_engine/'))
      .sort();
    expect(engineFiles).toEqual(
      [
        `pcl_sdk/_engine/${manifest.binary.file}`,
        `pcl_sdk/_engine/${manifest.bundle.file}`,
        'pcl_sdk/_engine/engine-manifest.json',
      ].sort()
    );
    expect(report.modes[`pcl_sdk/_engine/${manifest.binary.file}`]).toBe(0o755);
    expect(
      report.names.some(
        (name) => name.includes('__pycache__') || name.startsWith('tests/')
      )
    ).toBe(false);
  });

  it('is byte-identical when built again from the same engine and sources', async () => {
    const again = await wheels.main(
      ['--dev', '--engine-dir', engineDir, '--out', join(work, 'wheels-again')],
      { log: () => {} }
    );
    const digest = (path: string): string =>
      createHash('sha256').update(readFileSync(path)).digest('hex');
    expect(digest(again.wheel)).toBe(digest(built.wheel));
  }, 900_000);

  it('refuses a dev engine in a release wheel', async () => {
    await expect(
      wheels.main(
        ['--release', '--engine-dir', engineDir, '--out', join(work, 'never')],
        {
          log: () => {},
        }
      )
    ).rejects.toThrow(/"release": false/);
  });

  it('refuses an engine directory whose files are not the ones its manifest names', async () => {
    const tampered = join(work, 'tampered');
    cpSync(engineDir, tampered, { recursive: true });
    const bundle = join(tampered, manifest.bundle.file);
    writeFileSync(bundle, `${readFileSync(bundle, 'utf8')}\n// changed`);
    await expect(wheels.readEngine(tampered)).rejects.toThrow(
      /is not the file the manifest names/
    );
  });
});

describe('platform tags', () => {
  it('maps each engine target to the wheel tag pip matches', () => {
    expect(
      wheels.platformTag({ platform: 'win32', arch: 'x64', libc: null })
    ).toBe('win_amd64');
    expect(
      wheels.platformTag({ platform: 'win32', arch: 'arm64', libc: null })
    ).toBe('win_arm64');
    expect(
      wheels.platformTag({ platform: 'linux', arch: 'x64', libc: 'glibc' })
    ).toBe('manylinux_2_28_x86_64');
    expect(
      wheels.platformTag({ platform: 'linux', arch: 'arm64', libc: 'musl' })
    ).toBe('musllinux_1_2_aarch64');
    expect(
      wheels.platformTag(
        { platform: 'darwin', arch: 'arm64', libc: null },
        { macosMin: 13 }
      )
    ).toBe('macosx_13_0_arm64');
  });

  it('never guesses a macOS minimum or a Linux libc', () => {
    expect(() =>
      wheels.platformTag({ platform: 'darwin', arch: 'x64', libc: null })
    ).toThrow(/--macos-min/);
    expect(() =>
      wheels.platformTag({ platform: 'linux', arch: 'x64', libc: null })
    ).toThrow(/libc/);
    expect(() =>
      wheels.platformTag({ platform: 'win32', arch: 'ia32', libc: null })
    ).toThrow(/no wheel/);
  });
});
