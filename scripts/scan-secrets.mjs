#!/usr/bin/env node
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * PCL — scan the working tree for secrets (OWASP LLM06)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `npm run security:secrets` used to be two `echo` lines telling the reader to
 * install gitleaks. A script that prints instructions is not a scan, and a
 * green CI step that printed instructions was worse than no step: the
 * governance model claimed "Secret scanning ✅ Implemented" on the strength of
 * it.
 *
 * This uses the repository's **own** detector — the one `security scan` and the
 * `output.no-secrets` verifier already use — so there is one set of rules to
 * keep right rather than two. No dependency is added, which also happens to be
 * the only option: the npm registry is unreachable from this machine.
 *
 * What it does **not** do, said plainly rather than implied: it scans the files
 * on disk, not git history, and it has no entropy heuristic. A secret that was
 * committed and then deleted is still in the history and this will not find it
 * — `gitleaks detect` remains the right tool for that, and this is the check
 * that runs on every commit without one.
 *
 * Exit codes: 0 clean, 1 findings, 2 could not run.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');

/** Directories never worth scanning: generated, vendored, or enormous. */
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'coverage',
  '.roadmap',
  '.vscode-test',
]);

/** Extensions that cannot hold a readable secret, or are too noisy to help. */
const SKIP_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.ico',
  '.pdf',
  '.woff',
  '.woff2',
  '.ttf',
  '.zip',
  '.gz',
  '.map',
  '.lock',
]);

/**
 * Files whose matches are examples, not secrets, with the reason.
 *
 * An allowlist is a risk, so it is narrow and explicit: a path appears here
 * only when its matches are fixtures the detector is *supposed* to find.
 */
const EXPECTED = [
  {
    path: join('src', 'verifiers', 'no-secrets.ts'),
    why: 'the detector itself: its rules are patterns, not secrets',
  },
  {
    path: join('tests', 'verifiers'),
    why: 'fixtures the detector must match, by design',
  },
  {
    path: join('tests', 'runtime', 'declared-ensemble.test.ts'),
    why: 'a marker string a test verifier refuses, not a credential',
  },
  // Fixtures that must look like credentials for the test to mean anything.
  // Listed file by file rather than by exempting `tests/` wholesale: a real key
  // committed by accident into a *new* test must still fail this scan.
  {
    path: join('tests', 'runtime', 'workflow', 'backoff-and-redaction.test.ts'),
    why: 'adversarial input for the redaction tests: every match is synthetic',
  },
  {
    path: join('tests', 'observability', 'workflow-tracing.test.ts'),
    why: 'a fake API key asserting that no content reaches a span',
  },
  {
    path: join('tests', 'observability', 'workflow-tracing-sdk.test.ts'),
    why: 'same assertion against the real OTel SDK',
  },
  {
    path: join('tests', 'commands', 'observability.test.ts'),
    why: 'a fake API key `security scan` is expected to find',
  },
  {
    path: join('tests', 'loader', 'aral-manifest.test.ts'),
    why: 'a fake AWS id in an ARAL manifest fixture',
  },
  {
    path: join('tests', 'runtime', 'aral-enforcement.test.ts'),
    why: 'same fixture, asserting the applied ARAL keys',
  },
  {
    path: join(
      'stdlib',
      'domains',
      'finance-expert',
      'tests',
      'fixtures',
      'lint_bad.py'
    ),
    why: 'a deliberately bad file the skill harness lints and rejects',
  },
  // The same fixture in both places it exists: the repository copy, and the
  // locally installed copy of the skill under `.claude/skills` (gitignored, so
  // absent from a clean checkout — the entry simply never fires there).
  // `sdlc-expert`'s SEC003 check matches line by line, and
  // `test_ch001_fires_when_no_charter_exists` asserts SEC003 is reported, so
  // this line cannot be split or placeholdered without emptying the assertion.
  {
    path: join(
      'stdlib',
      'design',
      'sdlc-expert',
      'tests',
      'fixtures',
      'defective',
      'src',
      'billing',
      'ledger.py'
    ),
    why: 'the defective fixture the skill audit must flag as SEC003',
  },
  {
    path: join(
      '.claude',
      'skills',
      'sdlc-expert',
      'tests',
      'fixtures',
      'defective',
      'src',
      'billing',
      'ledger.py'
    ),
    why: 'installed copy of the SEC003 fixture above',
  },
];

function isExpected(relativePath) {
  return EXPECTED.some(
    (entry) =>
      relativePath === entry.path || relativePath.startsWith(entry.path + sep)
  );
}

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (SKIP_DIRS.has(entry)) continue;
      yield* walk(full);
      continue;
    }
    if (SKIP_EXTENSIONS.has(extname(entry))) continue;
    yield full;
  }
}

/**
 * The detector, from the build if there is one and from source otherwise.
 *
 * Both paths load the **same** rules — the point is to have one set, not to
 * prefer one layout. A runner that can resolve TypeScript (tsx, vitest) takes
 * the second branch; plain `node` after `npm run build` takes the first.
 */
const findSecrets = await (async () => {
  for (const candidate of [
    '../dist/verifiers/no-secrets.js',
    '../src/verifiers/no-secrets.ts',
  ]) {
    try {
      return (await import(candidate)).findSecrets;
    } catch {
      continue;
    }
  }
  console.error(
    'Error: cannot load the secret detector. Run `npm run build` first, ' +
      'or run this with `npx tsx scripts/scan-secrets.mjs`.'
  );
  process.exit(2);
})();

/**
 * Markers that make a matched span self-evidently a placeholder.
 *
 * Applied **here and not to the detector's rules**: weakening a secret detector
 * to reduce noise is how a real secret slips through, so the rules stay as
 * strict as the verifier needs them and this script reports what it suppressed
 * rather than hiding it. The test is on the matched text only, never on the
 * file — a real key committed into `.env.example` still fails.
 */
const PLACEHOLDER = /your[-_]|xxx|changeme|example|placeholder|<[a-z]/i;

let scanned = 0;
let findings = 0;
let placeholders = 0;
const expectedHits = [];

for (const file of walk(ROOT)) {
  const relativePath = relative(ROOT, file);
  let content;
  try {
    content = readFileSync(file, 'utf8');
  } catch {
    continue; // Unreadable or binary: not a secret we can report on.
  }
  scanned++;

  const found = findSecrets(content);
  if (found.length === 0) continue;

  if (isExpected(relativePath)) {
    expectedHits.push(`${relativePath} (${found.length})`);
    continue;
  }

  for (const finding of found) {
    const matched = content.slice(finding.index, finding.index + finding.length);
    if (PLACEHOLDER.test(matched)) {
      placeholders++;
      continue;
    }
    const line = content.slice(0, finding.index).split('\n').length;
    // The rule and the position, never the matched text: printing a secret to
    // find secrets is how a scan becomes the leak.
    console.error(`${relativePath}:${line}  ${finding.rule}`);
    findings++;
  }
}

console.log(`\nScanned ${scanned} file(s) with the project's own detector.`);
if (expectedHits.length > 0) {
  console.log(`Expected fixtures skipped: ${expectedHits.join(', ')}`);
}
if (placeholders > 0) {
  console.log(
    `Suppressed ${placeholders} match(es) whose text is self-evidently a ` +
      'placeholder (your-…, <…>, example). The rule set itself is untouched.'
  );
}
console.log(
  'Scope: files on disk, no git history, no entropy heuristic — ' +
    '`gitleaks detect` is still the tool for a committed-then-deleted secret.'
);

if (findings > 0) {
  console.error(`\n${findings} finding(s). The rule and line are above.`);
  process.exit(1);
}
console.log('No secret found.');
