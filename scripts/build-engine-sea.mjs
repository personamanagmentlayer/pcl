#!/usr/bin/env node
/**
 * Builds the PCL engine as a Node single executable application (ADR-073 F4).
 *
 *   node scripts/build-engine-sea.mjs --dev
 *   node scripts/build-engine-sea.mjs --release --shasums SHASUMS256.txt \
 *     --signature SHASUMS256.txt.sig --keyring node-release-keys.kbx \
 *     [--node-archive node-vX.Y.Z-linux-x64.tar.gz] [--gpg /usr/bin/gpg]
 *
 * Output, in `dist/engine/<platform>-<arch>/` (or `--out`):
 *   pcl-engine[.exe]      the engine: src/engine/main.ts bundled into the Node
 *                         binary that runs this script
 *   pcl-engine.mjs        the same bundle, for the PCL_ENGINE=node variant (P9)
 *   engine-manifest.json  pcl.engine.manifest.v1: digests, Node and its
 *                         libraries, bundled npm packages, source commit
 *
 * The base binary is always the Node running this script. A blob built by one
 * Node version and injected into another yields a binary that exits 0 having
 * run nothing (measured 2026-12-20, Node 26.8.1 into 24.21.0), so a second
 * Node is never accepted as base, and every build is smoke-tested.
 *
 * `--release` admits only an even-major LTS Node whose binary is the one its
 * signed SHASUMS256.txt names (P10). `--dev` skips those checks and writes
 * `"release": false`, which the wheel builder refuses.
 */

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createGunzip } from 'node:zlib';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const MANIFEST_FORMAT = 'pcl.engine.manifest.v1';
export const PROTOCOL = 'pcl.engine.v1';

/**
 * The optional peers package.json declares: drivers loaded on demand and
 * refused when absent, so they stay outside the bundle. Read from the
 * manifest, never listed twice.
 */
export function optionalPeers(repo = REPO) {
  const manifest = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
  const meta = manifest.peerDependenciesMeta ?? {};
  return Object.keys(manifest.peerDependencies ?? {})
    .filter((name) => meta[name]?.optional === true)
    .sort();
}

/**
 * `execArgvExtension: "cli"` is what keeps NODE_OPTIONS out (T8, P6): with the
 * default ("env") the binary honours `NODE_OPTIONS=--require …` before the
 * first protocol byte. Extra flags (P15 grants) come only from the launcher's
 * command line, as `--node-options="…"`.
 */
export const SEA_EXEC_ARGV = Object.freeze(['--permission']);
export const SEA_EXEC_ARGV_EXTENSION = 'cli';

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;
const HEX64 = /^[0-9a-f]{64}$/;

export class BuildRefused extends Error {}

// ─────────────────────────────────────────────────────────────── release Node

/** P10: an even-major LTS release, never Current, never odd. */
export function checkReleaseNode(release, version) {
  const major = Number(/^v(\d+)\./.exec(version)?.[1]);
  if (!Number.isInteger(major)) {
    throw new BuildRefused(`cannot read the Node major version from ${version}`);
  }
  if (major % 2 !== 0) {
    throw new BuildRefused(`Node ${version} is an odd major: never a release base (P10)`);
  }
  if (typeof release?.lts !== 'string' || release.lts.length === 0) {
    throw new BuildRefused(
      `Node ${version} is not an LTS release (process.release.lts is unset): a release engine embeds an LTS Node only (P10)`
    );
  }
  return { major, lts: release.lts };
}

/** `SHASUMS256.txt`: one `<sha256>  <file>` per line. */
export function parseShasums(text) {
  const entries = new Map();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '') continue;
    const match = /^([0-9a-f]{64}) [ *]?(\S+)$/.exec(line);
    if (!match) throw new BuildRefused('SHASUMS256.txt has a line that is not "<sha256>  <file>"');
    if (entries.has(match[2])) {
      throw new BuildRefused(`SHASUMS256.txt names ${match[2]} twice`);
    }
    entries.set(match[2], match[1]);
  }
  return entries;
}

const FATAL_GPG_STATUS = new Set([
  'BADSIG',
  'ERRSIG',
  'EXPSIG',
  'EXPKEYSIG',
  'REVKEYSIG',
  'NO_PUBKEY',
  'NODATA',
  'FAILURE',
]);

/**
 * How this gpg spells an absolute path. The gpg Git for Windows ships is an
 * MSYS program: launched by a native process it reads `C:\x` and `C:/x` as
 * relative names and wants `/c/x`; a native gpg (Gpg4win, POSIX) takes the
 * platform's own spelling. Its `Home:` line says which it is.
 */
export function gpgPathStyle(gpg = 'gpg', platform = process.platform) {
  if (platform !== 'win32') return (path) => path;
  const run = spawnSync(gpg, ['--version'], { encoding: 'utf8', shell: false, timeout: 30_000 });
  if (run.status !== 0) throw new BuildRefused(`gpg could not be run: ${run.error?.code ?? 'error'}`);
  const home = /^Home: (.*)$/m.exec(run.stdout)?.[1]?.trim() ?? '';
  if (!home.startsWith('/')) return (path) => path;
  return (path) => {
    const drive = /^([A-Za-z]):[\\/](.*)$/.exec(path);
    if (drive === null) throw new BuildRefused('an MSYS gpg needs a drive-rooted path');
    return `/${drive[1].toLowerCase()}/${drive[2].replaceAll('\\', '/')}`;
  };
}

/**
 * Verifies a detached signature over SHASUMS256.txt against one explicit
 * keyring, in a fresh GNUPGHOME so no ambient key or trust database counts.
 * Returns the signing key's fingerprint.
 */
export function verifySignedShasums({ gpg = 'gpg', keyring, shasums, signature }) {
  for (const [name, path] of Object.entries({ keyring, shasums, signature })) {
    if (typeof path !== 'string' || !isAbsolute(path) || !existsSync(path)) {
      throw new BuildRefused(`--${name} must name an existing file by absolute path`);
    }
  }
  const spell = gpgPathStyle(gpg);
  const home = mkdtempSync(join(tmpdir(), 'pcl-gpg-'));
  try {
    const run = spawnSync(
      gpg,
      [
        '--batch',
        '--no-tty',
        '--no-autostart',
        '--homedir',
        spell(home),
        '--no-default-keyring',
        '--keyring',
        spell(keyring),
        '--trust-model',
        'always',
        '--status-fd',
        '1',
        '--verify',
        spell(signature),
        spell(shasums),
      ],
      { env: gpgEnvironment(), encoding: 'utf8', shell: false, timeout: 60_000 }
    );
    if (run.error) throw new BuildRefused(`gpg could not be run: ${run.error.code ?? 'error'}`);
    const status = run.stdout
      .split(/\r?\n/)
      .filter((line) => line.startsWith('[GNUPG:] '))
      .map((line) => line.slice(9).split(' '));
    const fatal = status.find(([keyword]) => FATAL_GPG_STATUS.has(keyword));
    if (fatal) throw new BuildRefused(`SHASUMS256.txt signature refused by gpg (${fatal[0]})`);
    const valid = status.filter(([keyword]) => keyword === 'VALIDSIG');
    const good = status.filter(([keyword]) => keyword === 'GOODSIG');
    if (run.status !== 0 || valid.length !== 1 || good.length !== 1) {
      throw new BuildRefused('SHASUMS256.txt carries no single valid signature from the keyring');
    }
    return valid[0][valid[0].length - 1];
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function gpgEnvironment() {
  const env = { LC_ALL: 'C' };
  for (const name of ['PATH', 'SystemRoot', 'TEMP', 'TMP']) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  return env;
}

/**
 * The file of SHASUMS256.txt that vouches for the base binary on this
 * platform. Node publishes no musl binary: on musl the base is built from the
 * signed source tarball in the same CI job (U-F3 (c)), and that tarball is the
 * evidence — the link from it to the binary is the job's provenance, not a
 * hash this script can compare.
 */
export function releaseEntry(platform, arch, version, libc = null) {
  if (platform === 'win32') return { file: `win-${arch}/node.exe`, member: null, source: false };
  if (platform === 'linux' && libc === 'musl') {
    return { file: `node-${version}.tar.gz`, member: null, source: true };
  }
  const os = platform === 'darwin' ? 'darwin' : platform === 'linux' ? 'linux' : null;
  if (os === null) throw new BuildRefused(`no release entry is known for ${platform}`);
  const stem = `node-${version}-${os}-${arch}`;
  return { file: `${stem}.tar.gz`, member: `${stem}/bin/node`, source: false };
}

/**
 * Reads one regular file out of a `.tar.gz`, streaming: ustar names with
 * prefix, GNU long names (`L`) and pax `path` records. Never writes to disk.
 */
export async function readTarGzMember(archive, member) {
  const blocks = createReadStream(archive).pipe(createGunzip());
  let pending = Buffer.alloc(0);
  let state = { kind: 'header' };
  let longName = null;
  let paxPath = null;
  let found = null;

  const consume = (size) => {
    const chunk = pending.subarray(0, size);
    pending = pending.subarray(size);
    return chunk;
  };

  for await (const chunk of blocks) {
    pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
    for (;;) {
      if (state.kind === 'header') {
        if (pending.length < 512) break;
        const header = consume(512);
        if (header.every((byte) => byte === 0)) {
          state = { kind: 'end' };
          break;
        }
        const field = (start, length) =>
          header.subarray(start, start + length).toString('utf8').replace(/\0.*$/s, '');
        const size = Number.parseInt(field(124, 12).trim() || '0', 8);
        if (!Number.isSafeInteger(size) || size < 0) {
          throw new BuildRefused('the Node archive has an unreadable tar header');
        }
        const type = field(156, 1) || '0';
        const prefix = field(257, 6).startsWith('ustar') ? field(345, 155) : '';
        let name = prefix ? `${prefix}/${field(0, 100)}` : field(0, 100);
        if (longName !== null) name = longName;
        if (paxPath !== null) name = paxPath;
        state = { kind: 'body', size, padded: Math.ceil(size / 512) * 512, type, name };
      } else if (state.kind === 'body') {
        if (pending.length < state.padded) break;
        const body = consume(state.padded).subarray(0, state.size);
        if (state.type === 'L') {
          longName = body.toString('utf8').replace(/\0.*$/s, '');
        } else if (state.type === 'x') {
          paxPath = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString('utf8'))?.[1] ?? null;
        } else {
          if ((state.type === '0' || state.type === '\0') && state.name === member) {
            if (found !== null) throw new BuildRefused(`the Node archive holds ${member} twice`);
            found = Buffer.from(body);
          }
          longName = null;
          paxPath = null;
        }
        state = { kind: 'header' };
      } else {
        break;
      }
    }
  }
  if (found === null) throw new BuildRefused(`the Node archive holds no ${member}`);
  return found;
}

export function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export async function sha256File(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

/**
 * Proves the Node running this script is the binary Node's signed release
 * names: directly on Windows (`win-<arch>/node.exe` is listed), through the
 * signed archive elsewhere (only archives are listed).
 */
export async function verifyReleaseNode(options) {
  const { platform, arch, version, execPath, shasums, nodeArchive, libc = null } = options;
  const fingerprint = verifySignedShasums(options);
  const entries = parseShasums(readFileSync(shasums, 'utf8'));
  const entry = releaseEntry(platform, arch, version, libc);
  const expected = entries.get(entry.file);
  if (expected === undefined || !HEX64.test(expected)) {
    throw new BuildRefused(`SHASUMS256.txt does not list ${entry.file}`);
  }
  if (entry.member === null && !entry.source) {
    if ((await sha256File(execPath)) !== expected) {
      throw new BuildRefused(`the running Node is not the ${entry.file} SHASUMS256.txt names`);
    }
    return { fingerprint, entry: entry.file, kind: 'binary' };
  }
  if (typeof nodeArchive !== 'string' || !isAbsolute(nodeArchive)) {
    throw new BuildRefused(`--node-archive must name ${entry.file} by absolute path`);
  }
  if (basename(nodeArchive) !== entry.file) {
    throw new BuildRefused(`--node-archive must be ${entry.file}`);
  }
  if ((await sha256File(nodeArchive)) !== expected) {
    throw new BuildRefused(`${entry.file} is not the archive SHASUMS256.txt names`);
  }
  if (entry.source) return { fingerprint, entry: entry.file, kind: 'source' };
  const running = await sha256File(execPath);
  const member = await readTarGzMember(nodeArchive, entry.member);
  if (sha256(member) !== running) {
    throw new BuildRefused(`the running Node is not the ${entry.member} of the signed archive`);
  }
  return { fingerprint, entry: `${entry.file}:${entry.member}`, kind: 'archive' };
}

// ──────────────────────────────────────────────────────────────────── bundle

export function packageVersion(repo = REPO) {
  const manifest = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
  if (manifest.name !== '@pcl/sdk' || !SEMVER.test(manifest.version ?? '')) {
    throw new BuildRefused('package.json is not @pcl/sdk with a semver version');
  }
  return manifest.version;
}

/**
 * One ESM file: the engine and every package it reaches, except Node's
 * builtins and the optional peer drivers. The version is embedded (a binary
 * has no package.json to read, and the schema requires a semver).
 */
export async function bundleEngine({ repo = REPO, outfile, nodeMajor, version }) {
  const esbuild = await import(pathToFileURL(join(repo, 'node_modules', 'esbuild', 'lib', 'main.js')).href);
  const result = await esbuild.build({
    absWorkingDir: repo,
    entryPoints: ['src/engine/main.ts'],
    bundle: true,
    platform: 'node',
    target: `node${nodeMajor}`,
    format: 'esm',
    outfile,
    metafile: true,
    logLevel: 'silent',
    external: optionalPeers(repo),
    // The builtin `punycode` prints a deprecation warning on stderr, which
    // carries structured log lines only; the userland copy is the same code.
    alias: { punycode: join(repo, 'node_modules', 'punycode', 'punycode.js') },
    banner: {
      js: "import { createRequire as __pclCreateRequire } from 'node:module'; const require = __pclCreateRequire(import.meta.url);",
    },
    plugins: [
      {
        name: 'pcl-embedded-version',
        setup(build) {
          build.onResolve({ filter: /(^|\/)package-version(\.js|\.ts)?$/ }, (args) => ({
            path: args.path,
            namespace: 'pcl-embedded-version',
          }));
          build.onLoad({ filter: /.*/, namespace: 'pcl-embedded-version' }, () => ({
            contents: `export function packageVersion() { return ${JSON.stringify(version)}; }`,
            loader: 'js',
          }));
        },
      },
    ],
  });
  if (result.errors.length > 0) throw new BuildRefused('esbuild could not bundle the engine');
  return result.metafile;
}

/** The npm packages the bundle really contains, read from the metafile (P10). */
export function bundledPackages(metafile, repo = REPO) {
  const roots = new Map();
  for (const input of Object.keys(metafile.inputs)) {
    const normalized = input.replaceAll('\\', '/');
    const at = normalized.lastIndexOf('node_modules/');
    if (at === -1) continue;
    const rest = normalized.slice(at + 'node_modules/'.length).split('/');
    const name = rest[0].startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0];
    roots.set(`${normalized.slice(0, at)}node_modules/${name}`, name);
  }
  const packages = new Map();
  for (const [root, name] of roots) {
    const manifest = JSON.parse(readFileSync(join(repo, root, 'package.json'), 'utf8'));
    const license =
      typeof manifest.license === 'string'
        ? manifest.license
        : typeof manifest.license?.type === 'string'
          ? manifest.license.type
          : null;
    const key = `${name}@${manifest.version}`;
    if (!packages.has(key)) packages.set(key, { name, version: manifest.version, license });
  }
  return [...packages.values()].sort(
    (a, b) => a.name.localeCompare(b.name, 'en') || a.version.localeCompare(b.version, 'en')
  );
}

// ─────────────────────────────────────────────────────────────── executable

export function seaConfig({ main, output }) {
  return {
    main,
    mainFormat: 'module',
    output,
    disableExperimentalSEAWarning: true,
    useCodeCache: false,
    useSnapshot: false,
    execArgv: [...SEA_EXEC_ARGV],
    execArgvExtension: SEA_EXEC_ARGV_EXTENSION,
  };
}

export function buildSea({ node = process.execPath, main, output }) {
  const work = mkdtempSync(join(tmpdir(), 'pcl-sea-'));
  try {
    const configPath = join(work, 'sea-config.json');
    writeFileSync(configPath, JSON.stringify(seaConfig({ main, output }), null, 2));
    const run = spawnSync(node, ['--build-sea', configPath], {
      encoding: 'utf8',
      shell: false,
      timeout: 300_000,
    });
    if (run.status !== 0 || !existsSync(output)) {
      throw new BuildRefused(
        `node --build-sea failed (exit ${run.status ?? run.error?.code ?? 'unknown'}); it needs Node ≥ 25.5`
      );
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** macOS on Apple silicon runs no unsigned binary: an ad-hoc signature, no identity (U-F5). */
export function adHocSignOnDarwin(binary, platform = process.platform) {
  if (platform !== 'darwin') return false;
  const run = spawnSync('codesign', ['--sign', '-', '--force', binary], { shell: false });
  if (run.status !== 0) throw new BuildRefused('codesign --sign - failed');
  return true;
}

/** The environment of a smoke run: what Windows needs to start a process, and nothing else. */
function minimalEnvironment(extra) {
  const env = {};
  for (const name of ['SystemRoot', 'TEMP', 'TMP']) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  return { ...env, ...extra };
}

/**
 * Runs the engine once: `engine/initialize` (the conformance corpus's first
 * frame) must answer with this version, this Node and the binary's own digest;
 * stderr must hold structured lines only; and a `NODE_OPTIONS=--require`
 * planted in the environment must not run.
 */
export async function smokeTest({ binary, version, nodeVersion, repo = REPO, timeoutMs = 60_000 }) {
  const corpus = JSON.parse(
    readFileSync(join(repo, 'tests', 'engine-protocol', 'conformance', '01-initialize.json'), 'utf8')
  );
  const frame = corpus.exchange.find((step) => step.from === 'host').frame;
  const work = mkdtempSync(join(tmpdir(), 'pcl-smoke-'));
  const marker = `pcl-node-options-honoured-${process.pid}`;
  const planted = join(work, 'planted.cjs');
  writeFileSync(planted, `process.stderr.write(${JSON.stringify(`${marker}\n`)});\n`);
  try {
    const child = spawn(binary, [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      env: minimalEnvironment({ NODE_OPTIONS: `--require ${planted}` }),
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (data) => (stdout += data));
    child.stderr.setEncoding('utf8').on('data', (data) => (stderr += data));
    const exited = new Promise((resolveExit) => child.on('close', (code) => resolveExit(code)));
    child.stdin.write(`${JSON.stringify(frame)}\n`);
    const answered = await new Promise((resolveAnswer) => {
      const started = Date.now();
      const poll = setInterval(() => {
        if (stdout.includes('\n') || Date.now() - started > timeoutMs) {
          clearInterval(poll);
          resolveAnswer(stdout.includes('\n'));
        }
      }, 25);
    });
    child.stdin.end();
    const code = await exited;
    if (!answered) throw new BuildRefused('the engine did not answer engine/initialize');
    if (stderr.includes(marker)) {
      throw new BuildRefused('the engine honoured NODE_OPTIONS (T8): execArgvExtension is not "cli"');
    }
    for (const line of stderr.split(/\r?\n/).filter((text) => text !== '')) {
      try {
        JSON.parse(line);
      } catch {
        throw new BuildRefused('the engine wrote a line on stderr that is not a structured log line');
      }
    }
    const response = JSON.parse(stdout.slice(0, stdout.indexOf('\n')));
    const engine = response?.result?.engine;
    const digest = `sha256:${await sha256File(binary)}`;
    if (response?.id !== frame.id || response?.result?.protocol !== PROTOCOL) {
      throw new BuildRefused('the engine did not negotiate pcl.engine.v1');
    }
    if (engine?.version !== version) throw new BuildRefused('the engine reports another version');
    if (engine?.node !== nodeVersion) throw new BuildRefused('the engine reports another Node');
    if (engine?.digest !== digest) throw new BuildRefused('the engine reports another digest');
    if (code !== 0) throw new BuildRefused(`the engine exited ${code} on stdin EOF`);
    return { digest, stderrLines: stderr.split(/\r?\n/).filter((text) => text !== '').length };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// ─────────────────────────────────────────────────────────────── manifest

export function targetOf(platform = process.platform, arch = process.arch) {
  let libc = null;
  if (platform === 'linux') {
    libc = process.report?.getReport()?.header?.glibcVersionRuntime ? 'glibc' : 'musl';
  }
  return { platform, arch, libc };
}

function sourceState(repo) {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8', shell: false });
  const status = spawnSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8', shell: false });
  if (head.status !== 0 || status.status !== 0) {
    throw new BuildRefused('the source commit cannot be read (git rev-parse / git status failed)');
  }
  return { commit: head.stdout.trim(), dirty: status.stdout.trim() !== '' };
}

export function buildManifest({ version, release, target, binary, bundle, node, packages, source, evidence }) {
  return {
    format: MANIFEST_FORMAT,
    engine: { version, protocol: PROTOCOL },
    release,
    target,
    binary,
    bundle,
    node,
    packages,
    source,
    sea: { execArgv: [...SEA_EXEC_ARGV], execArgvExtension: SEA_EXEC_ARGV_EXTENSION },
    ...(evidence === null ? {} : { nodeRelease: evidence }),
  };
}

// ─────────────────────────────────────────────────────────────────── main

export function parseArguments(argv) {
  const options = { mode: null, out: null };
  const valued = new Map([
    ['--out', 'out'],
    ['--shasums', 'shasums'],
    ['--signature', 'signature'],
    ['--keyring', 'keyring'],
    ['--node-archive', 'nodeArchive'],
    ['--gpg', 'gpg'],
  ]);
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === '--dev' || argument === '--release') {
      if (options.mode !== null) throw new BuildRefused('give exactly one of --dev and --release');
      options.mode = argument.slice(2);
    } else if (valued.has(argument)) {
      const value = argv[++index];
      if (value === undefined || value.startsWith('--')) throw new BuildRefused(`${argument} needs a value`);
      options[valued.get(argument)] = value;
    } else {
      throw new BuildRefused(`unknown argument ${argument}`);
    }
  }
  if (options.mode === null) throw new BuildRefused('give exactly one of --dev and --release');
  if (options.mode === 'dev') {
    for (const name of ['shasums', 'signature', 'keyring', 'nodeArchive']) {
      if (options[name] !== undefined) throw new BuildRefused(`--${name} belongs to --release`);
    }
  }
  return options;
}

export async function main(argv, { repo = REPO, log = (line) => process.stderr.write(`${line}\n`) } = {}) {
  const options = parseArguments(argv);
  const release = options.mode === 'release';
  const version = packageVersion(repo);
  const nodeVersion = process.version;
  const nodeMajor = Number(/^v(\d+)\./.exec(nodeVersion)[1]);
  const target = targetOf();
  const source = sourceState(repo);

  let evidence = null;
  if (release) {
    const { lts } = checkReleaseNode(process.release, nodeVersion);
    if (source.dirty) throw new BuildRefused('a release engine is built from a clean tree only');
    const absolute = (path) => (path === undefined ? undefined : resolve(path));
    const verified = await verifyReleaseNode({
      gpg: options.gpg,
      keyring: absolute(options.keyring),
      shasums: absolute(options.shasums),
      signature: absolute(options.signature),
      nodeArchive: absolute(options.nodeArchive),
      platform: target.platform,
      arch: target.arch,
      version: nodeVersion,
      execPath: process.execPath,
      libc: target.libc,
    });
    evidence = { lts, signer: verified.fingerprint, entry: verified.entry, kind: verified.kind };
  } else {
    log('build-engine-sea: --dev build: "release": false, refused by the wheel builder');
  }

  const out = resolve(
    options.out ?? join(repo, 'dist', 'engine'),
    `${target.platform}-${target.arch}${target.libc === 'musl' ? '-musl' : ''}`
  );
  const inside = relative(repo, out);
  if (inside === '' || inside.startsWith(`src${sep}`) || inside === 'src') {
    throw new BuildRefused('--out must not be the repository root or src/');
  }
  mkdirSync(out, { recursive: true });
  const binaryName = target.platform === 'win32' ? 'pcl-engine.exe' : 'pcl-engine';
  const binaryPath = join(out, binaryName);
  const bundlePath = join(out, 'pcl-engine.mjs');
  rmSync(binaryPath, { force: true });

  const metafile = await bundleEngine({ repo, outfile: bundlePath, nodeMajor, version });
  buildSea({ main: bundlePath, output: binaryPath });
  adHocSignOnDarwin(binaryPath);
  const smoke = await smokeTest({ binary: binaryPath, version, nodeVersion, repo });

  const manifest = buildManifest({
    version,
    release,
    target,
    binary: { file: binaryName, sha256: await sha256File(binaryPath), bytes: statSync(binaryPath).size },
    bundle: { file: 'pcl-engine.mjs', sha256: await sha256File(bundlePath), bytes: statSync(bundlePath).size },
    node: { version: nodeVersion, lts: process.release.lts ?? null, versions: { ...process.versions } },
    packages: bundledPackages(metafile, repo),
    source,
    evidence,
  });
  if (`sha256:${manifest.binary.sha256}` !== smoke.digest) {
    throw new BuildRefused('the binary changed between the smoke run and the manifest');
  }
  writeFileSync(join(out, 'engine-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  log(`build-engine-sea: ${binaryPath} sha256:${manifest.binary.sha256}`);
  return { out, manifest };
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    const message = error instanceof BuildRefused ? error.message : 'unexpected failure';
    process.stderr.write(`build-engine-sea: refused: ${message}\n`);
    if (!(error instanceof BuildRefused)) process.stderr.write(`${error?.stack ?? error}\n`);
    process.exitCode = 1;
  });
}
