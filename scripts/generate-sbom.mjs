#!/usr/bin/env node
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — Software Bill of Materials (OWASP LLM05 / A03 supply chain)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `governance/PCL_SECURITY_MODEL.md` claimed "SBOM ✅ Implemented". No SBOM
 * tool existed. This is the tool.
 *
 * CycloneDX 1.5 JSON, built from `package-lock.json` — the lockfile rather than
 * `package.json`, because a BOM of ranges is not a bill of materials: it says
 * what *could* be installed, and a supply-chain question is always about what
 * *is*. Every component carries the integrity hash the lockfile recorded, so
 * the BOM can be checked against a registry rather than believed.
 *
 * No dependency added, and none could be: the npm registry is unreachable from
 * this machine. `@cyclonedx/cyclonedx-npm` would be the richer tool and is the
 * right thing to adopt when there is a route to it; what this produces is a
 * valid 1.5 document with the fields a consumer actually uses.
 *
 * **What it does not do**, said rather than implied: no license text
 * reconciliation beyond the declared field, no transitive vulnerability
 * lookup (that is `npm audit`, which `security:audit` runs), and no VEX. A BOM
 * is an inventory, not an assessment.
 *
 * Usage: `node scripts/generate-sbom.mjs [--out sbom.json] [--dev]`
 * Exit codes: 0 written, 2 could not run.
 */

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');

const args = process.argv.slice(2);
const outIndex = args.indexOf('--out');
const out = outIndex === -1 ? join(ROOT, 'sbom.json') : args[outIndex + 1];
const includeDev = args.includes('--dev');

function read(file) {
  try {
    return JSON.parse(readFileSync(join(ROOT, file), 'utf8'));
  } catch (error) {
    console.error(
      `Error: cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`
    );
    process.exit(2);
  }
}

const pkg = read('package.json');
const lock = read('package-lock.json');

if (!lock.packages) {
  console.error(
    'Error: this lockfile has no "packages" section (npm 7+ writes one). ' +
      'An SBOM built from a v1 lockfile would omit the integrity hashes that make it checkable.'
  );
  process.exit(2);
}

/** A purl identifies a component unambiguously across ecosystems. */
function purl(name, version) {
  const [scope, bare] = name.startsWith('@')
    ? [name.slice(0, name.indexOf('/')), name.slice(name.indexOf('/') + 1)]
    : [null, name];
  return scope
    ? `pkg:npm/${encodeURIComponent(scope)}/${bare}@${version}`
    : `pkg:npm/${bare}@${version}`;
}

/**
 * The integrity hash the lockfile recorded, as a CycloneDX hash entry.
 *
 * Carried because it is the only field that makes a BOM *checkable*: a name and
 * a version are a claim, a hash is evidence.
 */
function hashesOf(entry) {
  if (typeof entry.integrity !== 'string') return [];
  const [algorithm, value] = entry.integrity.split('-');
  const alg = { sha512: 'SHA-512', sha256: 'SHA-256', sha1: 'SHA-1' }[
    algorithm
  ];
  if (!alg || !value) return [];
  return [{ alg, content: Buffer.from(value, 'base64').toString('hex') }];
}

const components = [];
const seen = new Set();

for (const [path, entry] of Object.entries(lock.packages)) {
  if (path === '') continue; // The root project is `metadata.component`.
  if (entry.dev === true && !includeDev) continue;
  if (entry.link === true) continue; // A workspace link is not a component.

  const name = entry.name ?? path.split('node_modules/').pop();
  if (!name || !entry.version) continue;

  const id = `${name}@${entry.version}`;
  if (seen.has(id)) continue; // Deduplicated: one component per name@version.
  seen.add(id);

  components.push({
    type: 'library',
    'bom-ref': purl(name, entry.version),
    name,
    version: entry.version,
    purl: purl(name, entry.version),
    scope: entry.dev === true ? 'optional' : 'required',
    ...(entry.license ? { licenses: [{ license: { id: entry.license } }] } : {}),
    ...(entry.resolved ? { externalReferences: [{ type: 'distribution', url: entry.resolved }] } : {}),
    hashes: hashesOf(entry),
  });
}

components.sort((a, b) => (a.purl < b.purl ? -1 : a.purl > b.purl ? 1 : 0));

const sbom = {
  bomFormat: 'CycloneDX',
  specVersion: '1.5',
  // Deterministic: derived from the content rather than random, so two runs on
  // the same tree produce the same document and a diff means a real change.
  serialNumber: `urn:uuid:${deterministicUuid(components)}`,
  version: 1,
  metadata: {
    // No timestamp: it would make every regeneration a diff, and the thing a
    // reader wants to compare is the component list.
    tools: [{ vendor: 'PCL', name: 'scripts/generate-sbom.mjs' }],
    component: {
      type: 'library',
      'bom-ref': purl(pkg.name, pkg.version),
      name: pkg.name,
      version: pkg.version,
      purl: purl(pkg.name, pkg.version),
      ...(pkg.license ? { licenses: [{ license: { id: pkg.license } }] } : {}),
    },
  },
  components,
};

/** A UUID derived from the component list, so the document is reproducible. */
function deterministicUuid(list) {
  const digest = createHash('sha256')
    .update(list.map((component) => component.purl).join('\n'))
    .digest('hex');
  return [
    digest.slice(0, 8),
    digest.slice(8, 12),
    `5${digest.slice(13, 16)}`,
    `8${digest.slice(17, 20)}`,
    digest.slice(20, 32),
  ].join('-');
}

writeFileSync(out, `${JSON.stringify(sbom, null, 2)}\n`);

const withHash = components.filter((component) => component.hashes.length > 0);
console.log(`Wrote ${out}`);
console.log(
  `${components.length} component(s)${includeDev ? ' (dev included)' : ' (runtime only; pass --dev for the rest)'}, ` +
    `${withHash.length} with an integrity hash.`
);
if (withHash.length < components.length) {
  // Named rather than left in the data: a component with no hash cannot be
  // checked against a registry, which is the whole point of carrying them.
  console.log(
    `${components.length - withHash.length} component(s) have no integrity hash in the lockfile and cannot be verified from this BOM.`
  );
}
console.log(
  'Scope: an inventory, not an assessment — no vulnerability lookup (that is `npm run security:audit`) and no VEX.'
);
