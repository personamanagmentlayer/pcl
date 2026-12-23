/**
 * ADR-044 D10 — signing a template. The template is signed as a persona is,
 * its slots part of the signed declaration; an agent has no signature of its
 * own — its identity is (the template's signature, its slots' digests). Under
 * `requireSignatures`, a template that is not signed does not load, so no
 * agent of it can be instantiated; one that is signed is verified again at
 * every instantiation, and the journal says so.
 */

import { createPublicKey } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  keygenCommand,
  SIGN_EXIT,
  signCommand,
} from '../../src/cli/commands/sign';
import { createAuditLog } from '../../src/audit';
import { createRuntime } from '../../src/runtime';
import type {
  DetachedSignature,
  TrustedSigner,
} from '../../src/security/signature';
import { MemorySink } from '../audit/helpers';
import { parseAnalysed } from '../helpers/analysed';

const SOURCE = `persona Concierge {
  slot customer: Name(max: 48)
  intent: \`Assist the customers of \${customer} with their bookings\`
}
`;

let workspace: string;
let file: string;
let prefix: string;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), 'pcl-sign-template-'));
  file = join(workspace, 'templates.pcl');
  prefix = join(workspace, 'key');
  writeFileSync(file, SOURCE, 'utf8');
  expect(keygenCommand(prefix, { json: true })).toBe(SIGN_EXIT.OK);
  expect(
    signCommand(file, {
      keys: { ed25519: `${prefix}.ed25519.key` },
      signer: 'release',
      json: true,
    })
  ).toBe(SIGN_EXIT.OK);
});

afterEach(() => {
  rmSync(workspace, { recursive: true, force: true });
});

function trusted(): readonly TrustedSigner[] {
  return [
    {
      signer: 'release',
      keys: {
        ed25519: createPublicKey(readFileSync(`${prefix}.ed25519.pub`, 'utf8')),
      },
    },
  ];
}

function signatures(): Map<string, DetachedSignature> {
  return new Map(
    Object.entries(
      JSON.parse(readFileSync(`${file}.sig`, 'utf8')) as Record<
        string,
        DetachedSignature
      >
    )
  );
}

function runtimeFor(signed: boolean) {
  const sink = new MemorySink();
  const runtime = createRuntime({
    requireSignatures: true,
    ...(signed && { signatures: signatures() }),
    trustedSigners: trusted(),
    audit: createAuditLog({ sink, subjectSalt: 'a-salt-of-sixteen-bytes+' }),
  });
  return { runtime, sink };
}

function programOf(source: string) {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parseAnalysed() is expected to return Ok');
  expect(parsed.value.errors).toEqual([]);
  return parsed.value.program;
}

describe('a signed template', () => {
  it('is signed once, under its own name — never an agent', () => {
    expect([...signatures().keys()]).toEqual(['Concierge']);
  });

  it('loads, and its agents are instantiated under its signature', () => {
    const { runtime, sink } = runtimeFor(true);
    runtime.load(programOf(SOURCE));
    const created = runtime.instantiate('Concierge', 'acme', {
      customer: 'Acme',
    });
    expect(created.ok).toBe(true);
    const event = sink
      .segments()
      .flatMap((segment) => sink.read(segment))
      .map(
        (line) =>
          JSON.parse(line) as { type: string; data: { signed?: boolean } }
      )
      .find((entry) => entry.type === 'persona:instantiated');
    expect(event?.data.signed).toBe(true);
  });

  it('does not load unsigned: no agent of it can exist', () => {
    const { runtime } = runtimeFor(false);
    expect(() => runtime.load(programOf(SOURCE))).toThrow('is not signed');
    const created = runtime.instantiate('Concierge', 'acme', {
      customer: 'Acme',
    });
    expect(!created.ok && created.error.message).toContain(
      'not a loaded template'
    );
  });

  it('verifies again at each instantiation: a signature revoked after load refuses the next agent', () => {
    const held = signatures();
    const sink = new MemorySink();
    const runtime = createRuntime({
      requireSignatures: true,
      signatures: held,
      trustedSigners: trusted(),
      audit: createAuditLog({ sink, subjectSalt: 'a-salt-of-sixteen-bytes+' }),
    });
    runtime.load(programOf(SOURCE));
    expect(
      runtime.instantiate('Concierge', 'before', { customer: 'Acme' }).ok
    ).toBe(true);
    // A tampered signature: the bytes no longer verify.
    const original = held.get('Concierge')!;
    held.set('Concierge', {
      ...original,
      signatures: { ed25519: Buffer.alloc(64, 1).toString('base64') },
    });
    const created = runtime.instantiate('Concierge', 'after', {
      customer: 'Acme',
    });
    expect(created.ok).toBe(false);
    expect(!created.ok && created.error.message).toContain('signature');
    expect(runtime.hasPersona('after')).toBe(false);
  });

  it('does not load once its slots changed: a slot is part of what was signed', () => {
    const { runtime } = runtimeFor(true);
    expect(() =>
      runtime.load(programOf(SOURCE.replace('max: 48', 'max: 64')))
    ).toThrow('failed signature verification');
  });
});
