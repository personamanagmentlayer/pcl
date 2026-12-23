/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — a team and an experiment are signed like a persona (ADR-067 U5)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ADR-012 signed a persona's identity. A team decides how its members' answers
 * are fused and with what weights — a pinned table among them — and an
 * experiment decides which persona a caller reaches; unsigned, either could be
 * edited under a runtime that requires signatures and nothing would notice.
 *
 * Proven end to end: `pcl sign` signs every persona, team and experiment of
 * the file; the runtime, requiring signatures, loads the file with them and
 * refuses it after one value of the team or the experiment changed, without
 * one of the signatures, or with a persona's signature presented under a
 * team's name. A persona's manifest is unchanged: a signature written before
 * this change still verifies.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  keygenCommand,
  signCommand,
  verifyCommand,
  SIGN_EXIT,
} from '../../src/cli/commands/sign';
import { createRuntime } from '../../src/runtime';
import { MockProvider } from '../../src/runtime/providers/mock';
import {
  buildDeclarationManifest,
  verifySignature,
  type DetachedSignature,
  type TrustedSigner,
} from '../../src/security/signature';
import { parseAnalysed } from '../helpers/analysed';

const SOURCE = `persona WelcomeV1 { intent: "Welcome a new user, briefly" }
persona WelcomeV2 { intent: "Welcome a new user, warmly" }
team Panel {
  members: [WelcomeV1, WelcomeV2]
  merge: weighted
  weights { WelcomeV1: 0.7  WelcomeV2: 0.3 }
}
experiment Onboarding {
  assign_by: caller
  seed: "2026-12"
  arms { control: WelcomeV1 90%  treatment: WelcomeV2 10% }
}
`;

let workspace: string;
let file: string;
let prefix: string;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), 'pcl-sign-entities-'));
  file = join(workspace, 'program.pcl');
  prefix = join(workspace, 'key');
  writeFileSync(file, SOURCE, 'utf8');
  expect(keygenCommand(prefix, { json: true })).toBe(SIGN_EXIT.OK);
});

afterEach(() => {
  rmSync(workspace, { recursive: true, force: true });
});

const sign = () =>
  signCommand(file, {
    keys: { ed25519: `${prefix}.ed25519.key` },
    signer: 'release',
    json: true,
  });

function signatures(): Map<string, DetachedSignature> {
  return new Map(
    Object.entries(JSON.parse(readFileSync(`${file}.sig`, 'utf8')))
  );
}

function trusted(): TrustedSigner[] {
  return [
    {
      signer: 'release',
      keys: {
        ed25519: createPublicKey(readFileSync(`${prefix}.ed25519.pub`, 'utf8')),
      },
    },
  ];
}

function load(source: string, sigs = signatures()): void {
  const parsed = parseAnalysed(source);
  if (!parsed.ok) throw new Error('parse');
  expect(parsed.value.errors).toEqual([]);
  const runtime = createRuntime({
    requireSignatures: true,
    signatures: sigs,
    trustedSigners: trusted(),
  });
  runtime.setDefaultProvider(new MockProvider());
  runtime.load(parsed.value.program);
}

describe('pcl sign', () => {
  it('signs every persona, team and experiment, and verifies them', () => {
    expect(sign()).toBe(SIGN_EXIT.OK);
    expect([...signatures().keys()].sort()).toEqual([
      'Onboarding',
      'Panel',
      'WelcomeV1',
      'WelcomeV2',
    ]);
    expect(signatures().get('Panel')!.manifest.entity).toBe('team');
    expect(signatures().get('Onboarding')!.manifest.entity).toBe('experiment');
    expect(signatures().get('WelcomeV1')!.manifest).not.toHaveProperty(
      'entity'
    );
    expect(
      verifyCommand(file, {
        keys: { ed25519: `${prefix}.ed25519.pub` },
        signer: 'release',
        json: true,
      })
    ).toBe(SIGN_EXIT.OK);
  });
});

describe('a runtime that requires signatures', () => {
  it('loads the signed file', () => {
    sign();
    expect(() => load(SOURCE)).not.toThrow();
  });

  it.each([
    [
      'a team weight',
      'WelcomeV1: 0.7  WelcomeV2: 0.3',
      'WelcomeV1: 0.6  WelcomeV2: 0.4',
      'Team "Panel" failed signature verification',
    ],
    [
      'an experiment share',
      'control: WelcomeV1 90%  treatment: WelcomeV2 10%',
      'control: WelcomeV1 50%  treatment: WelcomeV2 50%',
      'Experiment "Onboarding" failed signature verification',
    ],
    [
      'an experiment seed',
      '"2026-12"',
      '"2027-01"',
      'Experiment "Onboarding" failed signature verification',
    ],
  ])('refuses the file after %s changed', (_, from, to, message) => {
    sign();
    expect(() => load(SOURCE.replace(from, to))).toThrow(message);
  });

  it.each([
    ['Panel', 'Team'],
    ['Onboarding', 'Experiment'],
  ])('refuses %s without its signature', (name, label) => {
    sign();
    const without = signatures();
    without.delete(name);
    expect(() => load(SOURCE, without)).toThrow(
      `${label} "${name}" is not signed`
    );
  });

  it('refuses a persona’s signature presented for a team of the same name', () => {
    sign();
    const swapped = signatures();
    const persona = swapped.get('WelcomeV1')!;
    // A persona's signature, its manifest renamed — still validly signed? No:
    // the bytes changed. So present a genuine persona signature as the team's.
    swapped.set('Panel', persona);
    expect(() => load(SOURCE, swapped)).toThrow(
      /Team "Panel" failed signature verification:.*a persona's, and it is presented for a team/
    );
  });

  it('never verifies a declaration manifest of another kind', () => {
    sign();
    const team = signatures().get('Panel')!;
    const asExperiment = buildDeclarationManifest({
      entity: 'experiment',
      name: 'Panel',
      own: {},
    });
    const result = verifySignature(team, asExperiment, trusted());
    expect(result.ok).toBe(false);
    expect(result.failures.map((f) => f.kind)).toContain('entity');
  });

  it('is not required for a team when the runtime does not require signatures', () => {
    const parsed = parseAnalysed(SOURCE);
    if (!parsed.ok) throw new Error('parse');
    const runtime = createRuntime({});
    runtime.setDefaultProvider(new MockProvider());
    expect(() => runtime.load(parsed.value.program)).not.toThrow();
  });

  it('reports a team’s and an experiment’s signature through verifySignatureOf', () => {
    sign();
    const parsed = parseAnalysed(SOURCE);
    if (!parsed.ok) throw new Error('parse');
    const runtime = createRuntime({
      signatures: signatures(),
      trustedSigners: trusted(),
    });
    runtime.setDefaultProvider(new MockProvider());
    runtime.load(parsed.value.program);
    for (const name of ['Panel', 'Onboarding']) {
      const result = runtime.verifySignatureOf(name);
      expect(result.ok && result.value.ok).toBe(true);
    }
  });
});

// Unused import guard: the private key file is the CLI's; read once so a
// keygen that wrote no key fails here, not deep inside signCommand.
it('wrote a readable private key', () => {
  expect(() =>
    createPrivateKey(readFileSync(`${prefix}.ed25519.key`, 'utf8'))
  ).not.toThrow();
});
