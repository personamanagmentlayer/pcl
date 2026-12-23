/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — the engine process (ADR-073 D2): `pcl.engine.v1` on stdin/stdout
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * A private subprocess of one host: frames on stdin and stdout, a structured
 * log on stderr, no port, no socket. One process, one session, one runtime.
 *
 * Order matters and is the point of this file (P5): the stdout guard is the
 * first module evaluated — a static import with no dependency of its own —
 * and everything else is loaded afterwards with a dynamic `import()`, so no
 * module can write to fd 1 while it is being evaluated. The transport then
 * claims the original writer of fd 1, once.
 *
 * The process exits when stdin closes (the host is gone, or closed it), when
 * the host breaks the protocol, or when fd 1 cannot be written.
 *
 * @module @pcl/engine/main
 */

import { claimProtocolChannel } from './stdout-guard';

const write = claimProtocolChannel();

const { createHash } = await import('node:crypto');
const { createReadStream } = await import('node:fs');
const { packageVersion } = await import('../package-version');
const { EngineServer } = await import('./server');

/**
 * The SHA-256 of the artefact this engine runs from: the single-executable
 * binary when the engine is one (packaging, F4), the entry script otherwise.
 * Announced at initialize and written in the audit log (P8) — a
 * self-declaration, useful to audit, never a proof of integrity: whoever can
 * replace the artefact can replace what it reports.
 */
async function engineDigest(): Promise<string> {
  let target = process.argv[1] ?? process.execPath;
  try {
    const sea = (await import('node:sea')) as { isSea(): boolean };
    if (sea.isSea()) target = process.execPath;
  } catch {
    // No `node:sea` on this Node: not a single-executable application.
  }
  const hash = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    createReadStream(target)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve())
      .on('error', reject);
  });
  return `sha256:${hash.digest('hex')}`;
}

const stderr = (line: string): void => {
  process.stderr.write(`${line}\n`);
};

const version = packageVersion();
if (!/^[0-9]+\.[0-9]+\.[0-9]+/.test(version)) {
  // An engine that cannot say which version it is cannot be audited (P8).
  stderr(
    JSON.stringify({
      engine: 'pcl',
      event: 'start-refused',
      reason: 'version-unknown',
    })
  );
  process.exit(1);
}

let digest: string;
try {
  digest = await engineDigest();
} catch {
  stderr(
    JSON.stringify({
      engine: 'pcl',
      event: 'start-refused',
      reason: 'digest-unreadable',
    })
  );
  process.exit(1);
}

const server = new EngineServer({
  identity: { version, node: process.version, digest },
  output: (line) => {
    write(line);
  },
  log: stderr,
  onExit: (code) => {
    process.exitCode = code;
    // Lets the last frames drain; nothing else keeps the process alive.
    process.stdin.pause();
    setImmediate(() => process.exit(code));
  },
});

// fd 1 closed under the engine (EPIPE): nobody reads the protocol any more.
process.stdout.on('error', () => {
  void server.end(3);
});

server.attach(process.stdin);
