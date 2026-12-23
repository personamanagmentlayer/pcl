#!/usr/bin/env node
/**
 * Builds the platform wheel of the Python SDK around one engine build
 * (ADR-073 D7, F4).
 *
 *   node scripts/build-python-wheels.mjs --release [--engine-dir DIR] [--out DIR]
 *        [--python PATH] [--macos-min MAJOR]
 *   node scripts/build-python-wheels.mjs --dev ...
 *
 * The engine directory is what `scripts/build-engine-sea.mjs` wrote
 * (`dist/engine/<platform>-<arch>/` by default). Each file it names is
 * re-hashed against its manifest before anything is staged.
 *
 * `--release` refuses an engine whose manifest says `"release": false`.
 * `--dev` accepts one, and versions the wheel `X.Y.Z+dev.<commit>`: a PEP 440
 * local version, which PyPI refuses to host, so a dev wheel cannot be
 * published by mistake.
 *
 * The SDK source tree is never written: it is copied to a staging directory,
 * the engine is added there, setuptools builds a pure wheel, and
 * `scripts/finish-python-wheel.py` retags it for the platform, embeds the
 * per-wheel CycloneDX SBOM (PEP 770) and checks the engine files against the
 * manifest.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export class WheelRefused extends Error {}

const HEX64 = /^[0-9a-f]{64}$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** `process.versions` keys that are not a library: the runtime itself, ABI and standard numbers. */
const NOT_A_LIBRARY = new Set(['node', 'modules', 'napi', 'unicode']);

/**
 * The wheel platform tag of an engine target. glibc: Node's official Linux
 * builds need glibc 2.28. musl: built from source in CI (U-F3). macOS: pip
 * only matches `macosx_<major>_0` from macOS 11 on, and the minimum depends on
 * the embedded Node, so it is given explicitly, never guessed.
 */
export function platformTag(target, { macosMin } = {}) {
  const arch = { x64: 'x86_64', arm64: 'aarch64' }[target.arch];
  if (arch === undefined) throw new WheelRefused(`no wheel is built for ${target.arch}`);
  if (target.platform === 'win32') return target.arch === 'x64' ? 'win_amd64' : 'win_arm64';
  if (target.platform === 'linux') {
    if (target.libc === 'glibc') return `manylinux_2_28_${arch}`;
    if (target.libc === 'musl') return `musllinux_1_2_${arch}`;
    throw new WheelRefused('a Linux engine manifest must name its libc');
  }
  if (target.platform === 'darwin') {
    if (!Number.isInteger(macosMin) || macosMin < 11) {
      throw new WheelRefused('a macOS wheel needs --macos-min, the major macOS version the embedded Node requires');
    }
    return `macosx_${macosMin}_0_${target.arch === 'x64' ? 'x86_64' : 'arm64'}`;
  }
  throw new WheelRefused(`no wheel is built for ${target.platform}`);
}

async function sha256File(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

function plainFileName(name) {
  return typeof name === 'string' && name !== '' && basename(name) === name && !name.startsWith('.');
}

/** Reads an engine manifest and re-hashes the files it names. */
export async function readEngine(directory) {
  const path = join(directory, 'engine-manifest.json');
  if (!existsSync(path)) throw new WheelRefused(`${directory} holds no engine-manifest.json`);
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  if (manifest.format !== 'pcl.engine.manifest.v1' || manifest.engine?.protocol !== 'pcl.engine.v1') {
    throw new WheelRefused('the manifest is not a pcl.engine.manifest.v1 for pcl.engine.v1');
  }
  if (!SEMVER.test(manifest.engine.version ?? '') || typeof manifest.release !== 'boolean') {
    throw new WheelRefused('the manifest names no engine version or no release flag');
  }
  for (const part of ['binary', 'bundle']) {
    const entry = manifest[part];
    if (!plainFileName(entry?.file) || !HEX64.test(entry?.sha256 ?? '')) {
      throw new WheelRefused(`the manifest's ${part} entry is malformed`);
    }
    const file = join(directory, entry.file);
    if (!existsSync(file) || (await sha256File(file)) !== entry.sha256) {
      throw new WheelRefused(`${entry.file} is not the file the manifest names`);
    }
  }
  return manifest;
}

function npmPurl(name, version) {
  if (!name.startsWith('@')) return `pkg:npm/${name}@${version}`;
  const slash = name.indexOf('/');
  return `pkg:npm/${encodeURIComponent(name.slice(0, slash))}/${name.slice(slash + 1)}@${version}`;
}

function integrityHashes(lock, name, version) {
  for (const [path, entry] of Object.entries(lock.packages ?? {})) {
    const entryName = entry.name ?? path.split('node_modules/').pop();
    if (entryName !== name || entry.version !== version || typeof entry.integrity !== 'string') continue;
    const [algorithm, value] = entry.integrity.split('-');
    const alg = { sha512: 'SHA-512', sha256: 'SHA-256' }[algorithm];
    if (alg && value) return [{ alg, content: Buffer.from(value, 'base64').toString('hex') }];
  }
  return [];
}

function deterministicUuid(text) {
  const digest = createHash('sha256').update(text).digest('hex');
  return [
    digest.slice(0, 8),
    digest.slice(8, 12),
    `5${digest.slice(13, 16)}`,
    `8${digest.slice(17, 20)}`,
    digest.slice(20, 32),
  ].join('-');
}

/**
 * CycloneDX 1.5 for one wheel, built from what the wheel holds (P10): the
 * SDK, the engine binary, the Node runtime injected into it with the
 * libraries Node reports in `process.versions`, and the npm packages esbuild
 * put in the bundle. The SDK core has no Python dependency.
 */
export function wheelSbom({ manifest, sdkVersion, platform, lock }) {
  const sdkRef = `pkg:pypi/pcl-sdk@${sdkVersion}`;
  const engineRef = npmPurl('@pcl/sdk', manifest.engine.version);
  const nodeVersion = manifest.node.version.replace(/^v/, '');
  const nodeRef = `pkg:generic/nodejs@${nodeVersion}`;

  const libraries = Object.entries(manifest.node.versions)
    .filter(([name]) => !NOT_A_LIBRARY.has(name))
    .sort(([a], [b]) => a.localeCompare(b, 'en'))
    .map(([name, version]) => ({
      type: 'library',
      'bom-ref': `pkg:generic/${name}@${version}`,
      name,
      version,
      purl: `pkg:generic/${name}@${version}`,
      scope: 'required',
    }));

  const packages = manifest.packages.map(({ name, version, license }) => ({
    type: 'library',
    'bom-ref': npmPurl(name, version),
    name,
    version,
    purl: npmPurl(name, version),
    scope: 'required',
    ...(license ? { licenses: [{ license: { id: license } }] } : {}),
    hashes: integrityHashes(lock, name, version),
  }));

  const components = [
    {
      type: 'application',
      'bom-ref': engineRef,
      name: '@pcl/sdk',
      version: manifest.engine.version,
      description: 'PCL engine, Node single executable application',
      purl: engineRef,
      scope: 'required',
      hashes: [{ alg: 'SHA-256', content: manifest.binary.sha256 }],
      properties: [
        { name: 'pcl:engine:file', value: manifest.binary.file },
        { name: 'pcl:engine:release', value: String(manifest.release) },
        { name: 'pcl:engine:source-commit', value: manifest.source.commit },
      ],
    },
    {
      type: 'platform',
      'bom-ref': nodeRef,
      name: 'nodejs',
      version: nodeVersion,
      purl: nodeRef,
      scope: 'required',
      ...(manifest.node.lts ? { properties: [{ name: 'nodejs:lts', value: manifest.node.lts }] } : {}),
      components: libraries,
    },
    ...packages,
  ];

  const refs = [nodeRef, ...libraries.map((entry) => entry['bom-ref']), ...packages.map((entry) => entry['bom-ref'])];
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: `urn:uuid:${deterministicUuid([sdkRef, platform, engineRef, manifest.binary.sha256, ...refs].join('\n'))}`,
    version: 1,
    metadata: {
      tools: [{ vendor: 'PCL', name: 'scripts/build-python-wheels.mjs' }],
      component: {
        type: 'library',
        'bom-ref': sdkRef,
        name: 'pcl-sdk',
        version: sdkVersion,
        purl: sdkRef,
        licenses: [{ license: { id: 'Apache-2.0' } }],
        properties: [{ name: 'python:wheel:platform-tag', value: platform }],
      },
    },
    components,
    dependencies: [
      { ref: sdkRef, dependsOn: [engineRef] },
      { ref: engineRef, dependsOn: [nodeRef, ...packages.map((entry) => entry['bom-ref'])] },
    ],
  };
}

function sdkVersions(repo) {
  const npm = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).version;
  const pyproject = readFileSync(join(repo, 'sdk', 'python', 'pyproject.toml'), 'utf8');
  const project = /^version = "([^"]+)"$/m.exec(pyproject)?.[1];
  const module = /^__version__ = "([^"]+)"$/m.exec(
    readFileSync(join(repo, 'sdk', 'python', 'src', 'pcl_sdk', '_version.py'), 'utf8')
  )?.[1];
  if (project !== npm || module !== npm) {
    throw new WheelRefused(
      `versions disagree: package.json ${npm}, pyproject.toml ${project}, _version.py ${module}`
    );
  }
  return npm;
}

function replaceOnce(file, from, to) {
  const text = readFileSync(file, 'utf8');
  if (text.split(from).length !== 2) throw new WheelRefused(`${basename(file)} does not hold ${from} exactly once`);
  writeFileSync(file, text.replace(from, to));
}

/** The SDK sources a wheel is built from: no tests, caches, build output or engine left over. */
function stage(repo, staging) {
  const source = join(repo, 'sdk', 'python');
  for (const name of ['pyproject.toml', 'README.md']) cpSync(join(source, name), join(staging, name));
  cpSync(join(source, 'src'), join(staging, 'src'), {
    recursive: true,
    filter: (path) => {
      const name = basename(path);
      return !(
        name === '__pycache__' ||
        name === '.mypy_cache' ||
        name.endsWith('.egg-info') ||
        name.endsWith('.pyc') ||
        (name === '_engine' && basename(dirname(path)) === 'pcl_sdk')
      );
    },
  });
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', shell: false, timeout: 600_000, ...options });
  if (result.status !== 0) {
    throw new WheelRefused(
      `${basename(command)} ${args.slice(0, 3).join(' ')} failed (exit ${result.status ?? result.error?.code}):\n${(result.stderr ?? '').slice(-2000)}`
    );
  }
  return result.stdout;
}

export function parseArguments(argv) {
  const options = { mode: null };
  const valued = new Map([
    ['--engine-dir', 'engineDir'],
    ['--out', 'out'],
    ['--python', 'python'],
    ['--macos-min', 'macosMin'],
  ]);
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === '--dev' || argument === '--release') {
      if (options.mode !== null) throw new WheelRefused('give exactly one of --dev and --release');
      options.mode = argument.slice(2);
    } else if (valued.has(argument)) {
      const value = argv[++index];
      if (value === undefined || value.startsWith('--')) throw new WheelRefused(`${argument} needs a value`);
      options[valued.get(argument)] = value;
    } else {
      throw new WheelRefused(`unknown argument ${argument}`);
    }
  }
  if (options.mode === null) throw new WheelRefused('give exactly one of --dev and --release');
  if (options.macosMin !== undefined) options.macosMin = Number(options.macosMin);
  return options;
}

function pythonCommand(option) {
  if (option !== undefined) return [option, []];
  return process.platform === 'win32' ? ['py', ['-3.13']] : ['python3.13', []];
}

export async function main(argv, { repo = REPO, log = (line) => process.stderr.write(`${line}\n`) } = {}) {
  const options = parseArguments(argv);
  const engineDir = resolve(options.engineDir ?? join(repo, 'dist', 'engine', `${process.platform}-${process.arch}`));
  const out = resolve(options.out ?? join(repo, 'dist', 'python'));
  const manifest = await readEngine(engineDir);
  const version = sdkVersions(repo);
  if (manifest.engine.version !== version) {
    throw new WheelRefused(`the engine is ${manifest.engine.version}, the SDK is ${version}: a mix of versions`);
  }
  if (options.mode === 'release' && manifest.release !== true) {
    throw new WheelRefused('the engine manifest says "release": false: a dev engine never enters a release wheel');
  }
  const tag = platformTag(manifest.target, { macosMin: options.macosMin });
  const wheelVersion =
    options.mode === 'dev' ? `${version}+dev.${manifest.source.commit.slice(0, 12)}` : version;

  const work = mkdtempSync(join(tmpdir(), 'pcl-wheel-'));
  try {
    const staging = join(work, 'sdk');
    mkdirSync(staging);
    stage(repo, staging);
    const engineTarget = join(staging, 'src', 'pcl_sdk', '_engine');
    mkdirSync(engineTarget);
    for (const file of [manifest.binary.file, manifest.bundle.file, 'engine-manifest.json']) {
      cpSync(join(engineDir, file), join(engineTarget, file));
    }
    if (wheelVersion !== version) {
      replaceOnce(join(staging, 'pyproject.toml'), `version = "${version}"`, `version = "${wheelVersion}"`);
      replaceOnce(
        join(staging, 'src', 'pcl_sdk', '_version.py'),
        `__version__ = "${version}"`,
        `__version__ = "${wheelVersion}"`
      );
    }

    const [python, prefix] = pythonCommand(options.python);
    const pure = join(work, 'pure');
    run(python, [...prefix, '-m', 'build', '--wheel', '--no-isolation', '--outdir', pure, staging]);
    const built = readdirSync(pure).filter((name) => name.endsWith('.whl'));
    if (built.length !== 1) throw new WheelRefused(`setuptools built ${built.length} wheels, not one`);

    const lock = JSON.parse(readFileSync(join(repo, 'package-lock.json'), 'utf8'));
    const sbomPath = join(work, 'pcl-sdk.cdx.json');
    writeFileSync(
      sbomPath,
      `${JSON.stringify(wheelSbom({ manifest, sdkVersion: wheelVersion, platform: tag, lock }), null, 2)}\n`
    );
    mkdirSync(out, { recursive: true });
    const wheel = run(python, [
      ...prefix,
      join(repo, 'scripts', 'finish-python-wheel.py'),
      '--wheel',
      join(pure, built[0]),
      '--platform-tag',
      tag,
      '--sbom',
      sbomPath,
      '--manifest',
      join(engineDir, 'engine-manifest.json'),
      '--out',
      out,
    ]).trim();
    log(`build-python-wheels: ${wheel}`);
    return { wheel, tag, version: wheelVersion };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    const message = error instanceof WheelRefused ? error.message : 'unexpected failure';
    process.stderr.write(`build-python-wheels: refused: ${message}\n`);
    if (!(error instanceof WheelRefused)) process.stderr.write(`${error?.stack ?? error}\n`);
    process.exitCode = 1;
  });
}
