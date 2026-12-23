/**
 * ADR-073 F4: the engine as a Node single executable application.
 *
 * The release gates (LTS Node, signed SHASUMS256.txt, the running binary being
 * the signed one) are exercised with a throwaway signing key: Node's real
 * release keys need the network, which this suite never uses. One dev build
 * runs end to end and is smoke-tested by the script itself.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = join(ROOT, 'scripts', 'build-engine-sea.mjs');

interface Manifest {
  format: string;
  engine: { version: string; protocol: string };
  release: boolean;
  target: { platform: string; arch: string; libc: string | null };
  binary: { file: string; sha256: string; bytes: number };
  bundle: { file: string; sha256: string; bytes: number };
  node: {
    version: string;
    lts: string | null;
    versions: Record<string, string>;
  };
  packages: { name: string; version: string; license: string | null }[];
  source: { commit: string; dirty: boolean };
  sea: { execArgv: string[]; execArgvExtension: string };
}

interface SeaScript {
  BuildRefused: new (message: string) => Error;
  MANIFEST_FORMAT: string;
  SEA_EXEC_ARGV_EXTENSION: string;
  checkReleaseNode(
    release: { lts?: string },
    version: string
  ): { major: number; lts: string };
  parseShasums(text: string): Map<string, string>;
  verifySignedShasums(options: {
    gpg?: string;
    keyring: string;
    shasums: string;
    signature: string;
  }): string;
  releaseEntry(
    platform: string,
    arch: string,
    version: string,
    libc?: string | null
  ): { file: string; member: string | null; source: boolean };
  readTarGzMember(archive: string, member: string): Promise<Buffer>;
  verifyReleaseNode(options: {
    gpg?: string;
    keyring: string;
    shasums: string;
    signature: string;
    nodeArchive?: string;
    platform: string;
    arch: string;
    version: string;
    execPath: string;
    libc?: string | null;
  }): Promise<{ fingerprint: string; entry: string; kind: string }>;
  optionalPeers(repo?: string): string[];
  gpgPathStyle(gpg?: string): (path: string) => string;
  seaConfig(paths: { main: string; output: string }): Record<string, unknown>;
  parseArguments(argv: string[]): Record<string, string | null>;
  main(
    argv: string[],
    options?: { log?: (line: string) => void }
  ): Promise<{ out: string; manifest: Manifest }>;
}

let sea: SeaScript;
let work: string;

const sha256 = (data: Buffer | string): string =>
  createHash('sha256').update(data).digest('hex');

beforeAll(async () => {
  sea = (await import(pathToFileURL(SCRIPT).href)) as SeaScript;
  work = mkdtempSync(join(tmpdir(), 'pcl-sea-test-'));
});

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

/** One ustar entry; a name over 100 bytes goes in a pax `path` record first. */
function tarEntry(name: string, body: Buffer, type = '0'): Buffer {
  const header = (entryName: string, size: number, flag: string): Buffer => {
    const block = Buffer.alloc(512);
    block.write(entryName.slice(0, 100), 0, 'utf8');
    block.write('0000644\0', 100);
    block.write('0000000\0', 108);
    block.write('0000000\0', 116);
    block.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
    block.write('00000000000\0', 136);
    block.write('        ', 148);
    block.write(flag, 156);
    block.write('ustar\0', 257);
    block.write('00', 263);
    let sum = 0;
    for (const byte of block) sum += byte;
    block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    return block;
  };
  const pad = (data: Buffer): Buffer =>
    Buffer.concat([data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
  const parts: Buffer[] = [];
  if (Buffer.byteLength(name) > 100) {
    const record = (length: number): string => `${length} path=${name}\n`;
    let length = record(0).length;
    while (record(length).length !== length) length = record(length).length;
    const pax = Buffer.from(record(length));
    parts.push(header('PaxHeader', pax.length, 'x'), pad(pax));
  }
  parts.push(header(name, body.length, type), pad(body));
  return Buffer.concat(parts);
}

function tarGz(entries: Buffer[]): Buffer {
  return gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));
}

describe('release Node (P10)', () => {
  it('refuses a Node that is not LTS, naming process.release.lts', () => {
    expect(() => sea.checkReleaseNode({}, 'v26.8.1')).toThrow(
      /not an LTS release/
    );
  });

  it('refuses an odd major even when it claims a codename', () => {
    expect(() => sea.checkReleaseNode({ lts: 'Odd' }, 'v25.2.1')).toThrow(
      /odd major/
    );
  });

  it('admits an even-major LTS release', () => {
    expect(sea.checkReleaseNode({ lts: 'Krypton' }, 'v24.21.0')).toEqual({
      major: 24,
      lts: 'Krypton',
    });
  });

  it('names win-<arch>/node.exe on Windows and the tarball member elsewhere', () => {
    expect(sea.releaseEntry('win32', 'x64', 'v24.21.0')).toEqual({
      file: 'win-x64/node.exe',
      member: null,
      source: false,
    });
    expect(sea.releaseEntry('linux', 'arm64', 'v24.21.0', 'glibc')).toEqual({
      file: 'node-v24.21.0-linux-arm64.tar.gz',
      member: 'node-v24.21.0-linux-arm64/bin/node',
      source: false,
    });
    expect(sea.releaseEntry('linux', 'x64', 'v24.21.0', 'musl')).toEqual({
      file: 'node-v24.21.0.tar.gz',
      member: null,
      source: true,
    });
    expect(() => sea.releaseEntry('aix', 'ppc64', 'v24.21.0')).toThrow(
      /no release entry/
    );
  });
});

describe('SHASUMS256.txt', () => {
  it('reads "<sha256>  <file>" lines', () => {
    const entries = sea.parseShasums(
      `${'a'.repeat(64)}  win-x64/node.exe\n${'b'.repeat(64)}  node-v1.tar.gz\n`
    );
    expect(entries.get('win-x64/node.exe')).toBe('a'.repeat(64));
    expect(entries.size).toBe(2);
  });

  it('refuses a malformed line and a file named twice', () => {
    expect(() => sea.parseShasums('not a checksum line\n')).toThrow(
      /not "<sha256>/
    );
    expect(() =>
      sea.parseShasums(`${'a'.repeat(64)}  x\n${'b'.repeat(64)}  x\n`)
    ).toThrow(/twice/);
  });
});

describe('signed SHASUMS256.txt, against one explicit keyring', () => {
  let keyring: string;
  let strangerHome: string;
  let shasums: string;
  let signature: string;
  let fakeNode: string;
  let fingerprint: string;
  let spell: (path: string) => string;

  const gpg = (home: string, args: string[], input?: string): string => {
    const run = spawnSync(
      'gpg',
      ['--batch', '--no-tty', '--homedir', spell(home), ...args],
      {
        encoding: 'utf8',
        input,
      }
    );
    if (run.status !== 0)
      throw new Error(`gpg ${args[0]} failed: ${run.stderr}`);
    return run.stdout;
  };

  const newKey = (home: string, uid: string): string => {
    gpg(home, [
      '--passphrase',
      '',
      '--quick-gen-key',
      uid,
      'ed25519',
      'sign',
      'never',
    ]);
    const colons = gpg(home, ['--with-colons', '--list-keys', uid]);
    const fpr = colons.split('\n').find((line) => line.startsWith('fpr:'));
    return fpr!.split(':')[9];
  };

  beforeAll(() => {
    spell = sea.gpgPathStyle();
    const releaseHome = mkdtempSync(join(work, 'release-'));
    strangerHome = mkdtempSync(join(work, 'stranger-'));
    fingerprint = newKey(
      releaseHome,
      'PCL Test Release <release@example.invalid>'
    );
    newKey(strangerHome, 'PCL Test Stranger <stranger@example.invalid>');

    keyring = join(work, 'release-keys.gpg');
    writeFileSync(
      keyring,
      spawnSync(
        'gpg',
        ['--batch', '--homedir', spell(releaseHome), '--export'],
        {}
      ).stdout
    );

    fakeNode = join(work, 'node.exe');
    writeFileSync(
      fakeNode,
      'the running node, as far as this test is concerned'
    );
    shasums = join(work, 'SHASUMS256.txt');
    writeFileSync(
      shasums,
      `${sha256(readFileSync(fakeNode))}  win-x64/node.exe\n${'c'.repeat(64)}  node-v24.21.0.tar.gz\n`
    );
    signature = join(work, 'SHASUMS256.txt.sig');
    gpg(releaseHome, [
      '--output',
      spell(signature),
      '--detach-sign',
      spell(shasums),
    ]);
  });

  it('returns the signer of a valid signature', () => {
    expect(sea.verifySignedShasums({ keyring, shasums, signature })).toBe(
      fingerprint
    );
  });

  it('refuses a SHASUMS256.txt modified after signing', () => {
    const tampered = join(work, 'SHASUMS256-tampered.txt');
    writeFileSync(
      tampered,
      `${readFileSync(shasums, 'utf8')}${'d'.repeat(64)}  evil\n`
    );
    expect(() =>
      sea.verifySignedShasums({ keyring, shasums: tampered, signature })
    ).toThrow(/refused by gpg \(BADSIG\)|no single valid signature/);
  });

  it('refuses a signature by a key outside the keyring', () => {
    const foreign = join(work, 'SHASUMS256-foreign.sig');
    gpg(strangerHome, [
      '--output',
      spell(foreign),
      '--detach-sign',
      spell(shasums),
    ]);
    expect(() =>
      sea.verifySignedShasums({ keyring, shasums, signature: foreign })
    ).toThrow(/refused by gpg|no single valid signature/);
  });

  it('refuses a relative or missing path', () => {
    expect(() =>
      sea.verifySignedShasums({ keyring: 'keys.gpg', shasums, signature })
    ).toThrow(/absolute path/);
    expect(() =>
      sea.verifySignedShasums({
        keyring: join(work, 'absent.gpg'),
        shasums,
        signature,
      })
    ).toThrow(/absolute path/);
  });

  it('admits the Windows binary the signed file names, and refuses another', async () => {
    const base = {
      keyring,
      shasums,
      signature,
      platform: 'win32',
      arch: 'x64',
      version: 'v24.21.0',
    };
    await expect(
      sea.verifyReleaseNode({ ...base, execPath: fakeNode })
    ).resolves.toEqual({
      fingerprint,
      entry: 'win-x64/node.exe',
      kind: 'binary',
    });
    const other = join(work, 'other-node.exe');
    writeFileSync(other, 'a different binary');
    await expect(
      sea.verifyReleaseNode({ ...base, execPath: other })
    ).rejects.toThrow(/not the win-x64\/node.exe/);
  });

  it('admits a POSIX binary only through the signed archive it came from', async () => {
    const version = 'v24.21.0';
    const stem = `node-${version}-linux-x64`;
    const binary = Buffer.from('the linux node binary');
    const archive = join(work, `${stem}.tar.gz`);
    writeFileSync(
      archive,
      tarGz([
        tarEntry(`${stem}/README.md`, Buffer.from('readme')),
        tarEntry(`${stem}/bin/node`, binary),
      ])
    );
    const sums = join(work, 'SHASUMS256-linux.txt');
    writeFileSync(sums, `${sha256(readFileSync(archive))}  ${stem}.tar.gz\n`);
    const releaseHome = mkdtempSync(join(work, 'release2-'));
    const releaseFpr = newKey(
      releaseHome,
      'PCL Test Release 2 <r2@example.invalid>'
    );
    const keys = join(work, 'release2.gpg');
    writeFileSync(
      keys,
      spawnSync(
        'gpg',
        ['--batch', '--homedir', spell(releaseHome), '--export'],
        {}
      ).stdout
    );
    const sig = join(work, 'SHASUMS256-linux.sig');
    gpg(releaseHome, ['--output', spell(sig), '--detach-sign', spell(sums)]);
    const running = join(work, 'node-linux');
    writeFileSync(running, binary);
    const base = {
      keyring: keys,
      shasums: sums,
      signature: sig,
      platform: 'linux',
      arch: 'x64',
      version,
    };

    await expect(
      sea.verifyReleaseNode({
        ...base,
        nodeArchive: archive,
        execPath: running,
      })
    ).resolves.toEqual({
      fingerprint: releaseFpr,
      entry: `${stem}.tar.gz:${stem}/bin/node`,
      kind: 'archive',
    });

    const impostor = join(work, 'node-impostor');
    writeFileSync(impostor, 'not the archived binary');
    await expect(
      sea.verifyReleaseNode({
        ...base,
        nodeArchive: archive,
        execPath: impostor,
      })
    ).rejects.toThrow(/not the .*bin\/node of the signed archive/);

    await expect(
      sea.verifyReleaseNode({ ...base, execPath: running })
    ).rejects.toThrow(/--node-archive must name/);

    // musl: the signed source tarball is the evidence; the binary built from
    // it in the CI job is tied to it by the job's provenance, not by a hash.
    const source = join(work, `node-${version}.tar.gz`);
    writeFileSync(
      source,
      tarGz([tarEntry(`node-${version}/configure`, Buffer.from('#!/bin/sh'))])
    );
    const sourceSums = join(work, 'SHASUMS256-source.txt');
    writeFileSync(
      sourceSums,
      `${sha256(readFileSync(source))}  node-${version}.tar.gz
`
    );
    const sourceSig = join(work, 'SHASUMS256-source.sig');
    gpg(releaseHome, [
      '--output',
      spell(sourceSig),
      '--detach-sign',
      spell(sourceSums),
    ]);
    const musl = {
      ...base,
      shasums: sourceSums,
      signature: sourceSig,
      libc: 'musl',
    };
    await expect(
      sea.verifyReleaseNode({ ...musl, nodeArchive: source, execPath: running })
    ).resolves.toEqual({
      fingerprint: releaseFpr,
      entry: `node-${version}.tar.gz`,
      kind: 'source',
    });
    writeFileSync(source, 'a different source tarball');
    await expect(
      sea.verifyReleaseNode({ ...musl, nodeArchive: source, execPath: running })
    ).rejects.toThrow(/is not the archive SHASUMS256.txt names/);
  });
});

describe('reading the Node archive', () => {
  it('reads a member behind a pax long name, and refuses an absent one', async () => {
    const long = `${'d'.repeat(90)}/${'e'.repeat(40)}/bin/node`;
    const archive = join(work, 'long.tar.gz');
    writeFileSync(archive, tarGz([tarEntry(long, Buffer.from('payload'))]));
    expect((await sea.readTarGzMember(archive, long)).toString()).toBe(
      'payload'
    );
    await expect(sea.readTarGzMember(archive, 'x/bin/node')).rejects.toThrow(
      /holds no/
    );
  });

  it('refuses an archive that holds the member twice', async () => {
    const archive = join(work, 'twice.tar.gz');
    writeFileSync(
      archive,
      tarGz([
        tarEntry('a/bin/node', Buffer.from('1')),
        tarEntry('a/bin/node', Buffer.from('2')),
      ])
    );
    await expect(sea.readTarGzMember(archive, 'a/bin/node')).rejects.toThrow(
      /twice/
    );
  });
});

describe('arguments and configuration', () => {
  it('needs exactly one of --dev and --release', () => {
    expect(() => sea.parseArguments([])).toThrow(/exactly one/);
    expect(() => sea.parseArguments(['--dev', '--release'])).toThrow(
      /exactly one/
    );
    expect(() => sea.parseArguments(['--dev', '--shasums', 'x'])).toThrow(
      /belongs to --release/
    );
    expect(() => sea.parseArguments(['--release', '--keyring'])).toThrow(
      /needs a value/
    );
  });

  it('keeps NODE_OPTIONS out: the extension is "cli", --permission is on', () => {
    expect(sea.seaConfig({ main: 'm.mjs', output: 'o.exe' })).toMatchObject({
      mainFormat: 'module',
      execArgv: ['--permission'],
      execArgvExtension: 'cli',
      useCodeCache: false,
      useSnapshot: false,
    });
  });

  it('leaves out exactly the optional peers package.json declares', () => {
    const manifest = JSON.parse(
      readFileSync(join(ROOT, 'package.json'), 'utf8')
    ) as {
      peerDependencies: Record<string, string>;
      peerDependenciesMeta: Record<string, { optional?: boolean }>;
    };
    const declared = Object.keys(manifest.peerDependencies)
      .filter((name) => manifest.peerDependenciesMeta[name]?.optional === true)
      .sort();
    expect(sea.optionalPeers()).toEqual(declared);
    expect(declared.length).toBeGreaterThan(0);
  });

  it('refuses a release build on a Node that is not an LTS, or without its evidence', async () => {
    const refusal = process.release.lts
      ? /absolute path|clean tree/
      : /not an LTS release/;
    await expect(sea.main(['--release'], { log: () => {} })).rejects.toThrow(
      refusal
    );
  });
});

describe('a dev build, end to end', () => {
  it('bundles, builds, smoke-tests and describes the engine', async () => {
    const out = join(work, 'out');
    const { manifest } = await sea.main(['--dev', '--out', out], {
      log: () => {},
    });
    const directory = join(out, `${process.platform}-${process.arch}`);
    const binary = join(directory, manifest.binary.file);
    const bundle = join(directory, manifest.bundle.file);
    const written = JSON.parse(
      readFileSync(join(directory, 'engine-manifest.json'), 'utf8')
    ) as Manifest;
    const version = (
      JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
        version: string;
      }
    ).version;

    expect(written).toEqual(manifest);
    expect(manifest.format).toBe('pcl.engine.manifest.v1');
    expect(manifest.release).toBe(false);
    expect(manifest.engine).toEqual({ version, protocol: 'pcl.engine.v1' });
    expect(manifest.node.version).toBe(process.version);
    expect(manifest.node.versions.openssl).toBe(process.versions.openssl);
    expect(manifest.sea).toEqual({
      execArgv: ['--permission'],
      execArgvExtension: 'cli',
    });
    expect(manifest.binary.sha256).toBe(sha256(readFileSync(binary)));
    expect(manifest.binary.bytes).toBe(statSync(binary).size);
    expect(manifest.bundle.sha256).toBe(sha256(readFileSync(bundle)));
    expect(existsSync(binary)).toBe(true);

    const names = manifest.packages.map((entry) => entry.name);
    expect(names).toContain('ajv');
    expect(names).toContain('yaml');
    for (const peer of sea.optionalPeers()) expect(names).not.toContain(peer);
    expect(manifest.packages.every((entry) => entry.license !== null)).toBe(
      true
    );

    const text = readFileSync(bundle, 'utf8');
    expect(text).not.toMatch(/from ["']\.\.?\/package-version/);
    expect(text).toContain(JSON.stringify(version));
  }, 600_000);
});
